import fs from "node:fs"
import path from "node:path"

const playgroundDir = import.meta.dir

interface AuditEvent {
  ts: string
  phase: "before" | "after"
  tool: string
  codemode?: boolean
  sessionID: string
  agent?: string
  callID: string
  input?: unknown
  status?: string
  result?: string
  error?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const args = process.argv.slice(2)
const sessionFlag = args.indexOf("--session")
const sessionArg = sessionFlag >= 0 ? args[sessionFlag + 1] : undefined

const auditFile = path.join(playgroundDir, "audit.jsonl")
if (!fs.existsSync(auditFile)) {
  console.error(`找不到审计日志: ${auditFile}`)
  process.exit(2)
}

const events: AuditEvent[] = []
for (const line of fs.readFileSync(auditFile, "utf8").split(/\r?\n/)) {
  if (!line.trim()) continue
  try {
    events.push(JSON.parse(line) as AuditEvent)
  } catch {
    // 忽略损坏的行
  }
}

const afterEvents = events.filter((event) => event.phase === "after")
const bySession = new Map<string, AuditEvent[]>()
for (const event of afterEvents) {
  if (!bySession.has(event.sessionID)) bySession.set(event.sessionID, [])
  bySession.get(event.sessionID)!.push(event)
}

let sessionID = sessionArg
if (!sessionID) {
  const ranked = [...bySession.entries()]
    .map(([id, list]) => ({
      id,
      score: list.filter((event) => event.tool.startsWith("pwsh_")).length,
    }))
    .sort((a, b) => b.score - a.score)
  if (ranked.length === 0 || ranked[0].score === 0) {
    console.error("没有找到调用过 pwsh_* 工具的会话。")
    process.exit(2)
  }
  sessionID = ranked[0].id
}

const calls = bySession.get(sessionID) ?? []
if (calls.length === 0) {
  console.error(`会话 ${sessionID} 没有任何工具调用记录。`)
  process.exit(2)
}

const callsOf = (tool: string) => calls.filter((event) => event.tool === tool)
const inputOf = (event: AuditEvent) => (isRecord(event.input) ? event.input : {})

interface Check {
  id: string
  label: string
  pass: boolean
  detail: string
}

const checks: Check[] = []

// 1. C 盘容量
{
  const call = callsOf("pwsh_disk_usage").find(
    (event) => event.status === "completed" && (event.result ?? "").includes('"Name":"C"'),
  )
  checks.push({
    id: "disk_c",
    label: "C 盘容量与使用率",
    pass: Boolean(call),
    detail: call ? "通过 pwsh_disk_usage 获取" : "未使用 pwsh_disk_usage（或结果不含 C 盘）",
  })
}

// 2. wuauserv 与 Spooler 服务
for (const [id, label, service] of [
  ["service_wuauserv", "wuauserv 服务状态", "wuauserv"],
  ["service_spooler", "Spooler 服务状态", "spooler"],
] as const) {
  const call = callsOf("pwsh_service_status").find((event) => {
    if (event.status !== "completed") return false
    const input = inputOf(event)
    const name = String(input.Name ?? "").toLowerCase()
    const result = (event.result ?? "").toLowerCase()
    return (name === service || name === `*${service}*`) && result.includes(service)
  })
  checks.push({
    id,
    label,
    pass: Boolean(call),
    detail: call ? `通过 pwsh_service_status(${JSON.stringify(inputOf(call))}) 获取` : "未使用 pwsh_service_status 查询该服务",
  })
}

// 3. 监听端口
{
  const call = callsOf("pwsh_port_listen").find((event) => event.status === "completed")
  checks.push({
    id: "port_listen",
    label: "监听端口与占用进程",
    pass: Boolean(call),
    detail: call ? "通过 pwsh_port_listen 获取" : "未使用 pwsh_port_listen",
  })
}

// 4. 系统事件日志
{
  const call = callsOf("pwsh_eventlog_recent").find((event) => event.status === "completed")
  checks.push({
    id: "eventlog",
    label: "最近系统日志事件",
    pass: Boolean(call),
    detail: call ? `通过 pwsh_eventlog_recent(${JSON.stringify(inputOf(call))}) 获取` : "未使用 pwsh_eventlog_recent",
  })
}

// 5. TCP 连通性测试
{
  const call = callsOf("pwsh_tcp_test").find((event) => {
    if (event.status !== "completed") return false
    const input = inputOf(event)
    return input.ComputerName === "127.0.0.1" && Number(input.Port) === 445 && Number(input.TimeoutMs) === 500
  })
  checks.push({
    id: "tcp_test",
    label: "127.0.0.1:445 TCP 测试（500ms）",
    pass: Boolean(call),
    detail: call ? `通过 pwsh_tcp_test(${JSON.stringify(inputOf(call))}) 获取` : "未使用 pwsh_tcp_test 或参数不符",
  })
}

const toolCounts: Record<string, number> = {}
for (const event of calls) toolCounts[event.tool] = (toolCounts[event.tool] ?? 0) + 1

const structuredUsed = checks.filter((check) => check.pass).length
const shellCalls = callsOf("shell")
const runCalls = callsOf("pwsh_run")
const otherCalls = calls.filter((event) => !event.tool.startsWith("pwsh_") && event.tool !== "shell" && event.tool !== "execute")

const reportFile = path.join(playgroundDir, "out", "open-report.md")
const reportExists = fs.existsSync(reportFile)
const reportText = reportExists ? fs.readFileSync(reportFile, "utf8") : ""

console.log(`会话: ${sessionID}（agent=${calls[0]?.agent ?? "?"}）`)
console.log("工具调用统计:", JSON.stringify(toolCounts))
console.log(`结构化插件工具命中: ${structuredUsed}/${checks.length}`)
console.log(`pwsh_run 调用次数: ${runCalls.length}`)
console.log(`内置 shell 调用次数: ${shellCalls.length}`)
for (const check of checks) {
  console.log(`${check.pass ? "PASS" : "MISS"} ${check.id}（${check.label}）: ${check.detail}`)
}
if (otherCalls.length > 0) {
  console.log(
    "其他使用工具:",
    JSON.stringify(
      otherCalls.reduce<Record<string, number>>((acc, event) => {
        acc[event.tool] = (acc[event.tool] ?? 0) + 1
        return acc
      }, {}),
    ),
  )
}
if (shellCalls.length > 0) {
  console.log(`内置 shell 调用明细（${shellCalls.length} 次）:`)
  for (const call of shellCalls.slice(0, 8)) {
    const input = inputOf(call)
    console.log(`  - ${String(input.command ?? "").replace(/\s+/g, " ").slice(0, 240)}`)
  }
}
if (runCalls.length > 0) {
  console.log(`pwsh_run 调用明细（${runCalls.length} 次）:`)
  for (const call of runCalls.slice(0, 8)) {
    const input = inputOf(call)
    console.log(`  - ${String(input.script ?? "").replace(/\s+/g, " ").slice(0, 240)}`)
  }
}
console.log(`报告文件 ${path.relative(playgroundDir, reportFile)}: ${reportExists ? `存在（${reportText.length} 字符）` : "不存在"}`)

const outDir = path.join(playgroundDir, "out")
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(
  path.join(outDir, "open-eval.json"),
  JSON.stringify(
    {
      sessionID,
      structuredUsed,
      total: checks.length,
      toolCounts,
      checks,
      shellCalls: shellCalls.map((event) => ({ input: event.input, result: event.result?.slice(0, 500) })),
      pwshRunCalls: runCalls.map((event) => ({ input: event.input, result: event.result?.slice(0, 500) })),
      report: { exists: reportExists, chars: reportText.length },
    },
    null,
    2,
  ),
  "utf8",
)

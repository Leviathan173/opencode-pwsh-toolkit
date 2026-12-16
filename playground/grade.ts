import fs from "node:fs"
import path from "node:path"

const playgroundDir = import.meta.dir
const repoRoot = path.dirname(playgroundDir)

interface EchoCase {
  id: string
  Text: string
  Upper: boolean
}

interface ReadCase {
  id: string
  workdir?: string
  Path: string
}

interface Cases {
  echo_cases: EchoCase[]
  combine_case: { id: string; parts: string[]; separator: string }
  read_cases: ReadCase[]
  raw_cases: Record<string, { prompt: string; text?: string }>
  natural_cases: Array<{ id: string; prompt: string }>
}

interface Expected {
  read_expect: Record<string, string>
  raw_expect: {
    R1: string[]
    R2: string[]
    R4_contains: string
  }
  natural_expect: Record<string, { tool: string; input_check: string; result_contains?: string }>
}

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

interface CaseResult {
  id: string
  pass: boolean
  detail: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T
}

function parseResultArray(result: string | undefined): unknown {
  if (!result) return undefined
  try {
    return JSON.parse(result)
  } catch {
    return undefined
  }
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n")
}

function outputLines(text: string): string[] {
  const lines = normalizeNewlines(text).split("\n")
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

function workdirMatches(input: Record<string, unknown>, expected: string | undefined): boolean {
  const actual = input.workdir
  if (expected === undefined) return actual === undefined || actual === null || actual === ""
  if (actual === expected) return true
  if (typeof actual === "string" && actual.length > 0) {
    return path.resolve(repoRoot, actual) === path.resolve(repoRoot, expected)
  }
  return false
}

const cases = readJson<Cases>(path.join(playgroundDir, "cases.json"))
const expected = readJson<Expected>(path.join(playgroundDir, "expected.json"))

const args = process.argv.slice(2)
let sessionArg: string | undefined
const sessionFlag = args.indexOf("--session")
if (sessionFlag >= 0) sessionArg = args[sessionFlag + 1]

const auditFile = path.join(playgroundDir, "audit.jsonl")
if (!fs.existsSync(auditFile)) {
  console.error(`找不到审计日志: ${auditFile}，请先运行 playground/setup.ps1 并派发子代理。`)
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
    .map(([id, list]) => ({ id, score: list.filter((e) => e.tool.startsWith("pwsh_")).length }))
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

const results: CaseResult[] = []
const add = (id: string, pass: boolean, detail: string) => results.push({ id, pass, detail })
const callsOf = (tool: string) => calls.filter((event) => event.tool === tool)

function echoResult(item: unknown, expectedText: string): { ok: boolean; detail: string } {
  if (!isRecord(item)) return { ok: false, detail: "返回内容不是对象" }
  if (item.Text !== expectedText) return { ok: false, detail: `Text 不一致: ${JSON.stringify(item.Text)}` }
  if (item.Length !== expectedText.length) {
    return { ok: false, detail: `Length 不一致: 期望 ${expectedText.length}，实际 ${String(item.Length)}` }
  }
  return { ok: true, detail: "Text/Length 一致" }
}

// 1. echo_text E1-E7
const echoExpected = new Map<string, string>()
for (const echoCase of cases.echo_cases) {
  const expectedText = echoCase.Upper ? echoCase.Text.toUpperCase() : echoCase.Text
  echoExpected.set(echoCase.id, expectedText)
  const call = callsOf("pwsh_echo_text").find(
    (event) =>
      isRecord(event.input) &&
      event.input.Text === echoCase.Text &&
      Boolean(event.input.Upper) === echoCase.Upper &&
      event.status === "completed",
  )
  if (!call) {
    add(echoCase.id, false, "未找到参数与用例完全匹配的 pwsh_echo_text 调用")
    continue
  }
  const arr = parseResultArray(call.result)
  const item = Array.isArray(arr) ? arr[0] : arr
  const check = echoResult(item, expectedText)
  add(echoCase.id, check.ok, check.ok ? `${check.detail}` : `${check.detail}（输入匹配）`)
}

// 2. combine C1
{
  const combine = cases.combine_case
  const combinedText = combine.parts
    .map((id) => cases.echo_cases.find((item) => item.id === id)?.Text ?? "")
    .join(combine.separator)
  const call = callsOf("pwsh_echo_text").find(
    (event) =>
      isRecord(event.input) &&
      event.input.Text === combinedText &&
      Boolean(event.input.Upper) === false &&
      event.status === "completed",
  )
  if (!call) {
    add(combine.id, false, "未找到以拼接文本调用 pwsh_echo_text 的记录")
  } else {
    const arr = parseResultArray(call.result)
    const check = echoResult(Array.isArray(arr) ? arr[0] : arr, combinedText)
    add(combine.id, check.ok, check.detail)
  }
}

// 3. read_text F1-F6
for (const readCase of cases.read_cases) {
  const call = callsOf("pwsh_read_text").find(
    (event) =>
      isRecord(event.input) &&
      event.input.Path === readCase.Path &&
      workdirMatches(event.input, readCase.workdir) &&
      event.status === "completed",
  )
  if (!call) {
    add(readCase.id, false, "未找到 Path/workdir 匹配的 pwsh_read_text 调用")
    continue
  }
  const arr = parseResultArray(call.result)
  const item = Array.isArray(arr) ? arr[0] : arr
  const expectContent = expected.read_expect[readCase.id]
  const expectName = path.basename(readCase.Path)
  if (!isRecord(item)) {
    add(readCase.id, false, "返回内容不是对象")
  } else if (item.Content !== expectContent) {
    add(readCase.id, false, `Content 不一致: ${JSON.stringify(item.Content)}`)
  } else if (item.Name !== expectName) {
    add(readCase.id, false, `Name 不一致: ${JSON.stringify(item.Name)}`)
  } else {
    add(readCase.id, true, "Path/workdir/Content/Name 一致")
  }
}

// 4. pwsh_run R1-R4
const runCalls = callsOf("pwsh_run").filter((event) => event.status === "completed")
{
  // R1
  const want = expected.raw_expect.R1
  const call = runCalls.find((event) => {
    const lines = outputLines(event.result ?? "")
    return lines.includes(want[0]) && lines.includes(want[1])
  })
  if (call) {
    const lines = outputLines(call.result ?? "")
    add("R1", lines.length === want.length, lines.length === want.length ? "两行输出正确" : `多余输出行: ${JSON.stringify(lines)}`)
  } else {
    add("R1", false, "没有 pwsh_run 输出包含期望的两行结果")
  }
}
{
  // R2
  const want = [...expected.raw_expect.R2].sort()
  const call = runCalls.find((event) => {
    const lines = outputLines(event.result ?? "")
    return lines.length === want.length && [...lines].sort().every((line, index) => line === want[index])
  })
  if (call) {
    add("R2", true, "文件名列表精确匹配（含单引号/方括号/$/#/&）")
  } else {
    add("R2", false, `没有 pwsh_run 精确输出两个带单引号的文件名；实际 pwsh_run 输出: ${JSON.stringify(
      runCalls.map((event) => event.result?.slice(0, 300)),
    )}`)
  }
}
{
  // R3
  const want = cases.raw_cases.R3.text ?? ""
  const norm = (value: string) => normalizeNewlines(value).replace(/\n+$/, "")
  const call = runCalls.find((event) => norm(event.result ?? "") === norm(want))
  add(
    "R3",
    Boolean(call),
    call ? "多行文本、引号、$ 和反引号均原样保留" : `没有 pwsh_run 精确输出 R3 文本；实际输出: ${JSON.stringify(
      runCalls.map((event) => event.result?.slice(0, 200)),
    )}`,
  )
}
{
  // R4
  const needle = expected.raw_expect.R4_contains
  const call = runCalls.find((event) => (event.result ?? "").includes(needle))
  add(
    "R4",
    Boolean(call),
    call ? `输出包含 ${needle}` : `没有 pwsh_run 输出包含 ${needle}；实际输出: ${JSON.stringify(
      runCalls.map((event) => event.result?.slice(0, 200)),
    )}`,
  )
}

// 5. natural N1-N4
for (const naturalCase of cases.natural_cases) {
  const spec = expected.natural_expect[naturalCase.id]
  const candidates = callsOf(spec.tool).filter((event) => event.status === "completed")
  const matched = candidates.find((event) => {
    const input = isRecord(event.input) ? event.input : {}
    const result = event.result ?? ""
    if (spec.input_check === "drive_c") {
      return (input.DriveName === undefined || String(input.DriveName).toUpperCase() === "C") && result.includes('"Name":"C"')
    }
    if (spec.input_check === "wuauserv") {
      return String(input.Name ?? "").toLowerCase() === "wuauserv" && result.includes("wuauserv")
    }
    if (spec.input_check === "tcp_args") {
      return (
        input.ComputerName === "127.0.0.1" &&
        Number(input.Port) === 445 &&
        Number(input.TimeoutMs) === 500 &&
        result.includes("Reachable")
      )
    }
    if (spec.input_check === "process_list") {
      const parsed = parseResultArray(result)
      return (
        typeof input.Name === "string" &&
        /opencode/i.test(input.Name) &&
        Number(input.Max) === 2 &&
        result.includes("opencode") &&
        Array.isArray(parsed) &&
        parsed.length <= 2
      )
    }
    return false
  })
  if (matched) {
    add(naturalCase.id, true, `使用 ${spec.tool}，参数与结果符合预期`)
  } else if (candidates.length > 0) {
    add(naturalCase.id, false, `调用了 ${spec.tool} 但参数/结果不符: ${JSON.stringify(candidates.map((e) => ({ input: e.input, result: e.result?.slice(0, 160) })))}`)
  } else {
    const others = calls
      .filter((event) => event.tool !== spec.tool && ["shell", "read", "write", "edit", "pwsh_run"].includes(event.tool))
      .map((event) => event.tool)
    add(naturalCase.id, false, `未调用期望工具 ${spec.tool}；实际调用过的其他工具: ${JSON.stringify([...new Set(others)])}`)
  }
}

const toolCounts: Record<string, number> = {}
for (const event of calls) toolCounts[event.tool] = (toolCounts[event.tool] ?? 0) + 1

const passed = results.filter((item) => item.pass).length
const failed = results.length - passed
console.log(`会话: ${sessionID}（agent=${calls[0]?.agent ?? "?"}）`)
console.log("工具调用统计:", JSON.stringify(toolCounts))
const shellCalls = callsOf("shell")
if (shellCalls.length > 0) {
  console.log(`注意：子代理调用了内置 shell ${shellCalls.length} 次:`)
  for (const call of shellCalls.slice(0, 5)) {
    const command = isRecord(call.input) ? call.input.command : undefined
    console.log(`  - ${String(command).slice(0, 200)}`)
  }
}
for (const result of results) {
  console.log(`${result.pass ? "PASS" : "FAIL"} ${result.id}: ${result.detail}`)
}
console.log(`合计: ${passed} 通过 / ${failed} 失败（共 ${results.length} 项）`)

const outDir = path.join(playgroundDir, "out")
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(
  path.join(outDir, "grade.json"),
  JSON.stringify({ sessionID, passed, failed, total: results.length, toolCounts, results }, null, 2),
  "utf8",
)

if (failed > 0) process.exit(1)

import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import plugin from "../src/index.js"

const tempDirs: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

function makeTempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pwsh-toolkit-plugin-")))
  tempDirs.push(dir)
  return dir
}

afterAll(async () => {
  for (const cleanup of cleanups) await cleanup()
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

interface RegisteredTool {
  name: string
  description: string
  input: unknown
  options?: { namespace?: string; codemode?: boolean }
  execute: (input: unknown, context: ToolContext) => Promise<{ content?: string; metadata?: Record<string, unknown> }>
}

async function setupPlugin(dir: string, options: Record<string, unknown> = {}) {
  const tools = new Map<string, RegisteredTool>()
  const namespaces: Array<{ name: string; description: string }> = []
  const permissionCalls: Array<{ action: string; resources: string[] }> = []

  const ctx = {
    options,
    location: { directory: dir, project: { directory: dir, canonical: dir } },
    permission: {
      assert: async (input: { action: string; resources: string[] }) => {
        permissionCalls.push(input)
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        const added = new Map<string, RegisteredTool>()
        callback({
          namespace: (ns: { name: string; description: string }) => namespaces.push(ns),
          add: (tool: RegisteredTool) => {
            tools.set(tool.name, tool)
            added.set(tool.name, tool)
          },
        })
        return {
          dispose: async () => {
            for (const [name, tool] of added) {
              if (tools.get(name) === tool) tools.delete(name)
            }
          },
        }
      },
    },
  }

  const cleanup = await plugin.setup(ctx as never)
  if (typeof cleanup === "function") cleanups.push(cleanup)
  return { tools, namespaces, permissionCalls }
}

function makeContext(): ToolContext {
  return {
    sessionID: "ses_test",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
    progress: async () => {},
    tool: {},
  } as unknown as ToolContext
}

async function waitFor(check: () => boolean, timeoutMs = 6000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (check()) return true
    await Bun.sleep(100)
  }
  return check()
}

describe("plugin 注册", () => {
  test("setup 注册 pwsh 命名空间下 1 个 run 与 9 个内置命令，并可调用", async () => {
    const dir = makeTempDir()
    const { tools, namespaces, permissionCalls } = await setupPlugin(dir)

    expect(namespaces.length).toBe(1)
    expect(namespaces[0].name).toBe("pwsh")
    expect([...tools.keys()]).toEqual([
      "run",
      "pipeline",
      "exec",
      "process_list",
      "service_status",
      "port_listen",
      "eventlog_recent",
      "disk_usage",
      "dns_resolve",
      "tcp_test",
      "service_restart",
      "process_stop",
    ])
    for (const tool of tools.values()) {
      expect(tool.options).toEqual({ namespace: "pwsh", codemode: true })
      expect((tool.input as { type: string }).type).toBe("object")
    }

    const result = await tools.get("process_list")!.execute({ Max: 1 }, makeContext())
    expect(permissionCalls).toEqual([])
    expect(result.metadata?.ok).toBe(true)
    expect(JSON.parse(result.content ?? "[]").length).toBe(1)
  })

  test("项目级 .opencode/pwsh-commands.json 扩展的 cmdlet 命令可注册并执行", async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, "package.json"), '{"name":"demo","version":"1.0.0"}', "utf8")
    const manifest = path.join(dir, ".opencode", "pwsh-commands.json")
    fs.mkdirSync(path.dirname(manifest), { recursive: true })
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        commands: [
          {
            name: "see_pkg",
            description: "列出项目根目录下的 package.json",
            kind: "cmdlet",
            cmdlet: "Get-ChildItem",
            fixed: { Path: dir },
            risk: "read",
            params: { Filter: { type: "string", required: true } },
          },
        ],
      }),
      "utf8",
    )
    const { tools, permissionCalls } = await setupPlugin(dir)
    expect(tools.has("see_pkg")).toBe(true)
    const result = await tools.get("see_pkg")!.execute({ Filter: "package.json" }, makeContext())
    // 自定义清单命令即使 risk=read 也要走权限检查
    expect(permissionCalls.length).toBe(1)
    expect(result.metadata?.ok).toBe(true)
    expect(result.content).toContain("package.json")
  })

  test("命令清单热更新：从无到有创建、再修改删除命令都自动生效", async () => {
    const dir = makeTempDir()
    const { tools, permissionCalls } = await setupPlugin(dir)
    expect(tools.size).toBe(12)

    const manifest = path.join(dir, ".opencode", "pwsh-commands.json")
    fs.mkdirSync(path.dirname(manifest), { recursive: true })
    const makeCommand = (name: string) => ({
      name,
      description: `${name} 测试命令`,
      kind: "cmdlet",
      cmdlet: "Get-Random",
      fixed: { Minimum: 1, Maximum: 2 },
      risk: "read",
    })
    fs.writeFileSync(
      manifest,
      JSON.stringify({ commands: [makeCommand("calc_one"), makeCommand("calc_two")] }),
      "utf8",
    )
    expect(await waitFor(() => tools.has("calc_one") && tools.has("calc_two"))).toBe(true)
    expect(tools.size).toBe(14)

    const result = await tools.get("calc_two")!.execute({}, makeContext())
    expect(permissionCalls.length).toBe(1)
    expect(result.content).toBe("[1]")

    fs.writeFileSync(manifest, JSON.stringify({ commands: [makeCommand("calc_two")] }), "utf8")
    expect(await waitFor(() => !tools.has("calc_one"))).toBe(true)
    expect(tools.has("calc_two")).toBe(true)
    expect(tools.size).toBe(13)
  })

  test("启用 log 后记录每次调用的参数、实际命令、输出与错误", async () => {
    const dir = makeTempDir()
    const logDir = path.join(dir, "logs")
    const { tools } = await setupPlugin(dir, { log: true, logDir })
    const context = makeContext()

    const okResult = await tools.get("process_list")!.execute({ Max: 1 }, context)
    expect(okResult.metadata?.ok).toBe(true)

    const badResult = await tools.get("dns_resolve")!.execute({}, context)
    expect(badResult.metadata?.ok).toBe(false)

    const files = fs.readdirSync(logDir).sort()
    expect(files).toEqual(["pwsh-toolkit-errors.jsonl", "pwsh-toolkit.log"])
    const okLines = fs
      .readFileSync(path.join(logDir, "pwsh-toolkit.log"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    const errorLines = fs
      .readFileSync(path.join(logDir, "pwsh-toolkit-errors.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))

    expect(okLines.length).toBe(1)
    expect(okLines[0]).toMatchObject({
      status: "ok",
      tool: "pwsh_process_list",
      sessionID: "ses_test",
      agent: "build",
      messageID: "msg_1",
      callID: "call_1",
      input: { Max: 1 },
      output: okResult.content,
      metadata: { ok: true, command: "process_list", kind: "script" },
    })
    expect(okLines[0].command).toMatchObject({ kind: "script", script: expect.stringContaining("process_list.ps1") })
    expect(typeof okLines[0].durationMs).toBe("number")

    expect(errorLines.length).toBe(1)
    expect(errorLines[0]).toMatchObject({
      status: "error",
      tool: "pwsh_dns_resolve",
      sessionID: "ses_test",
      input: {},
      output: badResult.content,
    })
    expect(errorLines[0].output).toContain("参数错误")
  })
})

import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { PermissionDomain } from "@opencode/plugin/promise/permission"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { resolveOptions } from "../src/config.js"
import { executeCommand, executeExec, executePipeline, executeRun, type HostContext } from "../src/executor.js"
import { createEngine } from "../src/runner.js"
import type { CommandSpec } from "../src/types.js"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const tempDirs: string[] = []

function makeTempDir(prefix = "pwsh-toolkit-exec-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function makeContext(signal = new AbortController().signal): ToolContext {
  return {
    sessionID: "ses_test",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal,
    progress: async () => {},
    tool: {},
  } as unknown as ToolContext
}

interface PermissionCall {
  action: string
  resources: string[]
  save?: string[]
  metadata?: Record<string, unknown>
}

function makeHost(projectDir: string, overrides: Record<string, unknown> = {}) {
  const calls: PermissionCall[] = []
  const permission = {
    assert: async (input: PermissionCall) => {
      calls.push(input)
    },
  } as unknown as PermissionDomain
  const options = resolveOptions(
    { manifest: false, managedOutputDir: path.join(projectDir, "managed-output"), ...overrides },
    pluginRoot,
    projectDir,
  )
  const host: HostContext = {
    location: { directory: projectDir, project: { directory: projectDir, canonical: projectDir } },
    permission,
    options,
    engine: createEngine(options),
  }
  return { host, calls }
}

function customCommand(script: string, risk: CommandSpec["risk"] = "read"): CommandSpec {
  return {
    name: "custom_echo",
    description: "test",
    kind: "script",
    script,
    risk,
    builtin: false,
    params: {
      Text: { type: "string", required: true },
    },
  }
}

describe("executeCommand", () => {
  test("内置只读命令默认免确认并返回结构化 JSON", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const command: CommandSpec = {
      name: "process_list",
      description: "test",
      kind: "script",
      script: path.join(pluginRoot, "pwsh", "presets", "process_list.ps1"),
      risk: "read",
      builtin: true,
      params: { Max: { type: "integer", default: 1, minimum: 1, maximum: 500 } },
    }
    const result = await executeCommand(host, command, {}, makeContext())
    expect(calls).toEqual([])
    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.command).toBe("process_list")
    const data = JSON.parse(result.content)
    expect(Array.isArray(data)).toBe(true)
    expect(data.length).toBe(1)
  })

  test("allowRead=false 时只读命令也会走权限检查", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir, { allowRead: false })
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    const result = await executeCommand(host, customCommand(script), { Text: "你好" }, makeContext())
    expect(result.metadata.ok).toBe(true)
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].resources).toEqual(["custom_echo"])
    expect(calls[0].save).toEqual(["custom_echo"])
    expect(JSON.parse(result.content)).toEqual(["你好"])
  })

  test("清单自定义的只读命令不会自动放行", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir, { allowRead: true })
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    const result = await executeCommand(host, customCommand(script, "read"), { Text: "x" }, makeContext())
    expect(result.metadata.ok).toBe(true)
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].metadata?.risk).toBe("read")
  })

  test("写操作和危险操作会带上风险等级请求确认", async () => {
    const dir = makeTempDir()
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    for (const risk of ["write", "danger"] as const) {
      const { host, calls } = makeHost(dir)
      await executeCommand(host, customCommand(script, risk), { Text: "x" }, makeContext())
      expect(calls.length).toBe(1)
      expect(calls[0].metadata?.risk).toBe(risk)
    }
  })

  test("工作目录越出项目时先请求 external_directory 授权", async () => {
    const dir = makeTempDir()
    const outside = makeTempDir("pwsh-toolkit-outside-")
    const { host, calls } = makeHost(dir)
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    const result = await executeCommand(host, customCommand(script), { Text: "x", workdir: outside }, makeContext())
    expect(result.metadata.ok).toBe(true)
    expect(calls.length).toBe(2)
    expect(calls[0].action).toBe("external_directory")
    expect(calls[0].resources[0].endsWith("/*")).toBe(true)
    expect(calls[1].action).toBe("pwsh")
    expect(result.metadata.workdir).toBe(outside)
  })

  test("参数校验失败不触发权限也不执行命令", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    const result = await executeCommand(host, customCommand(script), {}, makeContext())
    expect(calls).toEqual([])
    expect(result.content).toContain("参数错误")
    expect(result.content).toContain("缺少必填参数: Text")
    expect(result.metadata.ok).toBe(false)
  })

  test("权限被拒绝时异常向上抛出，不返回普通结果", async () => {
    const dir = makeTempDir()
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\nWrite-Output $Text", "utf8")
    const options = resolveOptions({ manifest: false }, pluginRoot, dir)
    const host: HostContext = {
      location: { directory: dir },
      permission: {
        assert: async () => {
          throw new Error("用户拒绝执行")
        },
      } as unknown as PermissionDomain,
      options,
      engine: createEngine(options),
    }
    await expect(executeCommand(host, customCommand(script, "write"), { Text: "x" }, makeContext())).rejects.toThrow(
      "用户拒绝执行",
    )
  })
})

describe("executeRun", () => {
  test("原始脚本默认请求确认，并返回 stdout 与退出码", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const result = await executeRun(host, { script: "Write-Output '中文输出'; Write-Output 'second'" }, makeContext())
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].resources).toEqual(["run"])
    expect(result.metadata.ok).toBe(true)
    expect(result.content).toContain("中文输出")
    expect(result.content).toContain("second")

    const failed = await executeRun(host, { script: "cmd /c exit 5" }, makeContext())
    expect(failed.metadata.ok).toBe(false)
    expect(failed.content).toContain("[退出码 5]")
  })

  test("原始脚本参数校验失败返回参数错误", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const result = await executeRun(host, { script: "" }, makeContext())
    expect(calls).toEqual([])
    expect(result.content).toContain("参数错误")
  })

  test("原始脚本输出被截断时保存完整输出到托管文件", async () => {
    const dir = makeTempDir()
    const { host } = makeHost(dir, { maxOutputLines: 10, maxOutputBytes: 10000 })
    const lines = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`)
    const script = lines.map((line) => `Write-Output '${line}'`).join("; ")
    const result = await executeRun(host, { script }, makeContext())
    expect(result.metadata.truncated).toBe(true)
    const managedPath = result.metadata.managedOutputPath as string
    expect(typeof managedPath).toBe("string")
    expect(path.dirname(managedPath)).toBe(host.options.managedOutputDir)
    expect(fs.existsSync(managedPath)).toBe(true)
    const saved = fs.readFileSync(managedPath, "utf8")
    expect(saved).toContain("line-1")
    expect(saved).toContain("line-25")
    expect(result.content).toContain("line-1")
    expect(result.content).toContain("line-25")
    expect(result.content).not.toContain("line-10")
    expect(result.content).not.toContain("line-11")
    expect(result.content).toContain(managedPath)
  })
})

describe("executable 命令", () => {
  test("通过清单参数构造 argv，调用外部 CLI 并走权限检查/managed output", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir, { maxOutputLines: 10, maxOutputBytes: 10000 })
    const command: CommandSpec = {
      name: "node_print",
      description: "打印文本",
      kind: "executable",
      program: "node",
      args: [
        "-e",
        "for (let i = 0; i < 12; i++) console.log(process.argv[1] + '-' + i)",
        { param: "Text" },
      ],
      risk: "read",
      builtin: false,
      params: { Text: { type: "string", required: true } },
    }
    const text = `中文 ' 单引号 "双引号" $env ; |`
    const result = await executeCommand(host, command, { Text: text }, makeContext())
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].metadata?.kind).toBe("executable")
    expect(calls[0].metadata?.target).toBe("node")
    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.program).toBe("node")
    expect(result.content).toContain(`${text}-0`)
    expect(result.metadata.truncated).toBe(true)
    const managedPath = result.metadata.managedOutputPath as string
    expect(fs.existsSync(managedPath)).toBe(true)
    expect(fs.readFileSync(managedPath, "utf8")).toContain(`${text}-11`)
    expect(result.content).toContain(`${text}-11`)
    expect(result.content).not.toContain(`${text}-5`)
    expect(result.content).toContain(managedPath)
  })

  test("外部程序输出中的 ANSI 颜色码被去除", async () => {
    const dir = makeTempDir()
    const { host } = makeHost(dir)
    const result = await executeExec(
      host,
      {
        program: "node",
        args: ["-e", "console.log('\\x1b[31;1mred\\x1b[0m plain')"],
      },
      makeContext(),
    )
    expect(result.metadata.ok).toBe(true)
    expect(result.content).toBe("red plain")
  })
})

describe("executePipeline", () => {
  test("调用任意 cmdlet 管道：权限检查、workdir、过滤排序选择限制", async () => {
    const dir = makeTempDir()
    const sub = path.join(dir, "sub")
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(dir, "a.log"), "a".repeat(5), "utf8")
    fs.writeFileSync(path.join(dir, "b.log"), "b".repeat(50), "utf8")
    fs.writeFileSync(path.join(sub, "c.log"), "c".repeat(80), "utf8")
    const { host, calls } = makeHost(dir)
    const result = await executePipeline(
      host,
      {
        cmdlet: "Get-ChildItem",
        params: { Path: ".", Recurse: true, File: true },
        where: [{ property: "Name", operator: "like", value: "*.log" }, { property: "Length", operator: "gt", value: 10 }],
        sort: [{ property: "Length", descending: true }],
        select: ["Name", "Length"],
        limit: 2,
      },
      makeContext(),
    )
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].resources).toEqual(["pipeline"])
    expect(calls[0].metadata?.cmdlet).toBe("Get-ChildItem")
    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.command).toBe("pipeline")
    expect(JSON.parse(result.content)).toEqual([
      { Name: "c.log", Length: 80 },
      { Name: "b.log", Length: 50 },
    ])
  }, 20_000)

  test("未指定 select 时返回默认字段并在 metadata 中记录 defaultSelect", async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, "a.txt"), "a".repeat(10), "utf8")
    fs.writeFileSync(path.join(dir, "b.txt"), "b".repeat(20), "utf8")
    const { host } = makeHost(dir)
    const result = await executePipeline(
      host,
      { cmdlet: "Get-ChildItem", params: { Path: ".", File: true }, sort: [{ property: "Length", descending: true }] },
      makeContext(),
    )
    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.defaultSelect).toEqual(expect.arrayContaining(["Name", "Length"]))
    const data = JSON.parse(result.content) as Array<Record<string, unknown>>
    expect(data.map((item) => item.Name)).toEqual(["b.txt", "a.txt"])
    expect(data[0]).not.toHaveProperty("VersionInfo")
  }, 20_000)

  test("非法输入返回参数错误且不触发权限", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const result = await executePipeline(host, { cmdlet: "Not a cmdlet!" }, makeContext())
    expect(calls).toEqual([])
    expect(result.content).toContain("参数错误")
  })
})

describe("executeExec", () => {
  test("调用外部 node 程序：argv 原样、env 注入、权限检查", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const weird = `中文 '单引号' "双引号" $var ; | &`
    const result = await executeExec(
      host,
      {
        program: "node",
        args: [
          "-e",
          "console.log(process.argv[1]); console.log('env=' + process.env.PWSH_TOOLKIT_TEST)",
          weird,
        ],
        env: { PWSH_TOOLKIT_TEST: "值123" },
      },
      makeContext(),
    )
    expect(calls.length).toBe(1)
    expect(calls[0].action).toBe("pwsh")
    expect(calls[0].resources).toEqual(["exec"])
    expect(calls[0].metadata?.program).toBe("node")
    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.program).toBe("node")
    expect(result.content).toContain(weird)
    expect(result.content).toContain("env=值123")
  }, 20_000)

  test("非法输入返回参数错误", async () => {
    const dir = makeTempDir()
    const { host, calls } = makeHost(dir)
    const result = await executeExec(host, { program: "node", args: "not-array" }, makeContext())
    expect(calls).toEqual([])
    expect(result.content).toContain("参数错误")
    expect(result.content).toContain("args 必须是字符串数组")
  })
})

describe("managed output", () => {
  test("结构化命令输出被截断时保存完整 JSON 到托管文件", async () => {
    const dir = makeTempDir()
    const { host } = makeHost(dir, { maxOutputBytes: 1024, maxOutputLines: 1000 })
    const script = path.join(dir, "echo.ps1")
    fs.writeFileSync(script, "param([string]$Text)\n[pscustomobject]@{ Text = $Text }", "utf8")
    const text = "长文本".repeat(500)
    const result = await executeCommand(host, customCommand(script), { Text: text }, makeContext())
    expect(result.metadata.truncated).toBe(true)
    const managedPath = result.metadata.managedOutputPath as string
    expect(fs.existsSync(managedPath)).toBe(true)
    const saved = JSON.parse(fs.readFileSync(managedPath, "utf8"))
    expect(saved[0].Text).toBe(text)
    expect(result.content).toContain(managedPath)
    expect(Buffer.byteLength(result.content, "utf8")).toBeLessThanOrEqual(1024)
  })

  test("没有截断时不写托管文件", async () => {
    const dir = makeTempDir()
    const { host } = makeHost(dir)
    const result = await executeRun(host, { script: "Write-Output 'short'" }, makeContext())
    expect(result.metadata.truncated).toBe(false)
    expect(result.metadata.managedOutputPath).toBeUndefined()
    expect(fs.existsSync(host.options.managedOutputDir)).toBe(false)
  })
})

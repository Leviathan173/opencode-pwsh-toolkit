import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveOptions } from "../src/config.js"
import { createEngine, defaultRunnerPath, runPowerShell } from "../src/runner.js"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const options = resolveOptions({ manifest: false }, pluginRoot, pluginRoot)
const engine = createEngine(options)
const runnerPath = defaultRunnerPath(pluginRoot)
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwsh-toolkit-runner-"))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function writeScript(name: string, content: string): string {
  const dir = makeTempDir()
  const file = path.join(dir, name)
  fs.writeFileSync(file, content, "utf8")
  return file
}

describe("runner.ts + runner.ps1", () => {
  test("结构化命令：参数绑定、固定参数、中文与注入字符按字面量传递", async () => {
    const script = writeScript(
      "echo.ps1",
      [
        "param([string]$Text, [string]$Fixed)",
        "[pscustomobject][ordered]@{ Text = $Text; Fixed = $Fixed; Len = $Text.Length }",
      ].join("\n"),
    )
    const payloadText = `中文'); Remove-Item -Recurse 'C:\\nonexistent'; $(throw 'pwned'); \`反引号\` "双引号"`
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "echo_test",
        invoke: { kind: "script", path: script },
        fixedParams: { Fixed: "固定值" },
        params: { Text: payloadText },
        allowedParams: { Text: { type: "string" }, Fixed: { type: "string" } },
      },
    })
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(0)
    const data = result.data as Array<{ Text: string; Fixed: string; Len: number }>
    expect(data[0].Text).toBe(payloadText)
    expect(data[0].Fixed).toBe("固定值")
    expect(data[0].Len).toBe(payloadText.length)
  })

  test("结构化命令：直接调用 cmdlet 并绑定固定参数与用户参数", async () => {
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "pick_number",
        invoke: { kind: "cmdlet", command: "Get-Random" },
        fixedParams: { Minimum: 1 },
        params: { Maximum: 2 },
        allowedParams: { Maximum: { type: "integer" } },
      },
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([1])
  })

  test("executable 命令：Node/npm 通过 PowerShell 调用，特殊字符逐参数传递不丢引号", async () => {
    const weird = `值 with ' single " double $var ; | & > < 中文 🚀`
    const node = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "node_echo",
        invoke: {
          kind: "executable",
          program: "node",
          args: [
            "-e",
            "console.log(process.argv[1]); console.error('err-' + process.argv[1].length)",
            weird,
          ],
        },
        fixedParams: {},
        params: {},
        allowedParams: {},
      },
    })
    expect(node.ok).toBe(true)
    expect(node.exitCode).toBe(0)
    expect(node.stdout).toBe(`${weird}\n`)
    expect(node.stderr).toContain(`err-${weird.length}`)

    const failed = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "node_exit",
        invoke: { kind: "executable", program: "node", args: ["-e", "process.exit(7)"] },
        fixedParams: {},
        params: {},
        allowedParams: {},
      },
    })
    expect(failed.ok).toBe(false)
    expect(failed.exitCode).toBe(7)

    const npm = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 20_000,
      payload: {
        mode: "command",
        command: "npm_version",
        invoke: { kind: "executable", program: "npm", args: ["--version"] },
        fixedParams: {},
        params: {},
        allowedParams: {},
      },
    })
    expect(npm.ok).toBe(true)
    expect(npm.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
  }, 30_000)

  test("executable 命令：超时终止外部子进程", async () => {
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 800,
      payload: {
        mode: "command",
        command: "node_sleep",
        invoke: { kind: "executable", program: "node", args: ["-e", "setTimeout(() => {}, 15000)"] },
        fixedParams: {},
        params: {},
        allowedParams: {},
      },
    })
    expect(result.ok).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.error).toContain("执行超时")
  }, 20_000)

  test("pipeline 模式：任意 cmdlet 支持递归枚举、过滤、排序、选择和条数限制", async () => {
    const dir = makeTempDir()
    const sub = path.join(dir, "sub")
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(dir, "a.log"), "a".repeat(5), "utf8")
    fs.writeFileSync(path.join(dir, "b.log"), "b".repeat(50), "utf8")
    fs.writeFileSync(path.join(dir, "c.txt"), "c".repeat(100), "utf8")
    fs.writeFileSync(path.join(sub, "d.log"), "d".repeat(80), "utf8")
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "pipeline",
        cmdlet: "Get-ChildItem",
        params: { Path: dir, Recurse: true, File: true },
        where: [
          { property: "Name", operator: "like", value: "*.log" },
          { property: "Length", operator: "gt", value: 10 },
        ],
        sort: [{ property: "Length", descending: true }],
        select: ["Name", "Length"],
        limit: 2,
      },
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([
      { Name: "d.log", Length: 80 },
      { Name: "b.log", Length: 50 },
    ])
  }, 20_000)

  test("pipeline 模式：未指定 select 时按默认显示字段精简并报告 defaultSelect", async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, "big.txt"), "x".repeat(100), "utf8")
    fs.writeFileSync(path.join(dir, "small.txt"), "y".repeat(5), "utf8")
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "pipeline",
        cmdlet: "Get-ChildItem",
        params: { Path: dir, File: true },
        sort: [{ property: "Length", descending: true }],
        limit: 2,
      },
    })
    expect(result.ok).toBe(true)
    expect(result.defaultSelect).toEqual(expect.arrayContaining(["Name", "Length"]))
    const data = result.data as Array<Record<string, unknown>>
    expect(data.map((item) => item.Name)).toEqual(["big.txt", "small.txt"])
    expect(data[0]).not.toHaveProperty("VersionInfo")
    expect(data[0]).not.toHaveProperty("Directory")
    expect(String(data[0].LastWriteTime)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  }, 20_000)

  test("pipeline 模式：结果字符串中的 ANSI 控制序列被清除", async () => {
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "pipeline",
        cmdlet: "Write-Output",
        params: { InputObject: "\u001b[31mred\u001b[0m" },
      },
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(["red"])
  }, 20_000)

  test("pipeline 模式：select '*' 时过滤嵌套噪声属性与 UTC 重复字段", async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, "a.txt"), "a", "utf8")
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "pipeline",
        cmdlet: "Get-ChildItem",
        params: { Path: dir, File: true },
        select: ["*"],
        limit: 1,
      },
    })
    expect(result.ok).toBe(true)
    expect(result.defaultSelect).toBeUndefined()
    const item = (result.data as Array<Record<string, unknown>>)[0]
    for (const noisy of ["VersionInfo", "Directory", "Parent", "ResolvedTarget", "LinkTarget", "ModeWithoutHardLink"]) {
      expect(item).not.toHaveProperty(noisy)
    }
    expect(Object.keys(item).filter((key) => key.endsWith("Utc"))).toEqual([])
    expect(item).toHaveProperty("Name", "a.txt")
  }, 20_000)

  test("原始脚本：递归函数与本次调用的环境变量，跨调用不泄漏", async () => {
    const script = [
      "$env:PWSH_TOOLKIT_FACTOR = '3'",
      "function Get-Sum([int]$n) { if ($n -le 0) { return 0 }; return $n + (Get-Sum ($n - 1)) }",
      "function Walk([int]$d) { if ($d -le 0) { return }; Write-Output ('depth=' + $d + ' factor=' + $env:PWSH_TOOLKIT_FACTOR); Walk ($d - 1) }",
      "Write-Output ('sum=' + (Get-Sum 5))",
      "Walk 3",
    ].join("\n")
    const first = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: { mode: "script", script },
    })
    expect(first.ok).toBe(true)
    const lines = first.stdout.trim().split(/\r?\n/)
    expect(lines).toContain("sum=15")
    expect(lines).toContain("depth=3 factor=3")
    expect(lines).toContain("depth=2 factor=3")
    expect(lines).toContain("depth=1 factor=3")

    const second = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: { mode: "script", script: "Write-Output ('factor=' + $env:PWSH_TOOLKIT_FACTOR)" },
    })
    expect(second.ok).toBe(true)
    expect(second.stdout.trim()).toBe("factor=")
  }, 30_000)

  test("结构化命令：固定参数不允许覆盖，未声明参数被拒绝", async () => {
    const script = writeScript("echo.ps1", "param([string]$Fixed)\nWrite-Output $Fixed")
    const override = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "echo_test",
        invoke: { kind: "script", path: script },
        fixedParams: { Fixed: "fixed" },
        params: { Fixed: "hacked" },
        allowedParams: { Fixed: { type: "string" } },
      },
    })
    expect(override.ok).toBe(false)
    expect(override.error).toContain("固定值")

    const unknown = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: {
        mode: "command",
        command: "echo_test",
        invoke: { kind: "script", path: script },
        fixedParams: {},
        params: { Evil: "x" },
        allowedParams: { Fixed: { type: "string" } },
      },
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain("未在命令清单中声明")
  })

  test("原始脚本：输出中文、返回退出码、终止错误", async () => {
    const zh = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: { mode: "script", script: "Write-Output '中文测试：你好世界'" },
    })
    expect(zh.ok).toBe(true)
    expect(zh.exitCode).toBe(0)
    expect(zh.stdout).toContain("中文测试：你好世界")

    const code = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: { mode: "script", script: "cmd /c exit 3" },
    })
    expect(code.ok).toBe(false)
    expect(code.exitCode).toBe(3)
    expect(code.error).toContain("3")

    const thrown = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      payload: { mode: "script", script: "throw 'boom'" },
    })
    expect(thrown.ok).toBe(false)
    expect(thrown.exitCode).toBe(1)
    expect(thrown.error).toContain("boom")
    expect(thrown.stderr).toContain("boom")
  })

  test("超时会终止进程树", async () => {
    const started = Date.now()
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 800,
      payload: { mode: "script", script: "Start-Sleep -Seconds 15" },
    })
    expect(result.ok).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.error).toContain("执行超时")
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  test("AbortSignal 会取消执行", async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 20_000,
      signal: controller.signal,
      payload: { mode: "script", script: "Start-Sleep -Seconds 15" },
    })
    expect(result.ok).toBe(false)
    expect(result.aborted).toBe(true)
    expect(result.error).toContain("取消")
  })

  test("原始输出超过捕获上限时标记截断", async () => {
    const result = await runPowerShell({
      engine,
      runnerPath,
      workdir: pluginRoot,
      timeoutMs: 15_000,
      maxCaptureBytes: 64,
      payload: { mode: "script", script: "'x' * 1000" },
    })
    expect(result.ok).toBe(true)
    expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThanOrEqual(64)
  })
})

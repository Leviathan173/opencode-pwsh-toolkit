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

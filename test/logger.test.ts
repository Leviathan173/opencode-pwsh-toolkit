import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ToolLogger } from "../src/logger.js"

const tempDirs: string[] = []
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwsh-toolkit-log-"))
  tempDirs.push(dir)
  return dir
}

function okEntry(index: number) {
  return {
    ts: "2026-12-16T04:00:00.000Z",
    status: "ok" as const,
    tool: "pwsh_run",
    sessionID: "ses_test",
    input: { script: `Write-Output '第${index}条中文日志'` },
    output: "x".repeat(80),
  }
}

describe("ToolLogger", () => {
  test("未配置目录时禁用且不写文件", () => {
    const logger = new ToolLogger({})
    expect(logger.enabled).toBe(false)
    expect(logger.regularFilePath()).toBeUndefined()
    expect(logger.errorFilePath()).toBeUndefined()
    expect(() => logger.write(okEntry(1))).not.toThrow()
  })

  test("成功日志写入滚动文件，错误日志单独追加且不轮转", () => {
    const dir = makeTempDir()
    const logger = new ToolLogger({ dir, maxBytes: 300, maxFiles: 2 })
    expect(logger.enabled).toBe(true)
    expect(path.basename(logger.regularFilePath()!)).toBe("pwsh-toolkit.log")
    expect(path.basename(logger.errorFilePath()!)).toBe("pwsh-toolkit-errors.jsonl")

    for (let i = 0; i < 12; i++) logger.write(okEntry(i))
    for (let i = 0; i < 5; i++) {
      logger.write({
        ts: "2026-12-16T04:00:01.000Z",
        status: "error",
        tool: "pwsh_exec",
        error: `权限被拒绝-${i}`,
        input: { program: "node" },
      })
    }

    const regular = logger.regularFilePath()!
    const errorFile = logger.errorFilePath()!
    const backup1 = path.join(dir, "pwsh-toolkit.1.log")
    const backup2 = path.join(dir, "pwsh-toolkit.2.log")
    expect(fs.existsSync(regular)).toBe(true)
    expect(fs.existsSync(backup1)).toBe(true)
    expect(fs.existsSync(backup2)).toBe(true)
    expect(fs.existsSync(path.join(dir, "pwsh-toolkit.3.log"))).toBe(false)
    expect(fs.statSync(regular).size).toBeLessThanOrEqual(300)
    expect(fs.statSync(backup1).size).toBeLessThanOrEqual(300)
    expect(fs.statSync(backup2).size).toBeLessThanOrEqual(300)

    const regularLines = fs
      .readFileSync(regular, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    expect(regularLines.length).toBeGreaterThan(0)
    expect(regularLines.every((entry) => entry.status === "ok")).toBe(true)

    // 错误日志不轮转：5 条全部在同一个文件，且没有 error 备份文件
    const errorLines = fs.readFileSync(errorFile, "utf8").trim().split(/\r?\n/)
    expect(errorLines.length).toBe(5)
    expect(JSON.parse(errorLines[0]).error).toBe("权限被拒绝-0")
    expect(JSON.parse(errorLines[4]).error).toBe("权限被拒绝-4")
    expect(fs.readdirSync(dir).filter((name) => name.includes("errors")).length).toBe(1)
  })

  test("maxFiles=0 时只保留当前滚动文件并在超限时重置", () => {
    const dir = makeTempDir()
    const logger = new ToolLogger({ dir, maxBytes: 300, maxFiles: 0 })
    for (let i = 0; i < 8; i++) logger.write(okEntry(i))
    expect(fs.existsSync(path.join(dir, "pwsh-toolkit.1.log"))).toBe(false)
    expect(fs.statSync(logger.regularFilePath()!).size).toBeLessThanOrEqual(300)
  })
})

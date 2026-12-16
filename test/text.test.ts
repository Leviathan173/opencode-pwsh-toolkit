import { describe, expect, test } from "bun:test"
import { needsTruncation, truncateOutput } from "../src/text.js"

describe("truncateOutput", () => {
  test("未超限时原样返回", () => {
    const result = truncateOutput("hello\nworld", 1000, 10)
    expect(result).toEqual({ text: "hello\nworld", truncated: false })
    expect(needsTruncation("hello\nworld", 1000, 10)).toBe(false)
    expect(needsTruncation("hello\nworld", 1000, 1)).toBe(true)
    expect(needsTruncation("中文重复", 5, 10)).toBe(true)
  })

  test("带托管文件路径的截断说明包含路径与总行数/字节数", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join("\n")
    const result = truncateOutput(text, 10000, 5, "C:/data/full.log")
    expect(result.truncated).toBe(true)
    expect(result.text).toContain("C:/data/full.log")
    expect(result.text).toContain("共 20 行")
    expect(result.text).toContain("line-5")
    expect(result.text).not.toContain("line-6")
  })

  test("超出行数时只保留前 N 行并追加说明", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join("\n")
    const result = truncateOutput(text, 10000, 5)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain("line-5")
    expect(result.text).not.toContain("line-6")
    expect(result.text).toContain("输出已截断")
  })

  test("超出字节时按 UTF-8 安全截断，不产生乱码替换符", () => {
    const text = "中文输出".repeat(100)
    const result = truncateOutput(text, 100, 1000)
    expect(result.truncated).toBe(true)
    expect(result.text).not.toContain("\uFFFD")
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(100)
    expect(result.text).toContain("输出已截断")
  })
})

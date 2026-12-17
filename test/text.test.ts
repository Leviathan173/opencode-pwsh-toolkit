import { describe, expect, test } from "bun:test"
import { needsTruncation, stripAnsi, truncateOutput } from "../src/text.js"

describe("stripAnsi", () => {
  test("去除 CSI/OSC 控制序列并保留普通文本与中文", () => {
    expect(stripAnsi("\u001b[31;1mFrom https://example.com\u001b[0m")).toBe("From https://example.com")
    expect(stripAnsi("\u001b[7mS-1-5-32-544\u001b[0m")).toBe("S-1-5-32-544")
    expect(stripAnsi("\u001b]0;title\u0007ok")).toBe("ok")
    expect(stripAnsi("普通 中文 文本")).toBe("普通 中文 文本")
  })
})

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
    expect(result.text).toContain("line-1")
    expect(result.text).toContain("line-20")
    expect(result.text).not.toContain("line-10")
    expect(result.text.split("\n").length).toBeLessThanOrEqual(5)
  })

  test("超出行数时保留开头与结尾两段并追加说明", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join("\n")
    const result = truncateOutput(text, 10000, 8)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain("line-1")
    expect(result.text).toContain("line-2")
    expect(result.text).toContain("line-20")
    expect(result.text).toContain("...")
    expect(result.text).not.toContain("line-10")
    expect(result.text).toContain("输出已截断")
    expect(result.text.split("\n").length).toBeLessThanOrEqual(8)
  })

  test("超出字节时按 UTF-8 安全截断，不产生乱码替换符且保留首尾", () => {
    const text = "中文输出".repeat(100)
    const result = truncateOutput(text, 300, 1000)
    expect(result.truncated).toBe(true)
    expect(result.text).not.toContain("\uFFFD")
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(300)
    expect(result.text).toContain("输出已截断")
    expect(result.text).toContain("...")
  })
})

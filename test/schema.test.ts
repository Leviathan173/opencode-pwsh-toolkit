import { describe, expect, test } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveOptions } from "../src/config.js"
import { buildInputSchema, validateCommandInput, validateRunInput } from "../src/schema.js"
import type { CommandSpec } from "../src/types.js"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const options = resolveOptions({ manifest: false }, pluginRoot, pluginRoot)

const command: CommandSpec = {
  name: "demo",
  description: "demo",
  kind: "cmdlet",
  cmdlet: "Get-ChildItem",
  risk: "read",
  builtin: true,
  params: {
    Path: { type: "string", required: true, description: "路径" },
    Filter: { type: "string", default: "*" },
    Recurse: { type: "boolean", default: false },
    Max: { type: "integer", minimum: 1, maximum: 10, default: 5 },
    Mode: { type: "string", enum: ["a", "b"] },
    Tags: { type: "string[]" },
    Ratio: { type: "number", minimum: 0, maximum: 1 },
  },
}

describe("buildInputSchema", () => {
  test("生成 JSON Schema 并带上公共字段", () => {
    const schema = buildInputSchema(command, options) as {
      type: string
      properties: Record<string, Record<string, unknown>>
      required: string[]
      additionalProperties: boolean
    }
    expect(schema.type).toBe("object")
    expect(schema.required).toEqual(["Path"])
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.Path.type).toBe("string")
    expect(schema.properties.Tags.type).toBe("array")
    expect(schema.properties.Tags.items).toEqual({ type: "string" })
    expect(schema.properties.Mode.enum).toEqual(["a", "b"])
    expect(schema.properties.Max.minimum).toBe(1)
    expect(schema.properties.Max.maximum).toBe(10)
    expect(schema.properties.Max.default).toBe(5)
    expect(schema.properties.workdir.type).toBe("string")
    expect(schema.properties.timeoutMs.maximum).toBe(options.maxTimeoutMs)
  })
})

describe("validateCommandInput", () => {
  test("应用默认值并分离公共字段", () => {
    const result = validateCommandInput(command, { Path: "C:/tmp", workdir: "sub", timeoutMs: 5000 }, options)
    expect(result.params).toEqual({ Path: "C:/tmp", Filter: "*", Recurse: false, Max: 5 })
    expect(result.workdir).toBe("sub")
    expect(result.timeoutMs).toBe(5000)
  })

  test("缺少必填参数、未知参数、类型错误都被拒绝", () => {
    expect(() => validateCommandInput(command, {}, options)).toThrow("缺少必填参数: Path")
    expect(() => validateCommandInput(command, { Path: "x", Nope: 1 }, options)).toThrow("未知参数: Nope")
    expect(() => validateCommandInput(command, { Path: 1 }, options)).toThrow("类型应为 string")
    expect(() => validateCommandInput(command, { Path: "x", Max: 0 }, options)).toThrow("不能小于 1")
    expect(() => validateCommandInput(command, { Path: "x", Max: 11 }, options)).toThrow("不能大于 10")
    expect(() => validateCommandInput(command, { Path: "x", Max: 1.5 }, options)).toThrow("类型应为 integer")
    expect(() => validateCommandInput(command, { Path: "x", Mode: "c" }, options)).toThrow("必须是以下值之一")
    expect(() => validateCommandInput(command, { Path: "x", Tags: ["a", 1] }, options)).toThrow("类型应为 string[]")
    expect(() => validateCommandInput(command, { Path: "x", timeoutMs: 100 }, options)).toThrow("timeoutMs")
    expect(() => validateCommandInput(command, { Path: "x", workdir: "" }, options)).toThrow("workdir")
  })
})

describe("validateRunInput", () => {
  test("校验 script 与可选字段", () => {
    expect(validateRunInput({ script: "Get-Date" }, options)).toEqual({ script: "Get-Date", workdir: undefined, timeoutMs: undefined })
    expect(validateRunInput({ script: "Get-Date", timeoutMs: 1000 }, options).timeoutMs).toBe(1000)
    expect(() => validateRunInput({ script: "  " }, options)).toThrow("script")
    expect(() => validateRunInput({ script: "x", extra: 1 }, options)).toThrow("未知参数: extra")
    expect(() => validateRunInput({ script: "x", timeoutMs: 9999999 }, options)).toThrow("timeoutMs")
  })

  test("timeoutMs 超出上限时报错信息提示如何调整", () => {
    expect(() => validateRunInput({ script: "x", timeoutMs: 900000 }, options)).toThrow("调大 maxTimeoutMs")
    expect(() => validateCommandInput(command, { Path: "x", timeoutMs: 900000 }, options)).toThrow("单次调用最长 600 秒")
    expect(() => validateRunInput({ script: "x", timeoutMs: 900000 }, options)).toThrow("收到 900000")
  })
})

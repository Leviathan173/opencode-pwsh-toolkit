import { describe, expect, test } from "bun:test"
import { buildExecutableArgs, parseArgSpec } from "../src/executable.js"
import type { CommandSpec, ParamSpec } from "../src/types.js"

const params: Record<string, ParamSpec> = {
  Text: { type: "string", required: true },
  Count: { type: "integer", default: 1 },
  DryRun: { type: "boolean", default: false },
  Tags: { type: "string[]" },
  Mode: { type: "string", enum: ["a", "b"] },
}

const command: CommandSpec = {
  name: "cli_demo",
  description: "demo",
  kind: "executable",
  program: "node",
  args: [
    "-e",
    { param: "Text" },
    { param: "DryRun", flag: "--dry" },
    { param: "Count", prefix: "--count=" },
    { param: "Tags", prefix: "--tag=" },
    "tail",
  ],
  params,
  risk: "read",
  builtin: false,
}

describe("buildExecutableArgs", () => {
  test("按顺序构造 argv，保留特殊字符，可选参数缺省时跳过", () => {
    const text = `中文 '单引号' "双引号" $var ; | & > < 🚀`
    const args = buildExecutableArgs(command, {
      Text: text,
      DryRun: true,
      Count: 3,
      Tags: ["a", "b c"],
    })
    expect(args).toEqual(["-e", text, "--dry", "--count=3", "--tag=a", "--tag=b c", "tail"])
  })

  test("布尔 flag 为 false 时不出现，数组为空时不产生参数", () => {
    const args = buildExecutableArgs(command, { Text: "x", DryRun: false, Tags: [] })
    expect(args).toEqual(["-e", "x", "tail"])
  })
})

describe("parseArgSpec", () => {
  test("接受字符串、const 和参数引用", () => {
    expect(parseArgSpec("--version", params, "demo", "test")).toBe("--version")
    expect(parseArgSpec({ const: "--json" }, params, "demo", "test")).toBe("--json")
    expect(parseArgSpec({ param: "Text", prefix: "--text=" }, params, "demo", "test")).toEqual({
      param: "Text",
      prefix: "--text=",
    })
    expect(parseArgSpec({ param: "DryRun", flag: "--dry" }, params, "demo", "test")).toEqual({
      param: "DryRun",
      flag: "--dry",
    })
    expect(parseArgSpec({ param: "Tags" }, params, "demo", "test")).toEqual({ param: "Tags" })
  })

  test("拒绝非法 args 定义", () => {
    expect(() => parseArgSpec(123, params, "demo", "test")).toThrow("必须是字符串或对象")
    expect(() => parseArgSpec({ param: "Missing" }, params, "demo", "test")).toThrow("未声明")
    expect(() => parseArgSpec({ param: "DryRun" }, params, "demo", "test")).toThrow("必须使用 flag")
    expect(() => parseArgSpec({ param: "Text", flag: "--text" }, params, "demo", "test")).toThrow("只能用于 boolean")
    expect(() => parseArgSpec({ param: "Text", prefix: "--x", flag: "--y" }, params, "demo", "test")).toThrow(
      "不能同时设置 prefix 和 flag",
    )
    expect(() => parseArgSpec({ param: "Text", extra: 1 }, params, "demo", "test")).toThrow("未知字段")
    expect(() => parseArgSpec({ const: 1 }, params, "demo", "test")).toThrow("const 必须是字符串")
  })
})

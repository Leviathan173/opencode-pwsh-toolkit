import { describe, expect, test } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveOptions } from "../src/config.js"
import { validatePipelineInput } from "../src/pipeline.js"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const options = resolveOptions({ manifest: false }, pluginRoot, pluginRoot)

describe("validatePipelineInput", () => {
  test("规范化完整管道输入并应用默认值", () => {
    const result = validatePipelineInput(
      {
        cmdlet: "Get-ChildItem",
        params: { Path: ".", Recurse: true, Depth: 2, Include: ["*.log", "*.txt"] },
        where: [{ property: "Length", operator: "gt", value: 1024 }],
        sort: [{ property: "LastWriteTime", descending: true }, { property: "Name" }],
        select: ["FullName", "Length"],
        limit: 5,
        workdir: "sub",
        timeoutMs: 5000,
      },
      options,
    )
    expect(result).toEqual({
      cmdlet: "Get-ChildItem",
      params: { Path: ".", Recurse: true, Depth: 2, Include: ["*.log", "*.txt"] },
      where: [{ property: "Length", operator: "gt", value: 1024 }],
      sort: [
        { property: "LastWriteTime", descending: true },
        { property: "Name", descending: false },
      ],
      select: ["FullName", "Length"],
      limit: 5,
      workdir: "sub",
      timeoutMs: 5000,
    })
    expect(
      validatePipelineInput({ cmdlet: "Microsoft.PowerShell.Management\\Get-Process" }, options),
    ).toMatchObject({ cmdlet: "Microsoft.PowerShell.Management\\Get-Process", params: {}, where: [], sort: [], select: [] })
  })

  test("拒绝非法输入", () => {
    expect(() => validatePipelineInput({ cmdlet: "Remove-Item; whoami" }, options)).toThrow("cmdlet")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", extra: 1 }, options)).toThrow("未知参数")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", params: [] }, options)).toThrow("params 必须是对象")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", params: { "Bad-Name": 1 } }, options)).toThrow("参数名非法")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", params: { Deep: { a: 1 } } }, options)).toThrow("基本类型")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", params: { List: [1, { a: 1 }] } }, options)).toThrow(
      "数组元素",
    )
    expect(
      () => validatePipelineInput({ cmdlet: "Get-Process", where: [{ property: "Name", operator: "nope", value: "x" }] }, options),
    ).toThrow("operator")
    expect(
      () => validatePipelineInput({ cmdlet: "Get-Process", where: [{ property: "Name", operator: "eq" }] }, options),
    ).toThrow("缺少 value")
    expect(
      () => validatePipelineInput({ cmdlet: "Get-Process", where: [{ property: "Name", operator: "in", value: "x" }] }, options),
    ).toThrow("基本类型数组")
    expect(
      () => validatePipelineInput({ cmdlet: "Get-Process", where: [{ property: "Name", operator: "like", value: 1 }] }, options),
    ).toThrow("必须是字符串")
    expect(
      () => validatePipelineInput({ cmdlet: "Get-Process", sort: [{ property: "Name", descending: "yes" }] }, options),
    ).toThrow("descending")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", select: ["Name", ""] }, options)).toThrow("select")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", limit: 0 }, options)).toThrow("limit")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", limit: 1001 }, options)).toThrow("limit")
    expect(() => validatePipelineInput({ cmdlet: "Get-Process", timeoutMs: 100 }, options)).toThrow("timeoutMs")
  })
})

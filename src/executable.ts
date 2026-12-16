import type { ArgSpec, CommandSpec, ParamSpec } from "./types.js"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseArgSpec(
  raw: unknown,
  params: Record<string, ParamSpec>,
  commandName: string,
  source: string,
): ArgSpec {
  const prefix = `${source}: 命令 ${commandName} 的 args`
  if (typeof raw === "string") return raw
  if (!isRecord(raw)) throw new Error(`${prefix} 条目必须是字符串或对象`)

  if ("const" in raw) {
    if (typeof raw.const !== "string") throw new Error(`${prefix} 的 const 必须是字符串`)
    for (const key of Object.keys(raw)) {
      if (key !== "const") throw new Error(`${prefix} 含未知字段: ${key}`)
    }
    return raw.const
  }

  if (!("param" in raw) || typeof raw.param !== "string" || raw.param.length === 0) {
    throw new Error(`${prefix} 对象条目必须提供字符串 param 或 const`)
  }
  for (const key of Object.keys(raw)) {
    if (!["param", "prefix", "flag"].includes(key)) throw new Error(`${prefix} 含未知字段: ${key}`)
  }
  const spec = params[raw.param]
  if (!spec) throw new Error(`${prefix} 引用了未声明的参数: ${raw.param}`)

  const hasPrefix = raw.prefix !== undefined
  const hasFlag = raw.flag !== undefined
  if (hasPrefix && typeof raw.prefix !== "string") throw new Error(`${prefix} 的 prefix 必须是字符串`)
  if (hasFlag && typeof raw.flag !== "string") throw new Error(`${prefix} 的 flag 必须是字符串`)
  if (hasPrefix && hasFlag) throw new Error(`${prefix} 的同一个参数条目不能同时设置 prefix 和 flag`)
  if (hasFlag && !raw.flag) throw new Error(`${prefix} 的 flag 不能为空字符串`)

  if (spec.type === "boolean") {
    if (!hasFlag) throw new Error(`${prefix} 的布尔参数 ${raw.param} 必须使用 flag`)
    return { param: raw.param, flag: raw.flag as string }
  }
  if (hasFlag) throw new Error(`${prefix} 的 flag 只能用于 boolean 参数: ${raw.param}`)
  return {
    param: raw.param,
    ...(hasPrefix ? { prefix: raw.prefix as string } : {}),
  }
}

export function buildExecutableArgs(command: CommandSpec, params: Record<string, unknown>): string[] {
  const args: string[] = []
  for (const entry of command.args ?? []) {
    if (typeof entry === "string") {
      args.push(entry)
      continue
    }
    const value = params[entry.param]
    if (value === undefined || value === null) continue
    if (entry.flag !== undefined) {
      if (value === true) args.push(entry.flag)
      continue
    }
    const prefix = entry.prefix ?? ""
    if (Array.isArray(value)) {
      for (const item of value) args.push(prefix + String(item))
    } else {
      args.push(prefix + String(value))
    }
  }
  return args
}

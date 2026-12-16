import fs from "node:fs"
import path from "node:path"
import { parseArgSpec } from "./executable.js"
import {
  PARAM_TYPES,
  RESERVED_COMMAND_NAMES,
  RESERVED_INPUT_KEYS,
  RISKS,
  type CommandSpec,
  type ParamSpec,
  type ParamType,
  type ResolvedOptions,
  type Risk,
} from "./types.js"

const NAME_RE = /^[a-z][a-z0-9_]{0,47}$/
const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/
const CMDLET_RE = /^[A-Za-z][A-Za-z0-9]*-[A-Za-z][A-Za-z0-9]*$/

export interface LoadedCommands {
  commands: CommandSpec[]
  warnings: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPrimitive(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value)
}

function matchesType(type: ParamType, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string"
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "boolean":
      return typeof value === "boolean"
    case "string[]":
      return Array.isArray(value) && value.every((item) => typeof item === "string")
  }
}

function parseParamSpec(commandName: string, paramName: string, raw: unknown): ParamSpec {
  if (!PARAM_NAME_RE.test(paramName)) {
    throw new Error(`参数名非法: ${paramName}`)
  }
  if ((RESERVED_INPUT_KEYS as readonly string[]).includes(paramName)) {
    throw new Error(`参数名与保留字段冲突: ${paramName}`)
  }
  if (!isRecord(raw)) throw new Error(`参数 ${paramName} 的定义必须是对象`)

  const type = raw.type
  if (typeof type !== "string" || !(PARAM_TYPES as readonly string[]).includes(type)) {
    throw new Error(`参数 ${paramName} 的 type 必须是 ${PARAM_TYPES.join(" / ")}`)
  }
  const spec: ParamSpec = { type: type as ParamType }

  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") throw new Error(`参数 ${paramName} 的 description 必须是字符串`)
    spec.description = raw.description
  }
  if (raw.required !== undefined) {
    if (typeof raw.required !== "boolean") throw new Error(`参数 ${paramName} 的 required 必须是布尔值`)
    spec.required = raw.required
  }
  if (raw.minimum !== undefined || raw.maximum !== undefined) {
    if (spec.type !== "integer" && spec.type !== "number") {
      throw new Error(`参数 ${paramName} 只有 integer/number 才能设置 minimum/maximum`)
    }
    if (raw.minimum !== undefined) {
      if (typeof raw.minimum !== "number" || !Number.isFinite(raw.minimum)) {
        throw new Error(`参数 ${paramName} 的 minimum 必须是数字`)
      }
      spec.minimum = raw.minimum
    }
    if (raw.maximum !== undefined) {
      if (typeof raw.maximum !== "number" || !Number.isFinite(raw.maximum)) {
        throw new Error(`参数 ${paramName} 的 maximum 必须是数字`)
      }
      spec.maximum = raw.maximum
    }
    if (spec.minimum !== undefined && spec.maximum !== undefined && spec.minimum > spec.maximum) {
      throw new Error(`参数 ${paramName} 的 minimum 不能大于 maximum`)
    }
  }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum) || raw.enum.length === 0) {
      throw new Error(`参数 ${paramName} 的 enum 必须是非空数组`)
    }
    for (const item of raw.enum) {
      if (!matchesType(spec.type, item)) {
        throw new Error(`参数 ${paramName} 的 enum 包含与类型 ${spec.type} 不匹配的值`)
      }
    }
    spec.enum = raw.enum
  }
  if (raw.default !== undefined) {
    if (!matchesType(spec.type, raw.default)) {
      throw new Error(`参数 ${paramName} 的 default 与类型 ${spec.type} 不匹配`)
    }
    if (spec.enum && !spec.enum.some((item) => item === raw.default)) {
      throw new Error(`参数 ${paramName} 的 default 不在 enum 可选值中`)
    }
    spec.default = raw.default
  }
  if (spec.required && spec.default !== undefined) {
    throw new Error(`参数 ${paramName} 不能同时设置 required 和 default`)
  }
  void commandName
  return spec
}

function parseCommand(raw: unknown, baseDir: string, builtin: boolean, source: string): CommandSpec {
  if (!isRecord(raw)) throw new Error(`${source}: 命令定义必须是对象`)
  const name = raw.name
  if (typeof name !== "string" || !NAME_RE.test(name)) {
    throw new Error(`${source}: 命令名必须匹配 ${NAME_RE}，实际为 ${JSON.stringify(name)}`)
  }
  if ((RESERVED_COMMAND_NAMES as readonly string[]).includes(name)) {
    throw new Error(`${source}: 命令名 ${name} 为保留名`)
  }
  const description = raw.description
  if (typeof description !== "string" || description.trim().length === 0) {
    throw new Error(`${source}: 命令 ${name} 缺少 description`)
  }
  const kind = raw.kind
  if (kind !== "cmdlet" && kind !== "script" && kind !== "executable") {
    throw new Error(`${source}: 命令 ${name} 的 kind 必须是 cmdlet、script 或 executable`)
  }

  const command: CommandSpec = {
    name,
    description: description.trim(),
    kind,
    params: {},
    risk: "read",
    builtin,
    source,
  }

  if (kind === "cmdlet" || kind === "script") {
    if (raw.program !== undefined || raw.args !== undefined) {
      throw new Error(`${source}: 命令 ${name} 只有 executable 才能使用 program/args`)
    }
    if (kind === "cmdlet") {
      if (typeof raw.cmdlet !== "string" || !CMDLET_RE.test(raw.cmdlet)) {
        throw new Error(`${source}: 命令 ${name} 的 cmdlet 非法（示例: Get-Service）`)
      }
      command.cmdlet = raw.cmdlet
    } else {
      if (typeof raw.script !== "string" || raw.script.trim().length === 0) {
        throw new Error(`${source}: 命令 ${name} 必须提供 script`)
      }
      const scriptPath = path.resolve(baseDir, raw.script)
      if (!fs.existsSync(scriptPath) || !fs.statSync(scriptPath).isFile()) {
        throw new Error(`${source}: 命令 ${name} 的脚本不存在: ${scriptPath}`)
      }
      command.script = scriptPath
    }
  } else {
    if (raw.fixed !== undefined) {
      throw new Error(`${source}: 命令 ${name} 是 executable，不支持 fixed（固定参数请用 param default）`)
    }
    if (raw.cmdlet !== undefined || raw.script !== undefined) {
      throw new Error(`${source}: 命令 ${name} 是 executable，不能同时设置 cmdlet/script`)
    }
    if (typeof raw.program !== "string" || raw.program.trim().length === 0) {
      throw new Error(`${source}: executable 命令 ${name} 必须提供非空 program`)
    }
    if (/[\r\n\0]/.test(raw.program)) {
      throw new Error(`${source}: 命令 ${name} 的 program 不能包含换行或空字符`)
    }
    command.program = raw.program.trim()
  }

  if (raw.risk !== undefined) {
    if (typeof raw.risk !== "string" || !(RISKS as readonly string[]).includes(raw.risk)) {
      throw new Error(`${source}: 命令 ${name} 的 risk 必须是 ${RISKS.join(" / ")}`)
    }
    command.risk = raw.risk as Risk
  }

  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < 1_000 ||
      raw.timeoutMs > 600_000
    ) {
      throw new Error(`${source}: 命令 ${name} 的 timeoutMs 必须是 1000-600000 的整数`)
    }
    command.timeoutMs = raw.timeoutMs
  }

  if (raw.fixed !== undefined) {
    if (!isRecord(raw.fixed)) throw new Error(`${source}: 命令 ${name} 的 fixed 必须是对象`)
    const fixed: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(raw.fixed)) {
      if (!PARAM_NAME_RE.test(key)) throw new Error(`${source}: 命令 ${name} 的固定参数名非法: ${key}`)
      if (!isPrimitive(value) && !(Array.isArray(value) && value.every(isPrimitive))) {
        throw new Error(`${source}: 命令 ${name} 的固定参数 ${key} 必须是基本类型或基本类型数组`)
      }
      fixed[key] = value
    }
    command.fixed = fixed
  }

  if (raw.params !== undefined) {
    if (!isRecord(raw.params)) throw new Error(`${source}: 命令 ${name} 的 params 必须是对象`)
    for (const [paramName, paramRaw] of Object.entries(raw.params)) {
      if (command.fixed && paramName in command.fixed) {
        throw new Error(`${source}: 命令 ${name} 的参数 ${paramName} 与固定参数重名`)
      }
      try {
        command.params[paramName] = parseParamSpec(name, paramName, paramRaw)
      } catch (error) {
        throw new Error(`${source}: 命令 ${name}: ${(error as Error).message}`)
      }
    }
  }

  if (kind === "executable") {
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args)) throw new Error(`${source}: 命令 ${name} 的 args 必须是数组`)
      command.args = raw.args.map((entry) => parseArgSpec(entry, command.params, name, source))
    } else {
      command.args = []
    }
    if (raw.env !== undefined) {
      if (!isRecord(raw.env)) throw new Error(`${source}: 命令 ${name} 的 env 必须是字符串键值对象`)
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(raw.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`${source}: 命令 ${name} 的环境变量名非法: ${key}`)
        if (typeof value !== "string") throw new Error(`${source}: 命令 ${name} 的环境变量 ${key} 必须是字符串`)
        env[key] = value
      }
      command.env = env
    }
  }

  return command
}

function readManifestFile(filePath: string): unknown {
  const text = fs.readFileSync(filePath, "utf8")
  return JSON.parse(text.replace(/^\uFEFF/, ""))
}

function parseManifest(
  filePath: string,
  baseDir: string,
  builtin: boolean,
  warnings: string[],
  strict: boolean,
): CommandSpec[] {
  let data: unknown
  try {
    data = readManifestFile(filePath)
  } catch (error) {
    throw new Error(`${filePath}: 无法读取或解析清单: ${(error as Error).message}`)
  }
  if (!isRecord(data) || !Array.isArray(data.commands)) {
    throw new Error(`${filePath}: 清单必须是包含 commands 数组的对象`)
  }
  const commands: CommandSpec[] = []
  for (const [index, raw] of data.commands.entries()) {
    const source = `${filePath}#commands[${index}]`
    try {
      commands.push(parseCommand(raw, baseDir, builtin, source))
    } catch (error) {
      if (strict) throw error
      warnings.push((error as Error).message)
    }
  }
  return commands
}

export function loadCommands(options: ResolvedOptions): LoadedCommands {
  const warnings: string[] = []
  const pwshDir = path.join(options.pluginRoot, "pwsh")
  const builtinFile = path.join(pwshDir, "commands.json")
  const builtin = parseManifest(builtinFile, pwshDir, true, warnings, true)

  const seen = new Set<string>(builtin.map((command) => command.name))
  const commands = [...builtin]

  if (options.manifestPath && fs.existsSync(options.manifestPath)) {
    let userCommands: CommandSpec[] = []
    try {
      userCommands = parseManifest(options.manifestPath, path.dirname(options.manifestPath), false, warnings, false)
    } catch (error) {
      warnings.push((error as Error).message)
    }
    for (const command of userCommands) {
      if (seen.has(command.name)) {
        warnings.push(`${options.manifestPath}: 命令名 ${command.name} 与已有命令重名，已忽略`)
        continue
      }
      seen.add(command.name)
      commands.push(command)
    }
  }

  return { commands, warnings }
}

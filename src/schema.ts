import type { CommandSpec, ParamSpec, ResolvedOptions, ValidatedCommandInput } from "./types.js"
import { RESERVED_INPUT_KEYS } from "./types.js"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function matchesType(spec: ParamSpec, value: unknown): boolean {
  switch (spec.type) {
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

function paramJsonSchema(spec: ParamSpec): Record<string, unknown> {
  const schema: Record<string, unknown> = { type: spec.type === "string[]" ? "array" : spec.type }
  if (spec.type === "string[]") schema.items = { type: "string" }
  if (spec.description) schema.description = spec.description
  if (spec.enum) schema.enum = spec.enum
  if (spec.minimum !== undefined) schema.minimum = spec.minimum
  if (spec.maximum !== undefined) schema.maximum = spec.maximum
  if (spec.default !== undefined) schema.default = spec.default
  return schema
}

export function buildInputSchema(command: CommandSpec, options: ResolvedOptions): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []

  for (const [name, spec] of Object.entries(command.params)) {
    properties[name] = paramJsonSchema(spec)
    if (spec.required) required.push(name)
  }

  properties.workdir = {
    type: "string",
    description: "工作目录，默认项目根目录；越出项目目录需额外授权。",
  }
  properties.timeoutMs = {
    type: "integer",
    minimum: 1000,
    maximum: options.maxTimeoutMs,
    description: `超时毫秒数，默认 ${command.timeoutMs ?? options.defaultTimeoutMs}。`,
  }

  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }
}

function checkParam(name: string, spec: ParamSpec, value: unknown): unknown {
  if (!matchesType(spec, value)) {
    throw new Error(`参数 ${name} 的类型应为 ${spec.type}`)
  }
  if (spec.enum && !spec.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    throw new Error(`参数 ${name} 必须是以下值之一: ${spec.enum.join(", ")}`)
  }
  if (typeof value === "number") {
    if (spec.minimum !== undefined && value < spec.minimum) {
      throw new Error(`参数 ${name} 不能小于 ${spec.minimum}`)
    }
    if (spec.maximum !== undefined && value > spec.maximum) {
      throw new Error(`参数 ${name} 不能大于 ${spec.maximum}`)
    }
  }
  return value
}

export function validateCommandInput(
  command: CommandSpec,
  raw: unknown,
  options: ResolvedOptions,
): ValidatedCommandInput {
  if (!isRecord(raw)) throw new Error("工具输入必须是对象")

  const params: Record<string, unknown> = {}
  for (const [name, spec] of Object.entries(command.params)) {
    if (spec.default !== undefined) params[name] = spec.default
  }

  let workdir: string | undefined
  let timeoutMs: number | undefined

  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (key === "workdir") {
      if (typeof value !== "string" || value.trim().length === 0) throw new Error("workdir 必须是非空字符串")
      workdir = value
      continue
    }
    if (key === "timeoutMs") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1000 || value > options.maxTimeoutMs) {
        throw timeoutRangeError(value, options.maxTimeoutMs)
      }
      timeoutMs = value
      continue
    }
    if (!(key in command.params)) {
      throw new Error(`未知参数: ${key}`)
    }
    params[key] = checkParam(key, command.params[key], value)
  }

  for (const [name, spec] of Object.entries(command.params)) {
    if (spec.required && !(name in params)) {
      throw new Error(`缺少必填参数: ${name}`)
    }
  }

  return { params, workdir, timeoutMs }
}

export function validateRunInput(
  raw: unknown,
  options: ResolvedOptions,
): { script: string; workdir?: string; timeoutMs?: number } {
  if (!isRecord(raw)) throw new Error("工具输入必须是对象")
  for (const key of Object.keys(raw)) {
    if (!["script", "workdir", "timeoutMs"].includes(key)) throw new Error(`未知参数: ${key}`)
  }
  if (typeof raw.script !== "string" || raw.script.trim().length === 0) {
    throw new Error("script 必须是非空字符串")
  }
  let workdir: string | undefined
  if (raw.workdir !== undefined) {
    if (typeof raw.workdir !== "string" || raw.workdir.trim().length === 0) {
      throw new Error("workdir 必须是非空字符串")
    }
    workdir = raw.workdir
  }
  let timeoutMs: number | undefined
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < 1000 ||
      raw.timeoutMs > options.maxTimeoutMs
    ) {
      throw timeoutRangeError(raw.timeoutMs, options.maxTimeoutMs)
    }
    timeoutMs = raw.timeoutMs
  }
  return { script: raw.script, workdir, timeoutMs }
}

export const RUN_INPUT_SCHEMA = {
  type: "object",
  properties: {
    script: {
      type: "string",
      description: "PowerShell 脚本内容，可多行。",
    },
    workdir: {
      type: "string",
      description: "工作目录，默认项目根目录；越出项目目录需额外授权。",
    },
    timeoutMs: {
      type: "integer",
      minimum: 1000,
      description: "超时毫秒数，默认 120000。",
    },
  },
  required: ["script"],
  additionalProperties: false,
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function timeoutRangeError(value: unknown, maxTimeoutMs: number): Error {
  const detail =
    typeof value === "number" && Number.isFinite(value) ? `（收到 ${value}）` : "（必须是整数毫秒数）"
  const limitHint =
    typeof value === "number" && value > maxTimeoutMs
      ? `；单次调用最长 ${Math.round(maxTimeoutMs / 1000)} 秒，长任务请拆成多次调用，或在 opencode.json 的插件 options 中调大 maxTimeoutMs（当前 ${maxTimeoutMs}）`
      : `；单次调用最长 ${Math.round(maxTimeoutMs / 1000)} 秒，如需更长请在 opencode.json 的插件 options 中调大 maxTimeoutMs`
  return new Error(`timeoutMs 必须是 1000-${maxTimeoutMs} 之间的整数${detail}${limitHint}`)
}

export const EXEC_INPUT_SCHEMA = {
  type: "object",
  properties: {
    program: {
      type: "string",
      description: "程序名或路径，支持 .exe、.cmd/.bat（如 npm）、.ps1 及 PATH 中的命令。",
    },
    args: {
      type: "array",
      items: { type: "string" },
      description: "参数数组，每项作为独立 argv 传递，无需引号转义。",
    },
    env: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "本次临时环境变量，仅对该子进程有效。",
    },
    workdir: {
      type: "string",
      description: "工作目录，默认项目根目录；越出项目目录需额外授权。",
    },
    timeoutMs: {
      type: "integer",
      minimum: 1000,
      description: "超时毫秒数，默认 120000。",
    },
  },
  required: ["program"],
  additionalProperties: false,
}

export interface ValidatedExecInput {
  program: string
  args: string[]
  env: Record<string, string>
  workdir?: string
  timeoutMs?: number
}

export function validateExecInput(raw: unknown, options: ResolvedOptions): ValidatedExecInput {
  if (!isRecord(raw)) throw new Error("工具输入必须是对象")
  for (const key of Object.keys(raw)) {
    if (!["program", "args", "env", "workdir", "timeoutMs"].includes(key)) throw new Error(`未知参数: ${key}`)
  }
  if (typeof raw.program !== "string" || raw.program.trim().length === 0) throw new Error("program 必须是非空字符串")
  if (/[\r\n\0]/.test(raw.program)) throw new Error("program 不能包含换行或空字符")

  let args: string[] = []
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || !raw.args.every((item) => typeof item === "string")) {
      throw new Error("args 必须是字符串数组")
    }
    args = raw.args as string[]
  }

  const env: Record<string, string> = {}
  if (raw.env !== undefined) {
    if (!isRecord(raw.env)) throw new Error("env 必须是字符串键值对象")
    const entries = Object.entries(raw.env)
    if (entries.length > 200) throw new Error("env 变量过多")
    for (const [name, value] of entries) {
      if (!ENV_NAME_RE.test(name)) throw new Error(`环境变量名非法: ${name}`)
      if (typeof value !== "string") throw new Error(`环境变量 ${name} 的值必须是字符串`)
      env[name] = value
    }
  }

  let workdir: string | undefined
  if (raw.workdir !== undefined) {
    if (typeof raw.workdir !== "string" || raw.workdir.trim().length === 0) throw new Error("workdir 必须是非空字符串")
    workdir = raw.workdir
  }

  let timeoutMs: number | undefined
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < 1000 ||
      raw.timeoutMs > options.maxTimeoutMs
    ) {
      throw timeoutRangeError(raw.timeoutMs, options.maxTimeoutMs)
    }
    timeoutMs = raw.timeoutMs
  }

  return { program: raw.program.trim(), args, env, workdir, timeoutMs }
}

export { RESERVED_INPUT_KEYS }

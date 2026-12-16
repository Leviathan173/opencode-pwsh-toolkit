export type Risk = "read" | "write" | "danger"

export type ParamType = "string" | "integer" | "number" | "boolean" | "string[]"

export interface ParamSpec {
  type: ParamType
  description?: string
  required?: boolean
  default?: unknown
  enum?: unknown[]
  minimum?: number
  maximum?: number
}

export type CommandKind = "cmdlet" | "script" | "executable"

export interface ExecutableArgRef {
  param: string
  prefix?: string
  flag?: string
}

export type ArgSpec = string | ExecutableArgRef

export interface CommandSpec {
  name: string
  description: string
  kind: CommandKind
  cmdlet?: string
  script?: string
  program?: string
  args?: ArgSpec[]
  env?: Record<string, string>
  fixed?: Record<string, unknown>
  params: Record<string, ParamSpec>
  risk: Risk
  timeoutMs?: number
  builtin: boolean
  source?: string
}

export interface ResolvedOptions {
  pluginRoot: string
  pwshPath?: string
  defaultTimeoutMs: number
  runTimeoutMs: number
  maxTimeoutMs: number
  maxOutputBytes: number
  maxOutputLines: number
  maxCaptureBytes: number
  managedOutputDir: string
  log: boolean
  logDir?: string
  logMaxBytes: number
  logMaxFiles: number
  allowRead: boolean
  manifestPath?: string
}

export interface ValidatedCommandInput {
  params: Record<string, unknown>
  workdir?: string
  timeoutMs?: number
}

export interface EngineInfo {
  path: string
  version: string
}

export interface RunResult {
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  data?: unknown
  /** 管道未指定 select 时，实际使用的 PowerShell 默认显示字段 */
  defaultSelect?: string[]
  error?: string
  timedOut: boolean
  aborted: boolean
  truncated: boolean
  durationMs: number
  engine: EngineInfo
  workdir: string
}

export const RISKS: readonly Risk[] = ["read", "write", "danger"]
export const PARAM_TYPES: readonly ParamType[] = ["string", "integer", "number", "boolean", "string[]"]
export const RESERVED_INPUT_KEYS = ["workdir", "timeoutMs"] as const
export const RESERVED_COMMAND_NAMES = ["run"] as const

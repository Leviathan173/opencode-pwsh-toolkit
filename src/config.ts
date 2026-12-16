import os from "node:os"
import path from "node:path"
import type { ResolvedOptions } from "./types.js"

export const DEFAULTS = {
  defaultTimeoutMs: 30_000,
  runTimeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  maxOutputBytes: 51_200,
  maxOutputLines: 2_000,
  maxCaptureBytes: 20 * 1024 * 1024,
  allowRead: true,
  log: false,
  manifest: ".opencode/pwsh-commands.json",
}

export function defaultManagedOutputDir(): string {
  return path.join(os.homedir(), ".local", "share", "opencode", "tool-output", "pwsh")
}

export function defaultLogDir(): string {
  return path.join(os.homedir(), ".local", "share", "opencode", "pwsh-toolkit", "logs")
}

export function resolveOptions(raw: Record<string, unknown>, pluginRoot: string, locationDirectory: string): ResolvedOptions {
  const numberOption = (key: string, fallback: number, min: number, max: number) => {
    const value = raw[key]
    if (value === undefined) return fallback
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`[pwsh-toolkit] 插件选项 ${key} 必须是 ${min} 到 ${max} 之间的数字`)
    }
    return Math.floor(value)
  }

  const pwshPath =
    typeof raw.pwshPath === "string" && raw.pwshPath.trim().length > 0 ? raw.pwshPath.trim() : undefined

  const maxTimeoutMs = numberOption("maxTimeoutMs", DEFAULTS.maxTimeoutMs, 1_000, 3_600_000)
  const defaultTimeoutMs = numberOption("defaultTimeoutMs", DEFAULTS.defaultTimeoutMs, 1_000, maxTimeoutMs)
  const runTimeoutMs = numberOption("runTimeoutMs", DEFAULTS.runTimeoutMs, 1_000, maxTimeoutMs)

  let manifestPath: string | undefined
  if (raw.manifest === false || raw.manifest === null) {
    manifestPath = undefined
  } else if (raw.manifest === undefined) {
    manifestPath = path.resolve(locationDirectory, DEFAULTS.manifest)
  } else if (typeof raw.manifest === "string" && raw.manifest.trim().length > 0) {
    manifestPath = path.resolve(locationDirectory, raw.manifest.trim())
  } else {
    throw new Error("[pwsh-toolkit] 插件选项 manifest 必须是路径字符串或 false")
  }

  const allowRead = raw.allowRead === undefined ? DEFAULTS.allowRead : raw.allowRead === true

  let managedOutputDir: string
  if (raw.managedOutputDir === undefined) {
    managedOutputDir = defaultManagedOutputDir()
  } else if (typeof raw.managedOutputDir === "string" && raw.managedOutputDir.trim().length > 0) {
    managedOutputDir = path.resolve(locationDirectory, raw.managedOutputDir.trim())
  } else {
    throw new Error("[pwsh-toolkit] 插件选项 managedOutputDir 必须是非空字符串")
  }

  const log = raw.log === true
  let logDir: string | undefined
  let logMaxBytes = 5_000_000
  let logMaxFiles = 2
  if (log) {
    if (raw.logDir === undefined) {
      logDir = defaultLogDir()
    } else if (typeof raw.logDir === "string" && raw.logDir.trim().length > 0) {
      logDir = path.resolve(locationDirectory, raw.logDir.trim())
    } else {
      throw new Error("[pwsh-toolkit] 插件选项 logDir 必须是非空字符串")
    }
    logMaxBytes = numberOption("logMaxBytes", 5_000_000, 10_000, 100_000_000)
    logMaxFiles = numberOption("logMaxFiles", 2, 0, 20)
  }

  return {
    pluginRoot,
    pwshPath,
    defaultTimeoutMs,
    runTimeoutMs,
    maxTimeoutMs,
    maxOutputBytes: numberOption("maxOutputBytes", DEFAULTS.maxOutputBytes, 1_024, 5_000_000),
    maxOutputLines: numberOption("maxOutputLines", DEFAULTS.maxOutputLines, 10, 100_000),
    maxCaptureBytes: numberOption("maxCaptureBytes", DEFAULTS.maxCaptureBytes, 1_024, 200_000_000),
    managedOutputDir,
    log,
    logDir,
    logMaxBytes,
    logMaxFiles,
    allowRead,
    manifestPath,
  }
}

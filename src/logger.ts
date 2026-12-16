import fs from "node:fs"
import path from "node:path"

export const DEFAULT_LOG_MAX_BYTES = 5_000_000
export const DEFAULT_LOG_MAX_FILES = 2

export interface ToolLoggerOptions {
  dir?: string
  maxBytes?: number
  maxFiles?: number
}

export interface ToolLogEntry {
  ts: string
  status: "ok" | "error"
  tool: string
  sessionID?: string
  agent?: string
  messageID?: string
  callID?: string
  input?: unknown
  command?: unknown
  output?: string
  metadata?: Record<string, unknown>
  error?: string
  durationMs?: number
}

export class ToolLogger {
  private readonly dir?: string
  private readonly maxBytes: number
  private readonly maxFiles: number
  private warned = false

  constructor(options: ToolLoggerOptions) {
    this.dir = options.dir
    this.maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES
    this.maxFiles = options.maxFiles ?? DEFAULT_LOG_MAX_FILES
  }

  get enabled(): boolean {
    return typeof this.dir === "string" && this.dir.length > 0
  }

  /** 成功调用日志（滚动文件，有上限） */
  regularFilePath(): string | undefined {
    if (!this.dir) return undefined
    return path.join(this.dir, "pwsh-toolkit.log")
  }

  /** 报错调用日志（只追加，不自动轮转，直到手动清理） */
  errorFilePath(): string | undefined {
    if (!this.dir) return undefined
    return path.join(this.dir, "pwsh-toolkit-errors.jsonl")
  }

  write(entry: ToolLogEntry): void {
    if (!this.enabled) return
    try {
      const line = `${JSON.stringify(entry)}\n`
      fs.mkdirSync(this.dir!, { recursive: true })
      if (entry.status === "error") {
        fs.appendFileSync(this.errorFilePath()!, line, "utf8")
        return
      }
      const file = this.regularFilePath()!
      this.ensureCapacity(file, Buffer.byteLength(line, "utf8"))
      fs.appendFileSync(file, line, "utf8")
    } catch (error) {
      if (!this.warned) {
        this.warned = true
        console.warn(`[pwsh-toolkit] 写入日志失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private ensureCapacity(file: string, incomingBytes: number): void {
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {
      return
    }
    if (size === 0 || size + incomingBytes <= this.maxBytes) return

    if (this.maxFiles <= 0) {
      fs.unlinkSync(file)
      return
    }
    const stem = file.replace(/\.log$/, "")
    const oldest = `${stem}.${this.maxFiles}.log`
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest)
    for (let i = this.maxFiles - 1; i >= 1; i--) {
      const src = `${stem}.${i}.log`
      const dst = `${stem}.${i + 1}.log`
      if (fs.existsSync(src)) {
        if (fs.existsSync(dst)) fs.unlinkSync(dst)
        fs.renameSync(src, dst)
      }
    }
    if (fs.existsSync(file)) fs.renameSync(file, `${stem}.1.log`)
  }
}

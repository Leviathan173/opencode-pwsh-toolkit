import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { EngineInfo, ResolvedOptions, RunResult } from "./types.js"
import { normalizeNewlines } from "./text.js"

interface ProbeResult {
  ok: boolean
  version?: string
  detail?: string
}

const engineCache = new Map<string, EngineInfo>()

export class PowerShellEngine {
  private readonly preferred?: string
  private cached?: EngineInfo

  constructor(preferred?: string) {
    this.preferred = preferred
  }

  resolve(): EngineInfo {
    if (this.cached) return this.cached
    const cacheKey = this.preferred ?? "__auto__"
    const cached = engineCache.get(cacheKey)
    if (cached) {
      this.cached = cached
      return cached
    }
    const candidates = this.preferred
      ? [this.preferred]
      : process.platform === "win32"
        ? ["pwsh", "powershell"]
        : ["pwsh"]
    const failures: string[] = []
    for (const candidate of candidates) {
      for (const executable of this.expandCandidates(candidate)) {
        const probe = this.probe(executable)
        if (probe.ok && probe.version) {
          this.cached = { path: executable, version: probe.version }
          engineCache.set(cacheKey, this.cached)
          return this.cached
        }
        failures.push(`${executable}: ${probe.detail ?? "不可用"}`)
      }
    }
    throw new Error(`无法启动 PowerShell（${failures.join("; ")}）`)
  }

  /**
   * Bun 在 Windows 上 spawn("pwsh") 可能找不到 WindowsApps 里的应用执行别名（Store 版 PowerShell 7）。
   * 这里在直接探测失败时，用 where.exe 和常见安装路径补全候选可执行文件路径。
   */
  private expandCandidates(candidate: string): string[] {
    const normalize = (value: string) => (process.platform === "win32" ? value.replace(/\\/g, "/") : value)
    const list = [candidate]
    if (process.platform === "win32" && !candidate.includes("/") && !candidate.includes("\\")) {
      const localAppData = process.env.LOCALAPPDATA
      if (localAppData) {
        list.push(path.join(localAppData, "Microsoft", "WindowsApps", `${candidate}.exe`))
      }
      const programFiles = process.env.ProgramFiles
      if (programFiles && candidate.toLowerCase() === "pwsh") {
        list.push(path.join(programFiles, "PowerShell", "7", "pwsh.exe"))
      }

      try {
        const where = spawnSync("where.exe", [candidate], { encoding: "utf8", windowsHide: true, timeout: 5000 })
        if (where.status === 0 && where.stdout) {
          for (const line of where.stdout.split(/\r?\n/)) {
            const value = line.trim()
            if (value) list.push(value)
          }
        }
      } catch {
        // where.exe 不可用时忽略
      }
    }

    // Bun 在 Windows 上 spawn 带反斜杠的 WindowsApps 应用执行别名会误报 ENOENT，统一转成正斜杠
    return [...new Set(list.map(normalize))]
  }

  private probe(candidate: string): ProbeResult {
    const result = spawnSync(
      candidate,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"],
      {
        encoding: "utf8",
        timeout: 10_000,
        windowsHide: true,
      },
    )
    if (result.error) {
      return { ok: false, detail: (result.error as NodeJS.ErrnoException).message }
    }
    if (result.status !== 0) {
      return { ok: false, detail: (result.stderr || `退出码 ${result.status}`).trim().slice(0, 200) }
    }
    const version = (result.stdout || "").trim().split(/\r?\n/)[0]
    if (!version) return { ok: false, detail: "无法获取版本号" }
    return { ok: true, version }
  }
}

export interface RunPowerShellOptions {
  engine: PowerShellEngine
  runnerPath: string
  payload: unknown
  workdir: string
  timeoutMs: number
  signal?: AbortSignal
  maxCaptureBytes?: number
}

interface ResultFile {
  ok?: boolean
  data?: unknown
  defaultSelect?: string[]
  error?: { message?: string } | string
  exitCode?: number
}

function errorMessage(error: ResultFile["error"]): string | undefined {
  if (!error) return undefined
  if (typeof error === "string") return error
  return error.message
}

function appendChunk(chunks: Buffer[], state: { length: number; truncated: boolean }, chunk: Buffer, cap: number) {
  if (state.length >= cap) {
    state.truncated = true
    return
  }
  const remaining = cap - state.length
  if (chunk.byteLength > remaining) {
    chunks.push(chunk.subarray(0, remaining))
    state.length = cap
    state.truncated = true
    return
  }
  chunks.push(chunk)
  state.length += chunk.byteLength
}

function killTree(child: ChildProcess) {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 5000,
        stdio: "ignore",
      })
    } catch {
      // 忽略 taskkill 失败，后面还有 child.kill 兜底
    }
  }
  try {
    child.kill("SIGKILL")
  } catch {
    // 进程可能已经退出
  }
}

export function runPowerShell(options: RunPowerShellOptions): Promise<RunResult> {
  const engine = options.engine.resolve()
  const startedAt = Date.now()
  const resultPath = path.join(os.tmpdir(), `opencode-pwsh-${randomUUID()}.json`)
  const cap = options.maxCaptureBytes ?? Math.max(4_000_000, 1024 * 1024)

  const makeResult = (partial: Partial<RunResult>): RunResult => ({
    ok: false,
    exitCode: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    aborted: false,
    truncated: false,
    durationMs: Date.now() - startedAt,
    engine,
    workdir: options.workdir,
    ...partial,
  })

  if (options.signal?.aborted) {
    return Promise.resolve(makeResult({ aborted: true, error: "执行已取消" }))
  }

  const args = ["-NoLogo", "-NoProfile", "-NonInteractive"]
  if (process.platform === "win32") args.push("-ExecutionPolicy", "Bypass")
  args.push("-File", options.runnerPath, "-ResultPath", resultPath)

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
  }

  let child: ChildProcess
  try {
    child = spawn(engine.path, args, {
      cwd: options.workdir,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
  } catch (error) {
    return Promise.resolve(makeResult({ error: `无法启动 PowerShell: ${(error as Error).message}` }))
  }

  return new Promise<RunResult>((resolve) => {
    const outChunks: Buffer[] = []
    const errChunks: Buffer[] = []
    const outState = { length: 0, truncated: false }
    const errState = { length: 0, truncated: false }
    let timedOut = false
    let aborted = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      try {
        if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath)
      } catch {
        // 临时文件清理失败不影响结果
      }
    }

    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return
      settled = true

      let parsed: ResultFile | undefined
      if (fs.existsSync(resultPath)) {
        try {
          parsed = JSON.parse(fs.readFileSync(resultPath, "utf8").replace(/^\uFEFF/, "")) as ResultFile
        } catch {
          parsed = undefined
        }
      }
      cleanup()

      const stdout = normalizeNewlines(Buffer.concat(outChunks).toString("utf8"))
      const stderr = normalizeNewlines(Buffer.concat(errChunks).toString("utf8"))

      let ok = parsed ? parsed.ok === true : exitCode === 0
      let error = errorMessage(parsed?.error)
      if (spawnError) {
        ok = false
        error = `无法启动 PowerShell: ${spawnError.message}`
      } else if (timedOut) {
        ok = false
        error = `执行超时（${options.timeoutMs} ms），已终止进程树`
      } else if (aborted) {
        ok = false
        error = "执行已取消"
      } else if (!ok && !error) {
        error = stderr.trim() || `PowerShell 退出码 ${exitCode ?? "unknown"}`
      }

      resolve(
        makeResult({
          ok,
          exitCode,
          stdout,
          stderr,
          data: parsed ? parsed.data : undefined,
          defaultSelect: parsed?.defaultSelect,
          error,
          timedOut,
          aborted,
          truncated: outState.truncated || errState.truncated,
        }),
      )
    }

    const onAbort = () => {
      aborted = true
      killTree(child)
    }

    options.signal?.addEventListener("abort", onAbort, { once: true })

    timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, options.timeoutMs)

    child.stdout?.on("data", (chunk: Buffer) => appendChunk(outChunks, outState, chunk, cap))
    child.stderr?.on("data", (chunk: Buffer) => appendChunk(errChunks, errState, chunk, cap))
    child.stdout?.on("error", () => {})
    child.stderr?.on("error", () => {})
    child.stdin?.on("error", () => {})

    child.on("error", (error) => finish(null, error))
    child.on("close", (code) => finish(code, undefined))

    try {
      child.stdin?.end(JSON.stringify(options.payload), "utf8")
    } catch {
      // 进程过早退出时由 close/error 事件收尾
    }
  })
}

export function createEngine(options: ResolvedOptions): PowerShellEngine {
  return new PowerShellEngine(options.pwshPath)
}

export function defaultRunnerPath(pluginRoot: string): string {
  return path.join(pluginRoot, "pwsh", "runner.ps1")
}

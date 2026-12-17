import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { PermissionDomain } from "@opencode/plugin/promise/permission"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { buildExecutableArgs } from "./executable.js"
import { validatePipelineInput } from "./pipeline.js"
import { validateCommandInput, validateExecInput, validateRunInput } from "./schema.js"
import { defaultRunnerPath, runPowerShell, type PowerShellEngine } from "./runner.js"
import { needsTruncation, stripAnsi, truncateOutput } from "./text.js"
import type { CommandSpec, ResolvedOptions } from "./types.js"

export interface HostContext {
  location: {
    directory: string
    project?: { canonical?: string; directory?: string }
  }
  permission: PermissionDomain
  options: ResolvedOptions
  engine: PowerShellEngine
}

export interface ToolResult {
  content: string
  metadata: Record<string, unknown>
}

class WorkdirError extends Error {}

function realpathSafe(directory: string): string {
  try {
    return fs.realpathSync.native(directory)
  } catch {
    return path.resolve(directory)
  }
}

function isInside(root: string, target: string): boolean {
  const norm = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value)
  const rel = path.relative(norm(root), norm(target))
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function permissionInvocation(context: ToolContext) {
  return {
    sessionID: context.sessionID,
    agent: context.agent,
    source: { type: "tool" as const, messageID: context.messageID, id: context.id },
  }
}

async function resolveWorkdir(host: HostContext, requested: string | undefined, context: ToolContext): Promise<string> {
  const base = host.location.directory
  const raw = requested === undefined ? base : path.resolve(base, requested)
  if (!fs.existsSync(raw)) throw new WorkdirError(`工作目录不存在: ${raw}`)
  let stat: fs.Stats
  try {
    stat = fs.statSync(raw)
  } catch (error) {
    throw new WorkdirError(`无法访问工作目录: ${(error as Error).message}`)
  }
  if (!stat.isDirectory()) throw new WorkdirError(`工作目录不是目录: ${raw}`)

  const target = realpathSafe(raw)
  const roots = [
    host.location.directory,
    host.location.project?.directory,
    host.location.project?.canonical,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map(realpathSafe)

  if (roots.some((root) => isInside(root, target))) return target

  const boundary = `${target.replace(/\\/g, "/")}/*`
  await host.permission.assert({
    ...permissionInvocation(context),
    action: "external_directory",
    resources: [boundary],
    save: [boundary],
    metadata: { tool: "pwsh", workdir: target },
  })
  return target
}

function formatStructuredContent(result: Awaited<ReturnType<typeof runPowerShell>>): string {
  if (result.ok) {
    let content = JSON.stringify(result.data === undefined ? null : result.data)
    const stderr = stripAnsi(result.stderr).trim()
    if (stderr) content += `\n[stderr]\n${stderr}`
    return content
  }
  const error = stripAnsi(result.error ?? "未知错误")
  let content = `执行失败: ${error}`
  const stderr = stripAnsi(result.stderr).trim()
  if (stderr && !content.includes(stderr)) content += `\n[stderr]\n${stderr}`
  const stdout = stripAnsi(result.stdout).trim()
  if (stdout && !content.includes(stdout)) content += `\n[stdout]\n${stdout}`
  return content
}

function formatRawContent(result: Awaited<ReturnType<typeof runPowerShell>>): string {
  const parts: string[] = []
  const stdout = stripAnsi(result.stdout)
  const stderr = stripAnsi(result.stderr).trim()
  if (stdout) parts.push(stdout.replace(/\n$/, ""))
  if (stderr) parts.push(`[stderr]\n${stderr}`)
  let content = parts.join("\n")
  if (!result.ok) {
    const error = stripAnsi(result.error ?? "")
    let footer: string
    if (result.timedOut || result.aborted) {
      footer = `[${error || "执行已终止"}]`
    } else {
      const generic = /^PowerShell 退出码 \d+$/.test(error)
      const detail = error && !generic && !stderr.includes(error) ? ` ${error}` : ""
      footer = `[退出码 ${result.exitCode ?? "?"}]${detail}`
    }
    content = content ? `${content}\n${footer}` : footer
  } else if (!content) {
    content = "(无输出)"
  }
  return content
}

function errorResult(commandName: string, error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return {
    content: `参数错误: ${message}`,
    metadata: { ok: false, command: commandName, error: message },
  }
}

function saveManagedOutput(host: HostContext, commandName: string, content: string): string {
  const dir = host.options.managedOutputDir
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "")
  const safeName = commandName.replace(/[^A-Za-z0-9_-]/g, "_")
  const file = path.join(dir, `pwsh_${stamp}_${safeName}_${randomUUID().slice(0, 8)}.log`)
  fs.writeFileSync(file, content, "utf8")
  return file
}

function finalizeOutput(
  host: HostContext,
  commandName: string,
  fullContent: string,
  captureTruncated: boolean,
): { content: string; truncated: boolean; managedOutputPath?: string } {
  let content = fullContent
  let managedOutputPath: string | undefined
  if (needsTruncation(fullContent, host.options.maxOutputBytes, host.options.maxOutputLines)) {
    managedOutputPath = saveManagedOutput(host, commandName, fullContent)
    content = truncateOutput(
      fullContent,
      host.options.maxOutputBytes,
      host.options.maxOutputLines,
      managedOutputPath,
    ).text
  }
  return {
    content,
    truncated: managedOutputPath !== undefined || captureTruncated,
    managedOutputPath,
  }
}

export async function executeCommand(
  host: HostContext,
  command: CommandSpec,
  rawInput: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  let input
  try {
    input = validateCommandInput(command, rawInput, host.options)
  } catch (error) {
    return errorResult(command.name, error)
  }

  let workdir: string
  try {
    workdir = await resolveWorkdir(host, input.workdir, context)
  } catch (error) {
    if (error instanceof WorkdirError) return errorResult(command.name, error)
    throw error
  }

  const autoAllow = command.builtin && command.risk === "read" && host.options.allowRead
  if (!autoAllow) {
    await host.permission.assert({
      ...permissionInvocation(context),
      action: "pwsh",
      resources: [command.name],
      save: [command.name],
      metadata: {
        command: command.name,
        risk: command.risk,
        kind: command.kind,
        target:
          command.kind === "cmdlet"
            ? command.cmdlet
            : command.kind === "script"
              ? command.script
              : command.program,
        params: input.params,
      },
    })
  }

  try {
    await context.progress({ command: command.name, risk: command.risk })
  } catch {
    // progress 仅用于界面展示，失败不影响执行
  }

  const timeoutMs = Math.min(
    input.timeoutMs ?? command.timeoutMs ?? host.options.defaultTimeoutMs,
    host.options.maxTimeoutMs,
  )
  const invoke =
    command.kind === "cmdlet"
      ? { kind: "cmdlet", command: command.cmdlet }
      : command.kind === "script"
        ? { kind: "script", path: command.script }
        : {
            kind: "executable",
            program: command.program,
            args: buildExecutableArgs(command, input.params),
            env: command.env ?? {},
          }

  const result = await runPowerShell({
    engine: host.engine,
    runnerPath: defaultRunnerPath(host.options.pluginRoot),
    payload: {
      mode: "command",
      command: command.name,
      invoke,
      fixedParams: command.fixed ?? {},
      params: input.params,
      allowedParams: command.params,
    },
    workdir,
    timeoutMs,
    signal: context.signal,
    maxCaptureBytes: host.options.maxCaptureBytes,
  })

  const fullContent =
    command.kind === "executable" ? formatRawContent(result) : formatStructuredContent(result)
  const finalized = finalizeOutput(host, command.name, fullContent, result.truncated)

  return {
    content: finalized.content,
    metadata: {
      ok: result.ok,
      command: command.name,
      risk: command.risk,
      kind: command.kind,
      target:
        command.kind === "cmdlet"
          ? command.cmdlet
          : command.kind === "script"
            ? command.script
            : command.program,
      ...(command.kind === "executable" ? { program: command.program } : {}),
      resolvedParams: input.params,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      truncated: finalized.truncated,
      ...(finalized.managedOutputPath ? { managedOutputPath: finalized.managedOutputPath } : {}),
      timedOut: result.timedOut,
      aborted: result.aborted,
      engine: `${result.engine.path} ${result.engine.version}`,
      workdir,
    },
  }
}

export async function executeRun(
  host: HostContext,
  rawInput: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  let input
  try {
    input = validateRunInput(rawInput, host.options)
  } catch (error) {
    return errorResult("run", error)
  }

  let workdir: string
  try {
    workdir = await resolveWorkdir(host, input.workdir, context)
  } catch (error) {
    if (error instanceof WorkdirError) return errorResult("run", error)
    throw error
  }

  const timeoutMs = Math.min(input.timeoutMs ?? host.options.runTimeoutMs, host.options.maxTimeoutMs)

  await host.permission.assert({
    ...permissionInvocation(context),
    action: "pwsh",
    resources: ["run"],
    save: ["run"],
    metadata: {
      command: "run",
      risk: "danger",
      preview: input.script.length > 800 ? `${input.script.slice(0, 800)}...` : input.script,
      workdir,
      timeoutMs,
    },
  })

  try {
    await context.progress({ command: "run", risk: "danger" })
  } catch {
    // progress 仅用于界面展示，失败不影响执行
  }

  const result = await runPowerShell({
    engine: host.engine,
    runnerPath: defaultRunnerPath(host.options.pluginRoot),
    payload: { mode: "script", script: input.script },
    workdir,
    timeoutMs,
    signal: context.signal,
    maxCaptureBytes: host.options.maxCaptureBytes,
  })

  let fullContent = formatRawContent(result)
  if (result.truncated) {
    fullContent += `\n[注：原始输出超过采集上限 ${host.options.maxCaptureBytes} 字节，超出部分未捕获]`
  }
  const finalized = finalizeOutput(host, "run", fullContent, result.truncated)

  return {
    content: finalized.content,
    metadata: {
      ok: result.ok,
      command: "run",
      risk: "danger",
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      truncated: finalized.truncated,
      ...(finalized.managedOutputPath ? { managedOutputPath: finalized.managedOutputPath } : {}),
      timedOut: result.timedOut,
      aborted: result.aborted,
      engine: `${result.engine.path} ${result.engine.version}`,
      workdir,
    },
  }
}

export async function executePipeline(
  host: HostContext,
  rawInput: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  let input
  try {
    input = validatePipelineInput(rawInput, host.options)
  } catch (error) {
    return errorResult("pipeline", error)
  }

  let workdir: string
  try {
    workdir = await resolveWorkdir(host, input.workdir, context)
  } catch (error) {
    if (error instanceof WorkdirError) return errorResult("pipeline", error)
    throw error
  }

  await host.permission.assert({
    ...permissionInvocation(context),
    action: "pwsh",
    resources: ["pipeline"],
    save: ["pipeline"],
    metadata: {
      command: "pipeline",
      risk: "danger",
      cmdlet: input.cmdlet,
      params: input.params,
      where: input.where,
      sort: input.sort,
      select: input.select,
      limit: input.limit,
    },
  })

  try {
    await context.progress({ command: "pipeline", risk: "danger" })
  } catch {
    // progress 仅用于界面展示，失败不影响执行
  }

  const timeoutMs = Math.min(input.timeoutMs ?? host.options.defaultTimeoutMs, host.options.maxTimeoutMs)
  const result = await runPowerShell({
    engine: host.engine,
    runnerPath: defaultRunnerPath(host.options.pluginRoot),
    payload: {
      mode: "pipeline",
      cmdlet: input.cmdlet,
      params: input.params,
      where: input.where,
      sort: input.sort,
      select: input.select,
      limit: input.limit,
    },
    workdir,
    timeoutMs,
    signal: context.signal,
    maxCaptureBytes: host.options.maxCaptureBytes,
  })

  const finalized = finalizeOutput(host, "pipeline", formatStructuredContent(result), result.truncated)

  return {
    content: finalized.content,
    metadata: {
      ok: result.ok,
      command: "pipeline",
      risk: "danger",
      cmdlet: input.cmdlet,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      truncated: finalized.truncated,
      ...(result.defaultSelect?.length ? { defaultSelect: result.defaultSelect } : {}),
      ...(finalized.managedOutputPath ? { managedOutputPath: finalized.managedOutputPath } : {}),
      timedOut: result.timedOut,
      aborted: result.aborted,
      engine: `${result.engine.path} ${result.engine.version}`,
      workdir,
    },
  }
}

export async function executeExec(
  host: HostContext,
  rawInput: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  let input
  try {
    input = validateExecInput(rawInput, host.options)
  } catch (error) {
    return errorResult("exec", error)
  }

  let workdir: string
  try {
    workdir = await resolveWorkdir(host, input.workdir, context)
  } catch (error) {
    if (error instanceof WorkdirError) return errorResult("exec", error)
    throw error
  }

  const timeoutMs = Math.min(input.timeoutMs ?? host.options.runTimeoutMs, host.options.maxTimeoutMs)

  await host.permission.assert({
    ...permissionInvocation(context),
    action: "pwsh",
    resources: ["exec"],
    save: ["exec"],
    metadata: {
      command: "exec",
      risk: "danger",
      program: input.program,
      args: input.args,
      env: input.env,
      workdir,
      timeoutMs,
    },
  })

  try {
    await context.progress({ command: "exec", risk: "danger" })
  } catch {
    // progress 仅用于界面展示，失败不影响执行
  }

  const result = await runPowerShell({
    engine: host.engine,
    runnerPath: defaultRunnerPath(host.options.pluginRoot),
    payload: {
      mode: "command",
      command: "exec",
      invoke: { kind: "executable", program: input.program, args: input.args, env: input.env },
      fixedParams: {},
      params: {},
      allowedParams: {},
    },
    workdir,
    timeoutMs,
    signal: context.signal,
    maxCaptureBytes: host.options.maxCaptureBytes,
  })

  let fullContent = formatRawContent(result)
  if (result.truncated) {
    fullContent += `\n[注：原始输出超过采集上限 ${host.options.maxCaptureBytes} 字节，超出部分未捕获]`
  }
  const finalized = finalizeOutput(host, "exec", fullContent, result.truncated)

  return {
    content: finalized.content,
    metadata: {
      ok: result.ok,
      command: "exec",
      risk: "danger",
      program: input.program,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      truncated: finalized.truncated,
      ...(finalized.managedOutputPath ? { managedOutputPath: finalized.managedOutputPath } : {}),
      timedOut: result.timedOut,
      aborted: result.aborted,
      engine: `${result.engine.path} ${result.engine.version}`,
      workdir,
    },
  }
}

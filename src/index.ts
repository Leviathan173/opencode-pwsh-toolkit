import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { Tool } from "@opencode/schema/tool"
import { resolveOptions } from "./config.js"
import {
  executeCommand,
  executeExec,
  executePipeline,
  executeRun,
  type HostContext,
  type ToolResult,
} from "./executor.js"
import { ToolLogger } from "./logger.js"
import { loadCommands } from "./manifest.js"
import { PIPELINE_INPUT_SCHEMA } from "./pipeline.js"
import { createEngine } from "./runner.js"
import { buildInputSchema, EXEC_INPUT_SCHEMA, RUN_INPUT_SCHEMA } from "./schema.js"
import type { CommandSpec } from "./types.js"

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const NAMESPACE_DESCRIPTION =
  "用结构化 PowerShell 与外部 CLI 操作 Windows 本机（服务、进程、端口、事件日志、磁盘、网络等）。常用查询用预设命令；任意 cmdlet 管道用 pwsh_pipeline；外部程序用 pwsh_exec；完整脚本用 pwsh_run。"

const RUN_DESCRIPTION = [
  "执行任意 PowerShell 脚本，返回 stdout、stderr 与退出码。",
  "PowerShell 7 单次独立进程，UTF-8、不加载 profile；支持多行脚本、函数递归、变量、$env: 与 .NET 调用。",
  "需要用户确认（pwsh/run）；默认 120 秒超时，超时清理进程树；输出截断时完整内容保存到托管文件。",
].join("\n")

const PIPELINE_DESCRIPTION = [
  "用任意 cmdlet 构造管道并返回 JSON 数组：cmdlet + params（splatting，无需引号转义）→ where 过滤 → sort 排序 → select 选字段 → limit 条数。",
  "示例：cmdlet=Get-ChildItem, params={Path:'.',Recurse:true,File:true}, where=[{property:'Length',operator:'gt',value:1024}], sort=[{property:'LastWriteTime',descending:true}], select=['FullName','Length'], limit=5。",
  "不写 select 时按 PowerShell 默认显示字段精简（如文件为 LastWriteTime,Length,Name）；需要更多字段请显式传 select。需要用户确认（pwsh/pipeline）；复杂脚本用 pwsh_run。",
].join("\n")

const EXEC_DESCRIPTION = [
  "执行外部程序或 CLI（node、npm、npx、git、自定义 exe/cmd/ps1 等）。args 按独立 argv 传递，无需手写 shell 引号转义：引号、空格、$、分号、中文、emoji 原样传入。",
  "program 由 PowerShell 解析，支持 PATH 中的 .exe、.cmd/.bat 与 .ps1；可选 env 仅对本次子进程有效。需要用户确认（pwsh/exec）；PowerShell 脚本用 pwsh_run，cmdlet 管道用 pwsh_pipeline。",
].join("\n")

const MANIFEST_WATCH_INTERVAL_MS = 700

function statsKey(stats: fs.Stats): string {
  return `${stats.mtimeMs}:${stats.size}:${stats.ctimeMs}:${stats.nlink}`
}

function initialStatsKey(file: string): string {
  try {
    return statsKey(fs.statSync(file))
  } catch {
    return "0:0:0:0"
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function describeCommand(baseName: string, input: unknown, spec?: CommandSpec): unknown {
  const obj = isRecord(input) ? input : {}
  if (baseName === "run") {
    return { mode: "script", script: obj.script, workdir: obj.workdir, timeoutMs: obj.timeoutMs }
  }
  if (baseName === "pipeline") {
    return {
      mode: "pipeline",
      cmdlet: obj.cmdlet,
      params: obj.params,
      where: obj.where,
      sort: obj.sort,
      select: obj.select,
      limit: obj.limit,
    }
  }
  if (baseName === "exec") {
    return { kind: "executable", program: obj.program, args: obj.args, env: obj.env }
  }
  if (!spec) return undefined
  if (spec.kind === "cmdlet") return { kind: "cmdlet", cmdlet: spec.cmdlet, fixed: spec.fixed ?? {} }
  if (spec.kind === "script") return { kind: "script", script: spec.script, fixed: spec.fixed ?? {} }
  return { kind: "executable", program: spec.program, argsTemplate: spec.args ?? [], env: spec.env ?? {} }
}

export default Plugin.define({
  id: "pwsh-toolkit",
  async setup(ctx) {
    const pluginRoot = PLUGIN_ROOT
    const options = resolveOptions(ctx.options, pluginRoot, ctx.location.directory)
    const initial = loadCommands(options)
    for (const warning of initial.warnings) {
      console.warn(`[pwsh-toolkit] ${warning}`)
    }

    const engine = createEngine(options)
    const host: HostContext = {
      location: ctx.location,
      permission: ctx.permission,
      options,
      engine,
    }
    const logger = new ToolLogger({
      dir: options.logDir,
      maxBytes: options.logMaxBytes,
      maxFiles: options.logMaxFiles,
    })

    const wrapExecute = (
      baseName: string,
      spec: CommandSpec | undefined,
      fn: (input: unknown, context: ToolContext) => Promise<ToolResult>,
    ) => {
      return async (input: unknown, context: ToolContext): Promise<ToolResult> => {
        if (!logger.enabled) return fn(input, context)
        const started = Date.now()
        const base = {
          tool: `pwsh_${baseName}`,
          sessionID: String(context.sessionID),
          agent: context.agent ? String(context.agent) : undefined,
          messageID: context.messageID ? String(context.messageID) : undefined,
          callID: context.id ? String(context.id) : undefined,
          input,
          command: describeCommand(baseName, input, spec),
        }
        try {
          const result = await fn(input, context)
          logger.write({
            ts: new Date().toISOString(),
            ...base,
            status: result.metadata?.ok === false ? "error" : "ok",
            output: result.content,
            metadata: result.metadata,
            durationMs: Date.now() - started,
          })
          return result
        } catch (error) {
          logger.write({
            ts: new Date().toISOString(),
            ...base,
            status: "error",
            error: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - started,
          })
          throw error
        }
      }
    }

    let registration: { dispose: () => Promise<void> } | undefined

    const register = async (commands: CommandSpec[]) => {
      if (registration) {
        await registration.dispose()
        registration = undefined
      }
      registration = await ctx.tool.transform((editor) => {
        editor.namespace({
          name: "pwsh",
          description: NAMESPACE_DESCRIPTION,
        })

        editor.add({
          name: "run",
          description: RUN_DESCRIPTION,
          input: RUN_INPUT_SCHEMA as unknown as Tool.ValueSchema,
          options: { namespace: "pwsh", codemode: true },
          execute: wrapExecute("run", undefined, (input, context) => executeRun(host, input, context)),
        })

        editor.add({
          name: "pipeline",
          description: PIPELINE_DESCRIPTION,
          input: PIPELINE_INPUT_SCHEMA as unknown as Tool.ValueSchema,
          options: { namespace: "pwsh", codemode: true },
          execute: wrapExecute("pipeline", undefined, (input, context) => executePipeline(host, input, context)),
        })

        editor.add({
          name: "exec",
          description: EXEC_DESCRIPTION,
          input: EXEC_INPUT_SCHEMA as unknown as Tool.ValueSchema,
          options: { namespace: "pwsh", codemode: true },
          execute: wrapExecute("exec", undefined, (input, context) => executeExec(host, input, context)),
        })

        for (const command of commands) {
          editor.add({
            name: command.name,
            description: command.description,
            input: buildInputSchema(command, options) as unknown as Tool.ValueSchema,
            options: { namespace: "pwsh", codemode: true },
            execute: wrapExecute(command.name, command, (input, context) =>
              executeCommand(host, command, input, context),
            ),
          })
        }
      })
    }

    await register(initial.commands)

    const manifestPath = options.manifestPath
    let chain: Promise<void> = Promise.resolve()
    let onStat: ((curr: fs.Stats, prev: fs.Stats) => void) | undefined

    if (manifestPath) {
      let lastKey = initialStatsKey(manifestPath)
      onStat = (curr) => {
        const key = statsKey(curr)
        if (key === lastKey) return
        lastKey = key
        chain = chain
          .then(async () => {
            const loaded = loadCommands(options)
            for (const warning of loaded.warnings) {
              console.warn(`[pwsh-toolkit] ${warning}`)
            }
            await register(loaded.commands)
            console.info(`[pwsh-toolkit] 命令清单已热更新，共 ${loaded.commands.length} 条命令`)
          })
          .catch((error) => {
            console.warn(`[pwsh-toolkit] 命令清单热更新失败: ${error instanceof Error ? error.message : String(error)}`)
          })
      }
      fs.watchFile(manifestPath, { persistent: false, interval: MANIFEST_WATCH_INTERVAL_MS }, onStat)
    }

    return async () => {
      if (manifestPath && onStat) fs.unwatchFile(manifestPath, onStat)
      await chain.catch(() => {})
      if (registration) {
        await registration.dispose()
        registration = undefined
      }
    }
  },
})

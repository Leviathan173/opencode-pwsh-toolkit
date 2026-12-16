import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import type { Tool } from "@opencode/schema/tool"
import { resolveOptions } from "./config.js"
import { executeCommand, executeExec, executePipeline, executeRun, type HostContext } from "./executor.js"
import { loadCommands } from "./manifest.js"
import { PIPELINE_INPUT_SCHEMA } from "./pipeline.js"
import { createEngine } from "./runner.js"
import { buildInputSchema, EXEC_INPUT_SCHEMA, RUN_INPUT_SCHEMA } from "./schema.js"
import type { CommandSpec } from "./types.js"

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const NAMESPACE_DESCRIPTION =
  "通过结构化的 PowerShell 命令与外部 CLI 操作 Windows 本机（服务、进程、端口、事件日志、磁盘、网络等）。常用查询优先用具体命令工具；任意 cmdlet 管道用 pwsh_pipeline；任意外部程序/NPM 工具用 pwsh_exec；完整 PowerShell 脚本用 pwsh_run。"

const RUN_DESCRIPTION = [
  "执行任意 PowerShell 脚本并返回标准输出、标准错误和退出码。",
  "底层使用 PowerShell 7（pwsh），默认 UTF-8、不加载 profile，单次独立进程。支持完整 PowerShell 能力：多行脚本、函数与递归、变量、设置 $env: 环境变量并在本次脚本内使用、任意管道和 .NET 调用。",
  "常用查询可以优先用对应的 pwsh_* 结构化工具；任意 cmdlet 管道可用 pwsh_pipeline；外部程序/NPM 工具可用 pwsh_exec。",
  "需要用户确认（权限动作 pwsh，资源 run）。超时默认 120 秒，超时或取消会清理整个进程树；输出截断时完整输出保存到托管文件。",
].join("\n")

const PIPELINE_DESCRIPTION = [
  "用任意 PowerShell cmdlet 构造结构化管道并返回简单 JSON 数组：起始 cmdlet + 参数（按键值 splatting，不需要写 shell 引号转义）→ 可选 where 过滤 → 可选 sort 排序 → 可选 select 保留属性 → 可选 limit 条数。",
  "示例：cmdlet=Get-ChildItem，params={Path:'.',Recurse:true,File:true}，where=[{property:'Length',operator:'gt',value:1024}]，sort=[{property:'LastWriteTime',descending:true}]，select=['FullName','Length','LastWriteTime']，limit=5。",
  "不限制 cmdlet 种类（任何 Get-*/Remove-* 等 cmdlet 都可作为起始命令）；需要用户确认（权限动作 pwsh，资源 pipeline）。更复杂的脚本、递归函数、环境变量请用 pwsh_run。",
].join("\n")

const EXEC_DESCRIPTION = [
  "执行外部程序或 CLI（node、npm、npx、tsc、prettier、git、自定义 exe/cmd/ps1 等）。参数通过 args 数组按独立 argv 传递，不需要也不应该手动写 shell 引号转义：引号、空格、$、分号、中文、emoji 都会原样传给程序。",
  "program 通过 PowerShell 解析，支持 PATH 中的 .exe、.cmd/.bat（如 npm/npx）和 .ps1；默认使用 PowerShell 7 的标准参数传递。",
  "可选 env 设置仅本次子进程有效的环境变量（不持久化）。需要用户确认（权限动作 pwsh，资源 exec）。需要执行 PowerShell 脚本/递归/环境变量时用 pwsh_run；需要 PowerShell cmdlet 管道时用 pwsh_pipeline。",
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
          execute: (input, context) => executeRun(host, input, context),
        })

        editor.add({
          name: "pipeline",
          description: PIPELINE_DESCRIPTION,
          input: PIPELINE_INPUT_SCHEMA as unknown as Tool.ValueSchema,
          options: { namespace: "pwsh", codemode: true },
          execute: (input, context) => executePipeline(host, input, context),
        })

        editor.add({
          name: "exec",
          description: EXEC_DESCRIPTION,
          input: EXEC_INPUT_SCHEMA as unknown as Tool.ValueSchema,
          options: { namespace: "pwsh", codemode: true },
          execute: (input, context) => executeExec(host, input, context),
        })

        for (const command of commands) {
          editor.add({
            name: command.name,
            description: command.description,
            input: buildInputSchema(command, options) as unknown as Tool.ValueSchema,
            options: { namespace: "pwsh", codemode: true },
            execute: (input, context) => executeCommand(host, command, input, context),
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

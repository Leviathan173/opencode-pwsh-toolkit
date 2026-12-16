import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import type { Tool } from "@opencode/schema/tool"
import { resolveOptions } from "./config.js"
import { executeCommand, executeRun, type HostContext } from "./executor.js"
import { loadCommands } from "./manifest.js"
import { createEngine } from "./runner.js"
import { buildInputSchema, RUN_INPUT_SCHEMA } from "./schema.js"
import type { CommandSpec } from "./types.js"

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const NAMESPACE_DESCRIPTION =
  "通过结构化的 PowerShell 命令操作 Windows 本机（服务、进程、端口、事件日志、磁盘、网络等）。优先使用具体命令工具，只有现有工具无法满足时才使用 pwsh_run。"

const RUN_DESCRIPTION = [
  "执行任意 PowerShell 脚本并返回标准输出、标准错误和退出码。",
  "底层使用 PowerShell 7（pwsh），默认 UTF-8、不加载 profile，单次独立进程。",
  "这是兜底工具：查询服务、进程、端口、事件日志、DNS、TCP 连通性等请优先使用对应的 pwsh_* 结构化工具，参数更安全、输出更清晰。",
  "需要用户确认（权限动作 pwsh，资源 run）。超时默认 120 秒，超时或取消会清理整个进程树。",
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

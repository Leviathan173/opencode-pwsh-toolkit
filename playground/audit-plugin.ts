import fs from "node:fs"
import path from "node:path"
import { Plugin } from "@opencode/plugin"

function clip(text: string, limit = 20_000): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}... [clipped ${text.length - limit} chars]`
}

function resultText(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined
  const content = (result as { content?: unknown }).content
  if (typeof content === "string") return clip(content)
  if (Array.isArray(content)) {
    return clip(
      content
        .map((item) => {
          if (item && typeof item === "object") {
            const part = item as { text?: unknown; uri?: unknown }
            if (typeof part.text === "string") return part.text
            if (typeof part.uri === "string") return `[file] ${part.uri}`
          }
          return JSON.stringify(item)
        })
        .join("\n"),
    )
  }
  return undefined
}

export default Plugin.define({
  id: "pwsh-playground-audit",
  async setup(ctx) {
    const file = path.join(ctx.location.directory, "playground", "audit.jsonl")
    const append = (record: Record<string, unknown>) => {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`, "utf8")
      } catch {
        // 审计日志写入失败不影响工具执行
      }
    }

    const before = await ctx.tool.hook("execute.before", (event) => {
      append({
        phase: "before",
        tool: event.tool,
        codemode: event.codemode,
        sessionID: event.sessionID,
        agent: event.agent,
        callID: event.id,
        input: event.input,
      })
    })

    const after = await ctx.tool.hook("execute.after", (event) => {
      append({
        phase: "after",
        tool: event.tool,
        codemode: event.codemode,
        sessionID: event.sessionID,
        agent: event.agent,
        callID: event.id,
        input: event.input,
        status: event.status,
        ...(event.status === "completed"
          ? { result: resultText(event.result) }
          : { error: event.error?.message }),
      })
    })

    return async () => {
      await before.dispose()
      await after.dispose()
    }
  },
})

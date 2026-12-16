export interface TruncateResult {
  text: string
  truncated: boolean
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

function cutToBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8")
  if (buffer.byteLength <= maxBytes) return text
  // 从后往前裁掉可能被截断的 UTF-8 续字节，保证不会产生半个字符
  let end = Math.max(0, maxBytes)
  while (end > 0) {
    const sliced = buffer.subarray(0, end).toString("utf8")
    if (!sliced.endsWith("\uFFFD")) return sliced
    end -= 1
  }
  return ""
}

export function needsTruncation(text: string, maxBytes: number, maxLines: number): boolean {
  if (!text) return false
  return text.split("\n").length > maxLines || byteLength(text) > maxBytes
}

export function truncateOutput(
  text: string,
  maxBytes: number,
  maxLines: number,
  fullOutputPath?: string,
): TruncateResult {
  if (!text) return { text, truncated: false }
  const totalLines = text.split("\n").length
  const totalBytes = byteLength(text)
  let result = text
  let truncated = false

  const lines = result.split("\n")
  if (lines.length > maxLines) {
    result = lines.slice(0, maxLines).join("\n")
    truncated = true
  }
  if (byteLength(result) > maxBytes) {
    result = cutToBytes(result, maxBytes)
    truncated = true
  }
  if (truncated) {
    const note = fullOutputPath
      ? `\n\n[输出已截断：仅保留前 ${maxLines} 行 / ${maxBytes} 字节；完整输出（共 ${totalLines} 行 / ${totalBytes} 字节）已保存到: ${fullOutputPath}]`
      : `\n\n[输出已截断：仅保留前 ${maxLines} 行 / ${maxBytes} 字节，完整输出请缩小查询范围]`
    if (byteLength(result + note) > maxBytes) {
      return { text: cutToBytes(result, Math.max(0, maxBytes - byteLength(note))) + note, truncated: true }
    }
    return { text: result + note, truncated: true }
  }
  return { text: result, truncated: false }
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n")
}

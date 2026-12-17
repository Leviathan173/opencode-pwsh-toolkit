export interface TruncateResult {
  text: string
  truncated: boolean
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

// 匹配常见终端控制序列（CSI 颜色/光标、OSC 标题等），用于清掉 git 等程序输出里的色码
const ANSI_PATTERN =
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g

export function stripAnsi(text: string): string {
  if (!text || (!text.includes("\u001B") && !text.includes("\u009B"))) return text
  return text.replace(ANSI_PATTERN, "")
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

function cutTailToBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, "utf8")
  if (buffer.byteLength <= maxBytes) return text
  let start = Math.max(0, buffer.byteLength - maxBytes)
  while (start < buffer.byteLength) {
    const sliced = buffer.subarray(start).toString("utf8")
    if (!sliced.startsWith("\uFFFD")) return sliced
    start += 1
  }
  return ""
}

export function needsTruncation(text: string, maxBytes: number, maxLines: number): boolean {
  if (!text) return false
  return text.split("\n").length > maxLines || byteLength(text) > maxBytes
}

const TRUNCATE_MARKER = "\n...\n"

function splitHeadTail(text: string, budgetBytes: number): string {
  const markerBytes = byteLength(TRUNCATE_MARKER)
  if (budgetBytes <= markerBytes) return cutToBytes(text, Math.max(0, budgetBytes))
  const inner = budgetBytes - markerBytes
  const headBytes = Math.floor(inner * 0.6)
  const tailBytes = inner - headBytes
  const head = cutToBytes(text, headBytes)
  const tail = tailBytes > 0 ? cutTailToBytes(text, tailBytes) : ""
  return tail ? `${head}${TRUNCATE_MARKER}${tail}` : head
}

/**
 * 超限时保留开头和结尾两段（中间用 ... 标记），说明本身也计入行数/字节上限，
 * 避免结果总是只剩开头、关键错误在尾部被截掉。
 */
export function truncateOutput(
  text: string,
  maxBytes: number,
  maxLines: number,
  fullOutputPath?: string,
): TruncateResult {
  if (!text) return { text, truncated: false }
  const totalLines = text.split("\n").length
  const totalBytes = byteLength(text)
  if (!needsTruncation(text, maxBytes, maxLines)) return { text, truncated: false }

  const note = fullOutputPath
    ? `\n\n[输出已截断：保留开头与结尾；完整输出（共 ${totalLines} 行 / ${totalBytes} 字节）已保存到: ${fullOutputPath}]`
    : `\n\n[输出已截断：保留开头与结尾（共 ${totalLines} 行 / ${totalBytes} 字节），请缩小范围或查看托管文件]`

  const availBytes = Math.max(0, maxBytes - byteLength(note))
  const availLines = Math.max(1, maxLines - 2)

  let kept = text
  const lines = text.split("\n")

  if (totalLines > availLines) {
    const lineBudget = Math.max(1, availLines - 1)
    let headLines = 1
    let tailLines = 0
    if (lineBudget >= 2) {
      headLines = Math.max(1, Math.floor(lineBudget * 0.6))
      tailLines = lineBudget - headLines
    }
    const head = lines.slice(0, headLines).join("\n")
    const tail = tailLines > 0 ? lines.slice(totalLines - tailLines).join("\n") : ""
    kept = tail ? `${head}\n...\n${tail}` : head
  }

  if (byteLength(kept) > availBytes) {
    kept = splitHeadTail(kept, availBytes)
  }

  return { text: kept + note, truncated: true }
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n")
}

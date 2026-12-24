export interface SanitizedPart {
  kind: "text" | "reasoning" | "tool"
  text?: string
  id?: string
  name?: string
  status?: string
  input?: string
  output?: string
  error?: string
}

export interface SanitizedMessage {
  id: string
  role: "user" | "assistant" | "note"
  author?: string
  time: number
  text?: string
  content?: SanitizedPart[]
}

export interface SanitizeOptions {
  maxMessages?: number
  maxText?: number
  maxReasoning?: number
  maxTool?: number
}

const DEFAULTS = { maxMessages: 150, maxText: 20_000, maxReasoning: 4_000, maxTool: 3_000 }

function clipString(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n… (${value.length - max} more chars)` : value
}

function clipAny(value: unknown, max: number): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return clipString(value, max)
  let json: string
  try {
    json = JSON.stringify(value) ?? ""
  } catch {
    json = String(value)
  }
  return clipString(json, max)
}

/** Friend names come from the room owner and from message metadata; keep them to one short printable line. */
export function safeAuthor(value: unknown): string | null {
  if (typeof value !== "string") return null
  const clean = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32)
  return clean || null
}

export function formatToolInput(input: unknown, max: number): string {
  if (typeof input === "string") return clipString(input, max)
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const keys = Object.keys(record)
    if (typeof record.command === "string" && keys.length <= 2) return clipString(record.command, max)
  }
  return clipAny(input, max)
}

const MIME_FALLBACK = (part: any): string => {
  const name = typeof part?.name === "string" ? part.name : typeof part?.path === "string" ? part.path : ""
  const mime = typeof part?.mime === "string" ? part.mime : typeof part?.mimeType === "string" ? part.mimeType : ""
  return `[${mime || "file"}${name ? ` ${name}` : ""}]`
}

export function toolOutputText(state: any, max: number): string {
  const chunks: string[] = []
  if (Array.isArray(state?.content)) {
    for (const item of state.content) {
      if (item && item.type === "text" && typeof item.text === "string") chunks.push(item.text)
      else if (item && item.type === "file") chunks.push(MIME_FALLBACK(item))
      else if (item && typeof item === "object") chunks.push(clipAny(item, 400))
    }
  }
  return clipString(chunks.join("\n"), max)
}

/**
 * Turns OpenCode's message list into a minimal, safe transcript for the browser.
 * `raw` is expected newest-first (order=desc), like GET /api/session/:id/message returns.
 * Only `metadata.gang.author` is read from metadata: other metadata (notification callback URLs,
 * credentials, harness internals) never leaves the gateway.
 */
export function sanitizeMessages(raw: unknown, options: SanitizeOptions = {}): SanitizedMessage[] {
  const opts = { ...DEFAULTS, ...options }
  const list = Array.isArray(raw) ? raw.slice(0, opts.maxMessages) : []
  list.reverse()
  const out: SanitizedMessage[] = []

  for (const message of list) {
    if (!message || typeof message !== "object") continue
    const m = message as any
    const time = typeof m.time?.created === "number" ? m.time.created : 0

    if (m.type === "user") {
      const text = typeof m.text === "string" ? m.text : ""
      if (!text.trim()) continue
      out.push({
        id: String(m.id ?? ""),
        role: "user",
        author: safeAuthor(m.metadata?.gang?.author) ?? "Owner",
        time,
        text: clipString(text, opts.maxText),
      })
      continue
    }

    if (m.type === "assistant") {
      const parts: SanitizedPart[] = []
      for (const item of Array.isArray(m.content) ? m.content : []) {
        if (!item || typeof item !== "object") continue
        if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
          parts.push({ kind: "text", text: clipString(item.text, opts.maxText) })
        } else if (item.type === "reasoning" && typeof item.text === "string" && item.text.trim()) {
          parts.push({ kind: "reasoning", text: clipString(item.text, opts.maxReasoning) })
        } else if (item.type === "tool") {
          const state = item.state ?? {}
          const status = typeof state.status === "string" ? state.status : "unknown"
          const part: SanitizedPart = {
            kind: "tool",
            id: String(item.id ?? ""),
            name: String(item.name ?? "tool"),
            status,
            input: formatToolInput(state.input, opts.maxTool),
          }
          const output = toolOutputText(state, opts.maxTool)
          if (status === "error") {
            const error = state.error
            part.error =
              typeof error === "string"
                ? clipString(error, 800)
                : typeof error?.message === "string"
                  ? clipString(error.message, 800)
                  : output || clipAny(error, 800) || "Tool failed"
          } else if (output) {
            part.output = output
          }
          parts.push(part)
        }
      }
      if (parts.length) {
        out.push({ id: String(m.id ?? ""), role: "assistant", time, content: parts })
      }
      continue
    }

    if (m.type === "compaction") {
      const status = typeof m.status === "string" ? m.status : typeof m.phase === "string" ? m.phase : ""
      out.push({
        id: String(m.id ?? ""),
        role: "note",
        time,
        text: status === "completed" ? "Context compacted." : "Compacting context…",
      })
    }
  }
  return out
}

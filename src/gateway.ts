import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  DEFAULT_MAX_PROMPT_CHARS,
  GangError,
  MAX_PROMPT_CHARS,
  activeFriends,
  addFriend,
  findFriendByRef,
  findFriendByToken,
  hasLock,
  loadState,
  revokeFriend,
  samePath,
  saveState,
  secretsEqual,
  type GangState,
  type Friend,
} from "./state"
import { OpenCodeHttpError } from "./opencode"
import { sanitizeMessages } from "./transcript"

/** Event types the gateway listens for on OpenCode's SSE feed. Update feed is filtered again by sessionID. */
export const SESSION_EVENT_TYPES = [
  "session.idle",
  "session.deleted",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.inbox.delivery.changed",
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
  "session.tool.input.started",
  "session.tool.input.delta",
  "session.tool.input.ended",
  "session.tool.called",
  "session.tool.durable",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "permission.asked",
  "permission.replied",
]

const MAX_BODY_BYTES = 32_768
const MAX_SSE_SUBSCRIBERS = 256
const TRANSCRIPT_LIMIT = 150

export interface GatewayClient {
  getSession(id: string): Promise<any>
  listMessages(id: string, limit?: number): Promise<any[]>
  listPermissions(id: string): Promise<any[]>
  replyPermission(id: string, requestId: string, decision: "once" | "always" | "reject", message?: string): Promise<void>
  prompt(id: string, text: string, metadata?: Record<string, unknown>): Promise<any>
  interrupt(id: string): Promise<any>
  streamEvents(types: string[], onEvent: (event: any) => void, signal: AbortSignal): Promise<void>
}

export interface HubEvent {
  type: string
}

export class EventHub {
  private subscribers = new Set<(event: HubEvent) => void>()
  private connected = false
  private busy = false
  private lastEventAt = 0

  get subscriberCount(): number {
    return this.subscribers.size
  }

  subscribe(fn: (event: HubEvent) => void): () => void {
    this.subscribers.add(fn)
    return () => {
      this.subscribers.delete(fn)
    }
  }

  broadcast(event: HubEvent): void {
    const type = event.type
    if (type === "server.connected") this.connected = true
    else if (type === "hub.disconnected") this.connected = false
    if (
      type === "session.execution.started" ||
      type.startsWith("session.text.") ||
      type.startsWith("session.reasoning.") ||
      type.startsWith("session.tool.")
    ) {
      this.busy = true
    }
    if (
      type === "session.idle" ||
      type === "session.execution.succeeded" ||
      type === "session.execution.failed" ||
      type === "session.execution.interrupted"
    ) {
      this.busy = false
    }
    this.lastEventAt = Date.now()
    for (const fn of [...this.subscribers]) {
      try {
        fn(event)
      } catch {
        // a slow subscriber must not break the hub
      }
    }
  }

  snapshot(): { connected: boolean; activity: "working" | "idle"; lastEventAt: number } {
    return { connected: this.connected, activity: this.busy ? "working" : "idle", lastEventAt: this.lastEventAt }
  }
}

export class PresenceStore {
  private seen = new Map<string, number>()

  touch(friendId: string, now = Date.now()): void {
    this.seen.set(friendId, now)
  }

  get(friendId: string): number | null {
    return this.seen.get(friendId) ?? null
  }
}

export class RateLimiter {
  private hits = new Map<string, number[]>()

  constructor(
    private readonly limit = 20,
    private readonly windowMs = 60_000,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs)
    if (recent.length >= this.limit) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    return true
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })
}

/** Keeps one SSE feed open to OpenCode, filters events to the shared session, and pokes browser subscribers. */
export async function runEventHub(
  client: Pick<GatewayClient, "streamEvents">,
  hub: EventHub,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    let state: GangState
    try {
      state = loadState()
    } catch {
      await sleep(2_000, signal)
      continue
    }
    const ac = new AbortController()
    const onAbort = () => ac.abort()
    signal.addEventListener("abort", onAbort, { once: true })
    try {
      await client.streamEvents(
        SESSION_EVENT_TYPES,
        (event) => {
          if (!event || typeof event.type !== "string") return
          if (event.type === "server.connected") {
            hub.broadcast({ type: "server.connected" })
            return
          }
          if (event.data?.sessionID !== state.sessionId) return
          hub.broadcast({ type: event.type })
        },
        ac.signal,
      )
      if (!signal.aborted) hub.broadcast({ type: "hub.disconnected" })
    } catch {
      if (!signal.aborted) hub.broadcast({ type: "hub.disconnected" })
    } finally {
      signal.removeEventListener("abort", onAbort)
      ac.abort()
    }
    if (signal.aborted) break
    await sleep(1_500, signal)
  }
}

export interface GatewayContext {
  client: GatewayClient
  hub: EventHub
  presence?: PresenceStore
  limiter?: RateLimiter
  getState?: () => GangState
  log?: (line: string) => void
  webDir?: string
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly headers?: Record<string, string>,
  ) {
    super(message)
  }
}

const COMMON_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}

const HTML_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const STATIC_TYPES: Record<string, string> = {
  "app.css": "text/css; charset=utf-8",
  "common.js": "application/javascript; charset=utf-8",
  "friend.js": "application/javascript; charset=utf-8",
  "owner.js": "application/javascript; charset=utf-8",
  "fonts/InterVariable.woff2": "font/woff2",
  "fonts/OpenMono-Regular.woff2": "font/woff2",
  "fonts/OpenMono-Bold.woff2": "font/woff2",
  "fonts/Inter-LICENSE.txt": "text/plain; charset=utf-8",
  "fonts/OpenMono-OFL.txt": "text/plain; charset=utf-8",
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...COMMON_HEADERS, "Content-Type": "application/json; charset=utf-8", ...headers },
  })
}

function html(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      ...COMMON_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": HTML_CSP,
    },
  })
}

function notFound(): Response {
  return json({ error: "Not found" }, 404)
}

function describePath(path: string): string {
  return path
    .replace(/^\/j\/[^/]+/, "/j/<token>")
    .replace(/^\/o\/[^/]+/, "/o/<owner>")
    .slice(0, 120)
}

function mapUpstream(error: unknown): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof OpenCodeHttpError) {
    if (error.status === 401 || error.status === 403) {
      return new HttpError(
        502,
        "OpenCode rejected the gateway's credentials. Restart the OpenCode service or check the service password.",
      )
    }
    if (error.status === 404) return new HttpError(404, "The shared session was not found in OpenCode.")
    return new HttpError(502, `OpenCode error (${error.status}): ${error.detail.slice(0, 160) || "request failed"}`)
  }
  if (error instanceof GangError) return new HttpError(400, error.message)
  return new HttpError(500, "Internal gateway error")
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get("content-length") ?? 0)
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.")
  const text = await req.text()
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.")
  if (!text.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HttpError(400, "Request body must be JSON.")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object.")
  }
  return parsed as Record<string, unknown>
}

function friendPublic(friend: Friend) {
  return { id: friend.id, name: friend.name, createdAt: friend.createdAt, revokedAt: friend.revokedAt }
}

function permissionsForFriend(list: any[]) {
  return list.map((p) => ({
    id: String(p.id ?? ""),
    action: String(p.action ?? ""),
    resources: Array.isArray(p.resources) ? p.resources.map(String) : [],
    message: typeof p.message === "string" ? p.message : null,
  }))
}

export function createGateway(ctx: GatewayContext): (req: Request) => Promise<Response> {
  const { client, hub, log } = ctx
  const presence = ctx.presence ?? new PresenceStore()
  const limiter = ctx.limiter ?? new RateLimiter(20, 60_000)
  const getState = ctx.getState ?? loadState
  const webDir = ctx.webDir ?? join(import.meta.dir, "web")

  const staticFiles = new Map<string, { body: string | Uint8Array<ArrayBuffer>; type: string }>()
  for (const [name, type] of Object.entries(STATIC_TYPES)) {
    const raw = readFileSync(join(webDir, name))
    staticFiles.set(name, { body: type.startsWith("font/") ? new Uint8Array(raw) : raw.toString("utf8"), type })
  }
  const friendPage = readFileSync(join(webDir, "friend.html"), "utf8")
  const ownerPage = readFileSync(join(webDir, "owner.html"), "utf8")

  async function submitPrompt(state: GangState, rawText: unknown, author: string, friendId?: string): Promise<void> {
    if (typeof rawText !== "string") throw new HttpError(400, "text is required.")
    const text = rawText.replace(/\r\n/g, "\n").trim()
    if (!text) throw new HttpError(400, "Prompt cannot be empty.")
    const max = Math.min(state.settings.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS, MAX_PROMPT_CHARS)
    if (text.length > max) throw new HttpError(413, `Prompt is longer than ${max} characters.`)
    const metadata = { gang: { author, ...(friendId ? { friendId } : {}) } }
    await client.prompt(state.sessionId, text, metadata)
  }

  async function friendState(state: GangState, friend: Friend) {
    const [session, permissions, messages] = await Promise.all([
      client.getSession(state.sessionId),
      client.listPermissions(state.sessionId),
      client.listMessages(state.sessionId, TRANSCRIPT_LIMIT),
    ])
    if (!samePath(session?.location?.directory, state.projectDir)) {
      throw new HttpError(409, "This room is paused: the shared session is no longer in the shared project.")
    }
    const snap = hub.snapshot()
    return {
      me: { name: friend.name },
      session: { id: state.sessionId, title: session?.title ?? state.title },
      members: activeFriends(state).map((f) => f.name),
      allowFriendApprovals: !!state.settings.allowFriendApprovals,
      maxPromptChars: Math.min(state.settings.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS, MAX_PROMPT_CHARS),
      activity: snap.activity,
      pendingPermissions: permissionsForFriend(permissions),
      messages: sanitizeMessages(messages, { maxMessages: TRANSCRIPT_LIMIT }),
      now: Date.now(),
    }
  }

  async function ownerState(state: GangState) {
    const [session, permissions, messages] = await Promise.all([
      client.getSession(state.sessionId),
      client.listPermissions(state.sessionId),
      client.listMessages(state.sessionId, TRANSCRIPT_LIMIT),
    ])
    const snap = hub.snapshot()
    return {
      session: {
        id: state.sessionId,
        title: session?.title ?? state.title,
        directory: session?.location?.directory ?? null,
      },
      projectDir: state.projectDir,
      locked: samePath(session?.location?.directory, state.projectDir) && hasLock(session),
      friends: state.friends.map((f) => ({
        id: f.id,
        name: f.name,
        createdAt: f.createdAt,
        revokedAt: f.revokedAt,
        lastSeen: presence.get(f.id),
        invitePath: f.revokedAt ? null : `/j/${f.token}`,
      })),
      settings: state.settings,
      publicUrl: state.publicUrl,
      port: state.port,
      pendingPermissions: permissions.map((p) => ({
        id: String(p.id ?? ""),
        action: String(p.action ?? ""),
        resources: Array.isArray(p.resources) ? p.resources.map(String) : [],
        message: typeof p.message === "string" ? p.message : null,
        source: typeof p.source === "object" && p.source ? { type: String(p.source.type ?? "") } : null,
      })),
      activity: snap.activity,
      connected: snap.connected,
      messages: sanitizeMessages(messages, { maxMessages: TRANSCRIPT_LIMIT }),
      now: Date.now(),
    }
  }

  function eventsResponse(req: Request): Response {
    if (hub.subscriberCount >= MAX_SSE_SUBSCRIBERS) throw new HttpError(503, "Too many live connections.")
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder()
        let closed = false
        const write = (chunk: string) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(chunk))
          } catch {
            stop()
          }
        }
        const unsubscribe = hub.subscribe((event) => {
          write(`data: ${JSON.stringify({ kind: "update", type: event.type })}\n\n`)
          if (event.type === "server.connected" || event.type === "hub.disconnected") {
            write(`data: ${JSON.stringify({ kind: "connection", connected: event.type === "server.connected" })}\n\n`)
          }
        })
        const heartbeat = setInterval(() => write(": heartbeat\n\n"), 15_000)
        const stop = () => {
          if (closed) return
          closed = true
          clearInterval(heartbeat)
          unsubscribe()
          try {
            controller.close()
          } catch {
            // already closed
          }
        }
        cleanup = stop
        req.signal.addEventListener("abort", stop, { once: true })
        write(`retry: 3000\n\ndata: ${JSON.stringify({ kind: "hello", ...hub.snapshot() })}\n\n`)
      },
      cancel() {
        cleanup()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        ...COMMON_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    })
  }

  return async function gateway(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const path = url.pathname
    const method = req.method.toUpperCase()
    try {
      if (path === "/healthz" && method === "GET") {
        return json({ ok: true, name: "opencode-gang" })
      }

      if (path.startsWith("/static/") && method === "GET") {
        const name = path.slice("/static/".length)
        const file = staticFiles.get(name)
        if (!file) return notFound()
        return new Response(file.body, {
          status: 200,
          headers: { ...COMMON_HEADERS, "Content-Type": file.type, "Cache-Control": "public, max-age=300" },
        })
      }

      const friendMatch = path.match(/^\/j\/([A-Za-z0-9_-]{16,128})(\/.*)?$/)
      if (friendMatch) {
        const token = friendMatch[1]
        const sub = friendMatch[2] ?? ""
        const state = getState()
        const friend = findFriendByToken(state, token)
        if (!friend) return notFound()
        presence.touch(friend.id)

        if (method === "GET" && (sub === "" || sub === "/")) return html(friendPage)
        if (method === "GET" && sub === "/api/state") return json(await friendState(state, friend))
        if (method === "GET" && sub === "/api/events") return eventsResponse(req)

        if (method === "POST" && sub === "/api/prompt") {
          if (!limiter.allow(`prompt:${friend.id}`)) {
            throw new HttpError(429, "You are prompting too fast. Wait a moment and try again.", { "Retry-After": "30" })
          }
          const body = await readJson(req)
          await submitPrompt(state, body.text, friend.name, friend.id)
          return json({ ok: true })
        }

        const permMatch = sub.match(/^\/api\/permission\/([A-Za-z0-9_-]{1,80})$/)
        if (method === "POST" && permMatch) {
          if (!state.settings.allowFriendApprovals) {
            throw new HttpError(403, "Permission requests in this room are approved by the owner only.")
          }
          if (!limiter.allow(`permission:${friend.id}`)) {
            throw new HttpError(429, "Too many permission responses. Wait a moment.", { "Retry-After": "30" })
          }
          const body = await readJson(req)
          if (body.decision !== "once" && body.decision !== "reject") {
            throw new HttpError(400, 'decision must be "once" or "reject".')
          }
          await client.replyPermission(state.sessionId, permMatch[1], body.decision)
          return json({ ok: true })
        }
        return notFound()
      }

      const ownerMatch = path.match(/^\/o\/([A-Za-z0-9_-]{16,128})(\/.*)?$/)
      if (ownerMatch) {
        const key = ownerMatch[1]
        const sub = ownerMatch[2] ?? ""
        const state = getState()
        if (!secretsEqual(state.ownerKey, key)) return notFound()

        if (method === "GET" && (sub === "" || sub === "/")) return html(ownerPage)
        if (method === "GET" && sub === "/api/state") return json(await ownerState(state))

        if (method === "POST" && sub === "/api/friend") {
          const body = await readJson(req)
          const friend = addFriend(state, body.name)
          saveState(state)
          return json({ friend: friendPublic(friend), invitePath: `/j/${friend.token}` }, 201)
        }

        const revokeMatch = sub.match(/^\/api\/friend\/([A-Za-z0-9_-]{1,80})\/revoke$/)
        if (method === "POST" && revokeMatch) {
          const friend = findFriendByRef(state, revokeMatch[1])
          if (!friend) throw new HttpError(404, "No active friend matches that id.")
          revokeFriend(state, friend.id)
          saveState(state)
          return json({ ok: true })
        }

        if (method === "POST" && sub === "/api/settings") {
          const body = await readJson(req)
          if (body.allowFriendApprovals !== undefined) {
            if (typeof body.allowFriendApprovals !== "boolean") {
              throw new HttpError(400, "allowFriendApprovals must be a boolean.")
            }
            state.settings.allowFriendApprovals = body.allowFriendApprovals
          }
          if (body.maxPromptChars !== undefined) {
            const value = Number(body.maxPromptChars)
            if (!Number.isInteger(value) || value < 100 || value > MAX_PROMPT_CHARS) {
              throw new HttpError(400, `maxPromptChars must be an integer between 100 and ${MAX_PROMPT_CHARS}.`)
            }
            state.settings.maxPromptChars = value
          }
          saveState(state)
          return json({ settings: state.settings })
        }

        if (method === "POST" && sub === "/api/prompt") {
          const body = await readJson(req)
          await submitPrompt(state, body.text, "Owner")
          return json({ ok: true })
        }

        if (method === "POST" && sub === "/api/interrupt") {
          await client.interrupt(state.sessionId)
          return json({ ok: true })
        }

        const permMatch = sub.match(/^\/api\/permission\/([A-Za-z0-9_-]{1,80})$/)
        if (method === "POST" && permMatch) {
          const body = await readJson(req)
          if (body.decision !== "once" && body.decision !== "always" && body.decision !== "reject") {
            throw new HttpError(400, 'decision must be "once", "always", or "reject".')
          }
          await client.replyPermission(state.sessionId, permMatch[1], body.decision)
          return json({ ok: true })
        }

        return notFound()
      }

      return notFound()
    } catch (error) {
      const mapped = mapUpstream(error)
      if (mapped.status >= 500 || error instanceof Error) {
        const detail = error instanceof Error ? error.message : String(error)
        log?.(`${method} ${describePath(path)} -> ${mapped.status}${mapped.status >= 500 ? ` (${detail.slice(0, 200)})` : ""}`)
      }
      return json({ error: mapped.message }, mapped.status, mapped.headers)
    }
  }
}

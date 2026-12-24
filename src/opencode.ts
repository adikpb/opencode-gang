import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { GangError, LOCK_RULES, hasLock, samePath, type GangState } from "./state"

export interface ServiceInfo {
  id?: string
  version?: string
  url?: string
  pid?: number
  password?: string
}

export function serviceInfoPath(): string {
  return join(homedir(), ".local", "state", "opencode", "service.json")
}

let cachedService: { mtimeMs: number; data: ServiceInfo } | null = null

/** Reads the managed background service's URL + password. Cached by file mtime so a restart is picked up. */
export function readServiceInfo(): ServiceInfo | null {
  const path = serviceInfoPath()
  try {
    const st = statSync(path)
    if (cachedService && cachedService.mtimeMs === st.mtimeMs) return cachedService.data
    const data = JSON.parse(readFileSync(path, "utf8")) as ServiceInfo
    cachedService = { mtimeMs: st.mtimeMs, data }
    return data
  } catch {
    return null
  }
}

/** 0.0.0.0 is a listen address, not a reliable destination (fetch/proxies can reject it); use loopback instead. */
export function normalizeLoopback(input: string): string {
  try {
    const url = new URL(input)
    if (url.hostname === "0.0.0.0" || url.hostname === "[::]" || url.hostname === "::") url.hostname = "127.0.0.1"
    return url.toString().replace(/\/+$/, "")
  } catch {
    return input.replace(/\/+$/, "")
  }
}

export function resolveConnection(stateUrl?: string, explicitUrl?: string): { url: string; password?: string } {
  const svc = readServiceInfo()
  // Prefer the live background-service registration over the URL saved at init: the
  // managed service may restart on a different address/port.
  const url = explicitUrl || process.env.GANG_OPENCODE_URL || svc?.url || stateUrl || "http://127.0.0.1:49374"
  const password = process.env.GANG_OPENCODE_PASSWORD || process.env.OPENCODE_PASSWORD || svc?.password || undefined
  return { url: normalizeLoopback(url), password: password || undefined }
}

export class OpenCodeHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: string,
    public readonly path: string,
  ) {
    super(`OpenCode ${status} on ${path}: ${detail}`)
  }
}

function errorDetail(text: string): string {
  try {
    const parsed = JSON.parse(text)
    const candidate = parsed?.message ?? parsed?.error?.message ?? parsed?.error ?? parsed?._tag
    if (typeof candidate === "string") return candidate.slice(0, 300)
  } catch {
    // fall through
  }
  return (text || "request failed").slice(0, 300)
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class OpenCodeClient {
  private readonly fetcher: FetchLike
  readonly url: string
  private readonly password?: string

  constructor(opts: { url: string; password?: string; fetchImpl?: FetchLike }) {
    this.url = opts.url.replace(/\/+$/, "")
    this.password = opts.password
    this.fetcher = opts.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) }
    if (this.password) {
      headers.Authorization = "Basic " + Buffer.from(`opencode:${this.password}`).toString("base64")
    }
    return headers
  }

  async request<T = any>(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    let res: Response
    try {
      res = await this.fetcher(this.url + path, {
        method,
        headers: this.headers(body !== undefined ? { "Content-Type": "application/json" } : undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new GangError(`Cannot reach OpenCode at ${this.url}: ${(error as Error).message}`)
    }
    const text = await res.text()
    if (!res.ok) throw new OpenCodeHttpError(res.status, errorDetail(text), path)
    if (!text) return undefined as T
    let parsed: any
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new OpenCodeHttpError(res.status, "response was not JSON", path)
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.prototype.hasOwnProperty.call(parsed, "data")) {
      return parsed.data as T
    }
    return parsed as T
  }

  getInfo(): Promise<{ version: string; urls: string[]; pid?: number }> {
    return this.request("GET", "/api/info")
  }

  getSession(id: string): Promise<any> {
    return this.request("GET", `/api/session/${encodeURIComponent(id)}`)
  }

  createSession(input: { title: string; location: { directory: string }; permissions: unknown }): Promise<any> {
    return this.request("POST", "/api/session", input, 30_000)
  }

  updateSession(id: string, patch: Record<string, unknown>): Promise<any> {
    return this.request("PATCH", `/api/session/${encodeURIComponent(id)}`, patch)
  }

  async listMessages(id: string, limit = 150): Promise<any[]> {
    const result = await this.request<any>("GET", `/api/session/${encodeURIComponent(id)}/message?limit=${limit}&order=desc`)
    return Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : []
  }

  async listPermissions(id: string): Promise<any[]> {
    const result = await this.request<any>("GET", `/api/session/${encodeURIComponent(id)}/permission`)
    return Array.isArray(result) ? result : []
  }

  replyPermission(id: string, requestId: string, decision: "once" | "always" | "reject", message?: string): Promise<void> {
    const body: Record<string, unknown> = { decision }
    if (message) body.message = message
    return this.request("POST", `/api/session/${encodeURIComponent(id)}/permission/${encodeURIComponent(requestId)}/reply`, body)
  }

  prompt(id: string, text: string, metadata?: Record<string, unknown>): Promise<any> {
    const body: Record<string, unknown> = { text }
    if (metadata) body.metadata = metadata
    return this.request("POST", `/api/session/${encodeURIComponent(id)}/prompt`, body, 30_000)
  }

  interrupt(id: string): Promise<any> {
    return this.request("POST", `/api/session/${encodeURIComponent(id)}/interrupt`)
  }

  /** Opens OpenCode's SSE feed for the selected types and calls onEvent for every parsed frame until the signal aborts. */
  async streamEvents(types: string[], onEvent: (event: any) => void, signal: AbortSignal): Promise<void> {
    const query = new URLSearchParams()
    for (const type of types) query.append("types", type)
    let res: Response
    try {
      res = await this.fetcher(`${this.url}/api/event?${query.toString()}`, {
        headers: this.headers({ Accept: "text/event-stream" }),
        signal,
      })
    } catch (error) {
      if (signal.aborted) return
      throw new GangError(`Cannot reach OpenCode events at ${this.url}: ${(error as Error).message}`)
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "")
      throw new OpenCodeHttpError(res.status, errorDetail(text), "/api/event")
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
        let boundary = buffer.indexOf("\n\n")
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
          if (data) {
            try {
              onEvent(JSON.parse(data))
            } catch {
              // ignore malformed frame
            }
          }
          boundary = buffer.indexOf("\n\n")
        }
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        // ignore
      }
    }
  }
}

export function canonicalSessionDirectory(session: any): string {
  const dir = session?.location?.directory
  if (typeof dir !== "string" || !dir) return ""
  try {
    return realpathSync(dir)
  } catch {
    return resolve(dir)
  }
}

/**
 * Confirms the session lives in the project directory and carries the exact lock ruleset.
 * With apply=true, rewrites the session's permissions to LOCK_RULES first.
 */
export async function ensureLocked(
  client: Pick<OpenCodeClient, "getSession" | "updateSession">,
  state: Pick<GangState, "sessionId" | "projectDir">,
  opts: { apply?: boolean } = {},
): Promise<{ session: any; locationOk: boolean; locked: boolean }> {
  let session = await client.getSession(state.sessionId)
  let locationOk = samePath(canonicalSessionDirectory(session), state.projectDir)
  if (!locationOk) {
    throw new GangError(
      `Session ${state.sessionId} is at ${session?.location?.directory ?? "an unknown location"}, not in ${state.projectDir}. Refusing to share it.`,
    )
  }
  let locked = hasLock(session)
  if (opts.apply && !locked) {
    await client.updateSession(state.sessionId, { permissions: LOCK_RULES })
    session = await client.getSession(state.sessionId)
    locked = hasLock(session)
    if (!locked) throw new GangError("OpenCode did not keep the lock permissions; refusing to continue.")
  }
  return { session, locationOk, locked }
}

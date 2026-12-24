import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  LOCK_RULES,
  addFriend,
  canonicalPath,
  loadState,
  saveState,
  type Friend,
  type GangState,
} from "../src/state.ts"
import { OpenCodeHttpError } from "../src/opencode.ts"
import {
  EventHub,
  PresenceStore,
  RateLimiter,
  createGateway,
  type GatewayClient,
} from "../src/gateway.ts"

class FakeClient implements GatewayClient {
  session: any
  messages: any[] = []
  permissions: any[] = []
  prompts: Array<{ sessionId: string; text: string; metadata?: Record<string, unknown> }> = []
  replies: Array<{ sessionId: string; requestId: string; decision: string; message?: string }> = []
  interrupts = 0
  eventsStopped = false

  constructor(session: any) {
    this.session = session
  }

  async getSession(id: string): Promise<any> {
    if (id !== this.session.id) throw new OpenCodeHttpError(404, "session not found", `/api/session/${id}`)
    return structuredClone(this.session)
  }

  async listMessages(_id: string, limit = 150): Promise<any[]> {
    return structuredClone(this.messages.slice(0, limit))
  }

  async listPermissions(_id: string): Promise<any[]> {
    return structuredClone(this.permissions)
  }

  async replyPermission(sessionId: string, requestId: string, decision: "once" | "always" | "reject", message?: string): Promise<void> {
    if (!this.permissions.some((p) => p.id === requestId)) {
      throw new OpenCodeHttpError(404, "permission request not found", `/api/session/${sessionId}/permission/${requestId}/reply`)
    }
    this.replies.push({ sessionId, requestId, decision, message })
    this.permissions = this.permissions.filter((p) => p.id !== requestId)
  }

  async prompt(sessionId: string, text: string, metadata?: Record<string, unknown>): Promise<any> {
    this.prompts.push({ sessionId, text, metadata })
    this.messages.unshift({
      id: `msg_user_${this.prompts.length}`,
      type: "user",
      text,
      metadata,
      time: { created: 1_000 + this.prompts.length },
    })
    return { id: "inbox_1" }
  }

  async interrupt(_id: string): Promise<any> {
    this.interrupts += 1
  }

  async streamEvents(_types: string[], _onEvent: (event: any) => void, signal: AbortSignal): Promise<void> {
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve()
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
    this.eventsStopped = true
  }
}

let dir = ""
let previousStateDir: string | undefined
let projectDir = ""
let state: GangState
let alice: Friend
let fake: FakeClient
let hub: EventHub
let presence: PresenceStore
let gateway: (req: Request) => Promise<Response>

function tokenOf(name: string): string {
  const friend = loadState().friends.find((f) => f.name === name)
  if (!friend) throw new Error(`no friend ${name}`)
  return friend.token
}

function call(path: string, init?: RequestInit): Promise<Response> {
  return gateway(new Request(`http://gang.test${path}`, init))
}

function post(path: string, body: unknown): Promise<Response> {
  return call(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  previousStateDir = process.env.GANG_STATE_DIR
  dir = mkdtempSync(join(tmpdir(), "gang-gw-"))
  process.env.GANG_STATE_DIR = dir
  projectDir = join(dir, "project")
  mkdirSync(projectDir)

  state = {
    version: 1,
    sessionId: "ses_test",
    projectDir: canonicalPath(projectDir),
    title: "Test room",
    opencodeUrl: "http://127.0.0.1:49374",
    port: 8787,
    publicUrl: null,
    tunnelRoute: null,
    ownerKey: "owner_key_abcdefghijklmnopqrstuvwxyz",
    friends: [],
    settings: { allowFriendApprovals: false, maxPromptChars: 6000 },
    createdAt: 1_700_000_000_000,
  }
  alice = addFriend(state, "alice")
  saveState(state)

  fake = new FakeClient({
    id: "ses_test",
    title: "Test room",
    location: { directory: canonicalPath(projectDir) },
    permissions: structuredClone(LOCK_RULES),
  })
  hub = new EventHub()
  presence = new PresenceStore()
  gateway = createGateway({
    client: fake,
    hub,
    presence,
    getState: () => loadState(),
  })
})

afterEach(() => {
  if (previousStateDir === undefined) delete process.env.GANG_STATE_DIR
  else process.env.GANG_STATE_DIR = previousStateDir
  rmSync(dir, { recursive: true, force: true })
})

describe("public surface", () => {
  test("health check answers without exposing room data", async () => {
    const res = await call("/healthz")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, name: "opencode-gang" })
  })

  test("friend page is served with strict headers, wrong tokens are 404", async () => {
    const res = await call(`/j/${alice.token}`)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("referrer-policy")).toBe("no-referrer")
    expect(res.headers.get("cache-control")).toBe("no-store")

    const body = await res.text()
    expect(body).toContain("/static/friend.js")
    expect(body).not.toContain(alice.token)

    expect((await call(`/j/${"x".repeat(32)}`)).status).toBe(404)
    expect((await call(`/j/${alice.token}/api/state`)).status).toBe(200)
  })

  test("owner page requires the owner key", async () => {
    expect((await call(`/o/${state.ownerKey}`)).status).toBe(200)
    expect((await call(`/o/${"y".repeat(43)}`)).status).toBe(404)
    expect((await call(`/o/${"y".repeat(43)}/api/state`)).status).toBe(404)
  })

  test("static files are allow-listed", async () => {
    expect((await call("/static/app.css")).status).toBe(200)
    expect((await call("/static/common.js")).status).toBe(200)
    expect((await call("/static/friend.js")).status).toBe(200)
    expect((await call("/static/owner.js")).status).toBe(200)
    expect((await call("/static/fonts/InterVariable.woff2")).status).toBe(200)
    expect((await call("/static/fonts/OpenMono-Regular.woff2")).status).toBe(200)
    expect((await call("/static/fonts/OpenMono-Bold.woff2")).status).toBe(200)
    expect((await call("/static/secret.txt")).status).toBe(404)
    expect((await call("/static/../state/room.json")).status).toBe(404)
  })

  test("unknown and unscoped routes are 404", async () => {
    for (const path of ["/", "/api/session", "/api/info", `/j/${alice.token}/api/session`, `/j/${alice.token}/api/sessions`, `/o/${state.ownerKey}/api/config`]) {
      expect((await call(path)).status).toBe(404)
    }
  })
})

describe("friend state", () => {
  test("returns only the shared room, sanitized transcript, and no secrets", async () => {
    fake.messages = [
      {
        id: "a1",
        type: "assistant",
        time: { created: 20 },
        content: [{ type: "text", text: "Agent reply" }],
      },
      {
        id: "u1",
        type: "user",
        time: { created: 10 },
        text: "hello from alice",
        metadata: {
          gang: { author: "alice", friendId: alice.id },
          notification: { callbackURL: "https://secret.example/notify?token=shhh" },
        },
      },
    ]
    fake.permissions = [
      {
        id: "per_1",
        sessionId: "ses_test",
        action: "shell",
        resources: ["pytest -q"],
        message: "run the tests",
        source: { type: "tool", messageID: "m1", id: "call1" },
      },
    ]

    const res = await call(`/j/${alice.token}/api/state`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.me).toEqual({ name: "alice" })
    expect(body.session).toEqual({ id: "ses_test", title: "Test room" })
    expect(body.members).toEqual(["alice"])
    expect(body.allowFriendApprovals).toBe(false)
    expect(body.pendingPermissions).toEqual([
      { id: "per_1", action: "shell", resources: ["pytest -q"], message: "run the tests" },
    ])
    expect(body.messages.map((m: any) => [m.role, m.author ?? null])).toEqual([
      ["user", "alice"],
      ["assistant", null],
    ])
    expect(body.messages[0].text).toBe("hello from alice")
    expect(body.messages[1].content).toEqual([{ kind: "text", text: "Agent reply" }])

    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain("callbackURL")
    expect(serialized).not.toContain("secret.example")
    expect(serialized).not.toContain(state.ownerKey)
    expect(serialized).not.toContain(alice.token)
    expect(serialized).not.toContain("messageID")
  })

  test("refuses when the session moved out of the shared project", async () => {
    fake.session.location.directory = "/somewhere/else"
    const res = await call(`/j/${alice.token}/api/state`)
    expect(res.status).toBe(409)
  })

  test("owner state shows lock status, invites and pending permissions", async () => {
    fake.permissions = [
      { id: "per_2", sessionId: "ses_test", action: "shell", resources: ["git status"], message: "check", source: { type: "tool" } },
    ]
    presence.touch(alice.id, 1_700_000_000_500)
    const res = await call(`/o/${state.ownerKey}/api/state`)
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.locked).toBe(true)
    expect(body.session.id).toBe("ses_test")
    expect(body.friends).toEqual([
      {
        id: alice.id,
        name: "alice",
        createdAt: alice.createdAt,
        revokedAt: null,
        lastSeen: 1_700_000_000_500,
        invitePath: `/j/${alice.token}`,
      },
    ])
    expect(body.pendingPermissions[0]).toMatchObject({ id: "per_2", action: "shell", resources: ["git status"] })
    expect(body.pendingPermissions[0].source).toEqual({ type: "tool" })

    fake.session.permissions = []
    const unlocked: any = await (await call(`/o/${state.ownerKey}/api/state`)).json()
    expect(unlocked.locked).toBe(false)
  })
})

describe("friend prompts", () => {
  test("forwards only text, pinned to the shared session, stamped with the author", async () => {
    const res = await post(`/j/${alice.token}/api/prompt`, {
      text: "  hello gang  ",
      sessionID: "ses_someone_else",
      files: [{ uri: "file:///etc/passwd" }],
      agents: [{ id: "other" }],
      metadata: { author: "spoofed" },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(fake.prompts).toEqual([
      {
        sessionId: "ses_test",
        text: "hello gang",
        metadata: { gang: { author: "alice", friendId: alice.id } },
      },
    ])

    const state: any = await (await call(`/j/${alice.token}/api/state`)).json()
    expect(state.messages[0]).toMatchObject({ role: "user", author: "alice", text: "hello gang" })
  })

  test("validates prompt bodies", async () => {
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "   " })).status).toBe(400)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: 42 })).status).toBe(400)
    expect((await post(`/j/${alice.token}/api/prompt`, {})).status).toBe(400)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "x".repeat(6001) })).status).toBe(413)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "x".repeat(40_000) })).status).toBe(413)
    expect(
      (
        await call(`/j/${alice.token}/api/prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not json",
        })
      ).status,
    ).toBe(400)
    expect(fake.prompts).toHaveLength(0)
  })

  test("enforces the room's max prompt length", async () => {
    const current = loadState()
    current.settings.maxPromptChars = 100
    saveState(current)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "x".repeat(101) })).status).toBe(413)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "x".repeat(100) })).status).toBe(200)
  })

  test("rate limits rapid prompting per friend", async () => {
    const limited = createGateway({
      client: fake,
      hub,
      presence,
      limiter: new RateLimiter(2, 60_000),
      getState: () => loadState(),
    })
    const send = () =>
      limited(
        new Request(`http://gang.test/j/${alice.token}/api/prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "hi" }),
        }),
      )
    expect((await send()).status).toBe(200)
    expect((await send()).status).toBe(200)
    const blocked = await send()
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get("retry-after")).toBe("30")
  })

  test("a revoked friend's token stops working immediately", async () => {
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "hi" })).status).toBe(200)
    expect((await post(`/o/${state.ownerKey}/api/friend/${alice.id}/revoke`, {})).status).toBe(200)
    expect((await call(`/j/${alice.token}`)).status).toBe(404)
    expect((await call(`/j/${alice.token}/api/state`)).status).toBe(404)
    expect((await post(`/j/${alice.token}/api/prompt`, { text: "hi" })).status).toBe(404)
    expect(fake.prompts).toHaveLength(1)
  })
})

describe("permissions", () => {
  beforeEach(() => {
    fake.permissions = [
      { id: "per_1", sessionId: "ses_test", action: "shell", resources: ["pytest -q"], message: "run tests", source: { type: "tool" } },
      { id: "per_2", sessionId: "ses_test", action: "shell", resources: ["rm -rf build"], source: { type: "tool" } },
    ]
  })

  test("friends cannot answer permissions while the room is owner-only", async () => {
    const res = await post(`/j/${alice.token}/api/permission/per_1`, { decision: "once" })
    expect(res.status).toBe(403)
    expect(fake.replies).toHaveLength(0)
  })

  test("the owner can answer once, always, or reject", async () => {
    expect((await post(`/o/${state.ownerKey}/api/permission/per_1`, { decision: "once" })).status).toBe(200)
    expect((await post(`/o/${state.ownerKey}/api/permission/per_2`, { decision: "always" })).status).toBe(200)
    expect(fake.replies).toEqual([
      { sessionId: "ses_test", requestId: "per_1", decision: "once", message: undefined },
      { sessionId: "ses_test", requestId: "per_2", decision: "always", message: undefined },
    ])
    expect((await post(`/o/${state.ownerKey}/api/permission/per_1`, { decision: "maybe" })).status).toBe(400)
    expect((await post(`/o/${state.ownerKey}/api/permission/nope`, { decision: "once" })).status).toBe(404)
  })

  test("the owner toggle lets friends approve once or reject, but never 'always'", async () => {
    const toggled = await post(`/o/${state.ownerKey}/api/settings`, { allowFriendApprovals: true })
    expect(toggled.status).toBe(200)
    expect((await toggled.json()).settings.allowFriendApprovals).toBe(true)
    expect(loadState().settings.allowFriendApprovals).toBe(true)

    expect((await post(`/j/${alice.token}/api/permission/per_1`, { decision: "always" })).status).toBe(400)
    expect(fake.replies).toHaveLength(0)

    expect((await post(`/j/${alice.token}/api/permission/per_1`, { decision: "once" })).status).toBe(200)
    expect((await post(`/j/${alice.token}/api/permission/per_2`, { decision: "reject" })).status).toBe(200)
    expect(fake.replies).toEqual([
      { sessionId: "ses_test", requestId: "per_1", decision: "once", message: undefined },
      { sessionId: "ses_test", requestId: "per_2", decision: "reject", message: undefined },
    ])

    const off = await post(`/o/${state.ownerKey}/api/settings`, { allowFriendApprovals: false })
    expect(off.status).toBe(200)
    fake.permissions = [{ id: "per_3", sessionId: "ses_test", action: "shell", resources: ["ls"], source: { type: "tool" } }]
    expect((await post(`/j/${alice.token}/api/permission/per_3`, { decision: "once" })).status).toBe(403)
  })

  test("friends cannot use owner-only or shell/PTY-style actions through friend routes", async () => {
    expect((await post(`/j/${alice.token}/api/interrupt`, {})).status).toBe(404)
    expect(fake.interrupts).toBe(0)
    expect((await post(`/j/${alice.token}/api/settings`, { allowFriendApprovals: true })).status).toBe(404)
    expect(loadState().settings.allowFriendApprovals).toBe(false)
    expect((await call(`/j/${alice.token}/api/permission/per_1`)).status).toBe(404)
  })
})

describe("owner actions", () => {
  test("creates and revokes friends", async () => {
    const created = await post(`/o/${state.ownerKey}/api/friend`, { name: "  Bob  " })
    expect(created.status).toBe(201)
    const body: any = await created.json()
    expect(body.friend.name).toBe("Bob")
    expect(body.invitePath).toMatch(/^\/j\/[A-Za-z0-9_-]{16,}$/)

    const bobToken = tokenOf("Bob")
    expect((await call(`/j/${bobToken}/api/state`)).status).toBe(200)
    expect((await post(`/o/${state.ownerKey}/api/friend`, { name: "bob" })).status).toBe(400)
    expect((await post(`/o/${state.ownerKey}/api/friend`, { name: "   " })).status).toBe(400)

    expect((await post(`/o/${state.ownerKey}/api/friend/${body.friend.id}/revoke`, {})).status).toBe(200)
    expect((await call(`/j/${bobToken}/api/state`)).status).toBe(404)
    // alice still works
    expect((await call(`/j/${alice.token}/api/state`)).status).toBe(200)
  })

  test("validates settings", async () => {
    expect((await post(`/o/${state.ownerKey}/api/settings`, { maxPromptChars: 99 })).status).toBe(400)
    expect((await post(`/o/${state.ownerKey}/api/settings`, { maxPromptChars: 50_000 })).status).toBe(400)
    expect((await post(`/o/${state.ownerKey}/api/settings`, { maxPromptChars: 500 })).status).toBe(200)
    expect(loadState().settings.maxPromptChars).toBe(500)
    expect((await post(`/o/${state.ownerKey}/api/settings`, { allowFriendApprovals: "yes" })).status).toBe(400)
  })

  test("owner can prompt and interrupt", async () => {
    expect((await post(`/o/${state.ownerKey}/api/prompt`, { text: "status?" })).status).toBe(200)
    expect(fake.prompts[0]).toEqual({ sessionId: "ses_test", text: "status?", metadata: { gang: { author: "Owner" } } })
    expect((await post(`/o/${state.ownerKey}/api/interrupt`, {})).status).toBe(200)
    expect(fake.interrupts).toBe(1)
  })
})

describe("live updates", () => {
  test("SSE stream sends a hello frame and update frames from the hub", async () => {
    const ac = new AbortController()
    const res = await call(`/j/${alice.token}/api/events`, { signal: ac.signal })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    try {
      const first = await reader.read()
      expect(decoder.decode(first.value)).toContain('"kind":"hello"')

      hub.broadcast({ type: "session.text.delta" })
      const second = await reader.read()
      const text = decoder.decode(second.value)
      expect(text).toContain('"kind":"update"')
      expect(text).toContain("session.text.delta")
      expect(text).not.toContain("delta text") // only an event type is sent, never payloads
    } finally {
      ac.abort()
      await reader.cancel().catch(() => {})
    }
  })
})

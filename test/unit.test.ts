import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEFAULT_MAX_PROMPT_CHARS,
  LOCK_RULES,
  addFriend,
  canonicalPath,
  findFriendByToken,
  hasLock,
  loadState,
  normalizeFriendName,
  revokeFriend,
  rotateFriendToken,
  saveState,
  secretsEqual,
  type GangState,
} from "../src/state.ts"
import { formatToolInput, safeAuthor, sanitizeMessages } from "../src/transcript.ts"
import { EventHub, RateLimiter } from "../src/gateway.ts"

let dir = ""
let previousStateDir: string | undefined

beforeEach(() => {
  previousStateDir = process.env.GANG_STATE_DIR
  dir = mkdtempSync(join(tmpdir(), "gang-unit-"))
  process.env.GANG_STATE_DIR = dir
})

afterEach(() => {
  if (previousStateDir === undefined) delete process.env.GANG_STATE_DIR
  else process.env.GANG_STATE_DIR = previousStateDir
  rmSync(dir, { recursive: true, force: true })
})

function freshState(extra: Partial<GangState> = {}): GangState {
  return {
    version: 1,
    sessionId: "ses_unit",
    projectDir: canonicalPath(dir),
    title: "Unit room",
    opencodeUrl: "http://127.0.0.1:49374",
    port: 8787,
    publicUrl: null,
    tunnelRoute: null,
    ownerKey: "owner_key_abcdefghijklmnop",
    friends: [],
    settings: { allowFriendApprovals: false, maxPromptChars: DEFAULT_MAX_PROMPT_CHARS },
    createdAt: Date.now(),
    ...extra,
  }
}

describe("lock rules", () => {
  test("hasLock requires the exact lock ruleset in order", () => {
    expect(hasLock({ permissions: structuredClone(LOCK_RULES) })).toBe(true)
    expect(hasLock({ permissions: LOCK_RULES.slice(0, -1) })).toBe(false)
    expect(hasLock({ permissions: [...LOCK_RULES].reverse() })).toBe(false)
    expect(hasLock({ permissions: [...LOCK_RULES, { action: "shell", resource: "*", effect: "allow" }] })).toBe(false)
    expect(hasLock({ permissions: [{ ...LOCK_RULES[0], effect: "allow" }, ...LOCK_RULES.slice(1)] })).toBe(false)
    expect(hasLock({ permissions: null })).toBe(false)
    expect(hasLock({})).toBe(false)
  })

  test("lock rules include the security-critical entries", () => {
    const find = (action: string, resource: string) =>
      LOCK_RULES.find((r) => r.action === action && r.resource === resource)?.effect
    expect(find("external_directory", "*")).toBe("deny")
    expect(find("execute", "*")).toBe("deny")
    expect(find("shell", "*")).toBe("ask")
    expect(find("read", "/*")).toBe("deny")
    expect(find("edit", "/*")).toBe("deny")
    expect(find("read", "*.env")).toBe("deny")
  })
})

describe("state and friends", () => {
  test("saves and loads state with private permissions", () => {
    const state = freshState()
    saveState(state)
    const loaded = loadState()
    expect(loaded.sessionId).toBe("ses_unit")
    expect(loaded.settings.allowFriendApprovals).toBe(false)
    const mode = statSync(join(dir, "room.json")).mode & 0o777
    expect(mode).toBe(0o600)
  })

  test("loads missing state with a helpful error", () => {
    expect(() => loadState()).toThrow(/No gang room/)
  })

  test("adds, finds, rotates and revokes friends", () => {
    const state = freshState()
    const alice = addFriend(state, "  Alice   Smith ")
    expect(alice.name).toBe("Alice Smith")
    expect(alice.id).toMatch(/^fr_[0-9a-f]{10}$/)
    expect(findFriendByToken(state, alice.token)?.id).toBe(alice.id)
    expect(findFriendByToken(state, "wrong-token")).toBeNull()

    expect(() => addFriend(state, "alice smith")).toThrow(/already has an active invite/)

    const oldToken = alice.token
    rotateFriendToken(state, alice.id)
    expect(alice.token).not.toBe(oldToken)
    expect(findFriendByToken(state, oldToken)).toBeNull()
    expect(findFriendByToken(state, alice.token)?.id).toBe(alice.id)

    revokeFriend(state, alice.name)
    expect(findFriendByToken(state, alice.token)).toBeNull()
    expect(() => revokeFriend(state, alice.name)).toThrow(/No active friend/)
  })

  test("rejects bad friend names", () => {
    expect(normalizeFriendName("  Bob  ")).toBe("Bob")
    expect(() => normalizeFriendName("")).toThrow()
    expect(() => normalizeFriendName("   ")).toThrow()
    expect(() => normalizeFriendName("a".repeat(33))).toThrow()
    expect(() => normalizeFriendName(42)).toThrow()
    expect(normalizeFriendName("bad\u0000name")).toBe("bad name")
  })

  test("secretsEqual compares different lengths without throwing", () => {
    expect(secretsEqual("abc", "abc")).toBe(true)
    expect(secretsEqual("abc", "abd")).toBe(false)
    expect(secretsEqual("abc", "a much longer string")).toBe(false)
  })
})

describe("transcript sanitizer", () => {
  const raw = [
    {
      id: "a2",
      type: "assistant",
      time: { created: 20 },
      content: [
        { type: "reasoning", text: "thinking..." },
        { type: "text", text: "Hello friend" },
        {
          type: "tool",
          id: "t1",
          name: "shell",
          state: {
            status: "completed",
            input: { command: "pytest -q" },
            content: [{ type: "text", text: "9 passed" }],
            metadata: { exit: 0 },
          },
        },
        {
          type: "tool",
          id: "t2",
          name: "read",
          state: { status: "error", input: { filePath: "/etc/hosts" }, error: { message: "blocked" }, content: [] },
        },
      ],
    },
    {
      id: "u2",
      type: "user",
      time: { created: 10 },
      text: "Read /etc/hosts",
      metadata: {
        gang: { author: "alice" },
        notification: { callbackURL: "https://secret.example/notify?token=shhh" },
      },
    },
    { id: "u1", type: "user", time: { created: 5 }, text: "hi", metadata: {} },
    { id: "i1", type: "idle", time: { created: 30 } },
    { id: "s1", type: "synthetic", text: "internal stuff", time: { created: 31 } },
  ]

  test("keeps chronological text, authors, reasoning and tools", () => {
    const out = sanitizeMessages(raw)
    expect(out.map((m) => [m.id, m.role, m.author ?? null])).toEqual([
      ["u1", "user", "Owner"],
      ["u2", "user", "alice"],
      ["a2", "assistant", null],
    ])
    const assistant = out[2]
    expect(assistant.content).toEqual([
      { kind: "reasoning", text: "thinking..." },
      { kind: "text", text: "Hello friend" },
      { kind: "tool", id: "t1", name: "shell", status: "completed", input: "pytest -q", output: "9 passed" },
      { kind: "tool", id: "t2", name: "read", status: "error", input: '{"filePath":"/etc/hosts"}', error: "blocked" },
    ])
  })

  test("never copies unrelated metadata", () => {
    const serialized = JSON.stringify(sanitizeMessages(raw))
    expect(serialized).not.toContain("callbackURL")
    expect(serialized).not.toContain("secret.example")
    expect(serialized).not.toContain("notification")
  })

  test("keeps only the newest maxMessages and stays chronological", () => {
    const out = sanitizeMessages(raw, { maxMessages: 2 })
    expect(out.map((m) => m.id)).toEqual(["u2", "a2"])
  })

  test("clips very long text and tool output", () => {
    const out = sanitizeMessages(
      [
        {
          id: "a",
          type: "assistant",
          time: { created: 1 },
          content: [
            { type: "text", text: "x".repeat(200) },
            {
              type: "tool",
              id: "t",
              name: "shell",
              state: { status: "completed", input: { command: "y".repeat(200) }, content: [{ type: "text", text: "z".repeat(200) }] },
            },
          ],
        },
      ],
      { maxText: 50, maxTool: 40 },
    )
    const parts = out[0].content!
    expect(parts[0].text!.length).toBeLessThan(100)
    expect(parts[0].text).toContain("more chars")
    expect(parts[1].input!.length).toBeLessThan(90)
    expect(parts[1].output!.length).toBeLessThan(90)
  })

  test("handles garbage input and compaction notes", () => {
    expect(sanitizeMessages(null)).toEqual([])
    expect(sanitizeMessages("nope")).toEqual([])
    const out = sanitizeMessages([
      { id: "c1", type: "compaction", status: "completed", time: { created: 2 } },
      { id: "c0", type: "compaction", status: "running", time: { created: 1 } },
    ])
    expect(out).toEqual([
      { id: "c0", role: "note", time: 1, text: "Compacting context…" },
      { id: "c1", role: "note", time: 2, text: "Context compacted." },
    ])
  })

  test("safeAuthor strips control characters and caps length", () => {
    expect(safeAuthor("  ali\u0007ce \n ")).toBe("ali ce")
    expect(safeAuthor("x".repeat(80))!.length).toBe(32)
    expect(safeAuthor(undefined)).toBeNull()
    expect(safeAuthor(123)).toBeNull()
  })

  test("formatToolInput prefers a plain command", () => {
    expect(formatToolInput({ command: "ls -la" }, 100)).toBe("ls -la")
    expect(formatToolInput({ filePath: "/a/b", limit: 10 }, 100)).toBe('{"filePath":"/a/b","limit":10}')
    expect(formatToolInput("partial json", 100)).toBe("partial json")
  })
})

describe("rate limiter", () => {
  test("limits per key within the window and recovers afterwards", () => {
    const limiter = new RateLimiter(2, 1_000)
    expect(limiter.allow("alice", 0)).toBe(true)
    expect(limiter.allow("alice", 100)).toBe(true)
    expect(limiter.allow("alice", 200)).toBe(false)
    expect(limiter.allow("bob", 200)).toBe(true)
    expect(limiter.allow("alice", 1_101)).toBe(true)
  })
})

describe("event hub", () => {
  test("tracks activity and fans out to subscribers", () => {
    const hub = new EventHub()
    const seen: string[] = []
    const off = hub.subscribe((event) => seen.push(event.type))

    expect(hub.snapshot()).toEqual({ connected: false, activity: "idle", lastEventAt: 0 })
    hub.broadcast({ type: "server.connected" })
    expect(hub.snapshot().connected).toBe(true)
    hub.broadcast({ type: "session.execution.started" })
    expect(hub.snapshot().activity).toBe("working")
    hub.broadcast({ type: "session.text.delta" })
    expect(hub.snapshot().activity).toBe("working")
    hub.broadcast({ type: "session.idle" })
    expect(hub.snapshot().activity).toBe("idle")
    hub.broadcast({ type: "hub.disconnected" })
    expect(hub.snapshot().connected).toBe(false)
    expect(seen).toContain("session.execution.started")
    off()
    hub.broadcast({ type: "session.text.delta" })
    expect(seen.filter((t) => t === "session.text.delta")).toHaveLength(1)
  })

  test("a throwing subscriber does not break other subscribers", () => {
    const hub = new EventHub()
    hub.subscribe(() => {
      throw new Error("boom")
    })
    let called = false
    hub.subscribe(() => {
      called = true
    })
    hub.broadcast({ type: "session.idle" })
    expect(called).toBe(true)
  })
})

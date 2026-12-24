import { randomBytes, createHash, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

export interface PermissionRule {
  action: string
  resource: string
  effect: "allow" | "deny" | "ask"
}

/**
 * Rules written onto the shared session's `permissions` (PATCH /api/session/:id).
 * Session rules are appended after global config and agent rules, so the last match wins.
 * Order matters here: keep denies/asks last.
 *
 * - external_directory, read /*, edit /*: nothing outside the project directory.
 * - execute deny: removes Code Mode from the shared session so agents use direct tools (which
 *   still enforce their own permission rules) instead of a JS sandbox that could touch files.
 * - shell ask: overrides the user's global allow-list (cat/find/git/...); every shell command
 *   goes to the owner for approval.
 * - secret-file denies: common credential files inside the repo stay unreadable.
 */
export const LOCK_RULES: PermissionRule[] = [
  { action: "execute", resource: "*", effect: "deny" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "external_directory", resource: "*", effect: "deny" },
  { action: "read", resource: "/*", effect: "deny" },
  { action: "edit", resource: "/*", effect: "deny" },
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "read", resource: "*id_rsa*", effect: "deny" },
  { action: "read", resource: "*id_ed25519*", effect: "deny" },
  { action: "read", resource: "*.pem", effect: "deny" },
]

export const GANG_VERSION = 1 as const
export const DEFAULT_PORT = 8787
export const DEFAULT_MAX_PROMPT_CHARS = 6000
export const MAX_PROMPT_CHARS = 20_000

export class GangError extends Error {}

export interface Friend {
  id: string
  name: string
  token: string
  createdAt: number
  revokedAt: number | null
}

export interface GangSettings {
  allowFriendApprovals: boolean
  maxPromptChars: number
}

export interface GangState {
  version: typeof GANG_VERSION
  sessionId: string
  projectDir: string
  title: string
  opencodeUrl: string
  port: number
  publicUrl: string | null
  tunnelRoute: string | null
  ownerKey: string
  friends: Friend[]
  settings: GangSettings
  createdAt: number
}

export function stateDir(): string {
  return process.env.GANG_STATE_DIR || join(homedir(), ".local", "state", "opencode-gang")
}
export function statePath(): string {
  return join(stateDir(), "room.json")
}
export function pidPath(): string {
  return join(stateDir(), "gang.pid")
}
export function logPath(): string {
  return join(stateDir(), "gang.log")
}

export function ensureStateDir(): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url")
}

export function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

/** Constant-time comparison that also hides length differences. */
export function secretsEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

export function canonicalPath(input: string): string {
  try {
    return realpathSync(input)
  } catch {
    return resolve(input)
  }
}

export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false
  return canonicalPath(a) === canonicalPath(b)
}

export function hasLock(session: any): boolean {
  const rules = session?.permissions
  if (!Array.isArray(rules) || rules.length !== LOCK_RULES.length) return false
  return LOCK_RULES.every((want, i) => {
    const got = rules[i]
    return got && got.action === want.action && got.resource === want.resource && got.effect === want.effect
  })
}

export function loadState(): GangState {
  const p = statePath()
  if (!existsSync(p)) {
    throw new GangError(`No gang room at ${p}. Run \`gang init\` first.`)
  }
  let data: any
  try {
    data = JSON.parse(readFileSync(p, "utf8"))
  } catch (error) {
    throw new GangError(`Could not read ${p}: ${(error as Error).message}`)
  }
  if (!data || data.version !== GANG_VERSION || typeof data.sessionId !== "string" || typeof data.projectDir !== "string") {
    throw new GangError(`State file ${p} is not a valid gang room.`)
  }
  if (!Array.isArray(data.friends)) data.friends = []
  data.settings ??= {}
  if (typeof data.settings.allowFriendApprovals !== "boolean") data.settings.allowFriendApprovals = false
  if (typeof data.settings.maxPromptChars !== "number") data.settings.maxPromptChars = DEFAULT_MAX_PROMPT_CHARS
  if (typeof data.port !== "number") data.port = DEFAULT_PORT
  if (data.publicUrl === undefined) data.publicUrl = null
  if (data.tunnelRoute === undefined) data.tunnelRoute = null
  return data as GangState
}

export function saveState(state: GangState): void {
  ensureStateDir()
  const target = statePath()
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
  renameSync(tmp, target)
}

export function activeFriends(state: GangState): Friend[] {
  return state.friends.filter((f) => !f.revokedAt)
}

export function normalizeFriendName(input: unknown): string {
  if (typeof input !== "string") throw new GangError("Friend name must be a string.")
  const clean = input
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!clean) throw new GangError("Friend name cannot be empty.")
  if (clean.length > 32) throw new GangError("Friend name must be 32 characters or fewer.")
  return clean
}

export function addFriend(state: GangState, nameInput: unknown): Friend {
  const name = normalizeFriendName(nameInput)
  const duplicate = activeFriends(state).some((f) => f.name.toLowerCase() === name.toLowerCase())
  if (duplicate) throw new GangError(`"${name}" already has an active invite. Use \`gang invite "${name}" --new\` to rotate their link.`)
  const friend: Friend = {
    id: `fr_${randomBytes(5).toString("hex")}`,
    name,
    token: randomToken(24),
    createdAt: Date.now(),
    revokedAt: null,
  }
  state.friends.push(friend)
  return friend
}

export function findFriendByToken(state: GangState, token: string): Friend | null {
  for (const friend of state.friends) {
    if (friend.revokedAt) continue
    if (secretsEqual(friend.token, token)) return friend
  }
  return null
}

export function findFriendByRef(state: GangState, ref: string): Friend | null {
  const active = activeFriends(state)
  const byId = active.find((f) => f.id === ref)
  if (byId) return byId
  const needle = ref.trim().toLowerCase()
  return active.find((f) => f.name.toLowerCase() === needle) ?? null
}

export function revokeFriend(state: GangState, ref: string): Friend {
  const friend = findFriendByRef(state, ref)
  if (!friend) throw new GangError(`No active friend matches "${ref}".`)
  friend.revokedAt = Date.now()
  return friend
}

export function rotateFriendToken(state: GangState, ref: string): Friend {
  const friend = findFriendByRef(state, ref)
  if (!friend) throw new GangError(`No active friend matches "${ref}".`)
  friend.token = randomToken(24)
  return friend
}

export function inviteUrl(state: GangState, token: string, baseOverride?: string): string {
  const base = (baseOverride || state.publicUrl || `http://127.0.0.1:${state.port}`).replace(/\/+$/, "")
  return `${base}/j/${token}`
}

export function ownerUrl(state: GangState, baseOverride?: string): string {
  const base = (baseOverride || state.publicUrl || `http://127.0.0.1:${state.port}`).replace(/\/+$/, "")
  return `${base}/o/${state.ownerKey}`
}

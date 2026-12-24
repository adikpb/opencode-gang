#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process"
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { basename } from "node:path"
import { fileURLToPath } from "node:url"
import {
  DEFAULT_MAX_PROMPT_CHARS,
  DEFAULT_PORT,
  GangError,
  LOCK_RULES,
  MAX_PROMPT_CHARS,
  activeFriends,
  addFriend,
  canonicalPath,
  ensureStateDir,
  findFriendByRef,
  hasLock,
  inviteUrl,
  loadState,
  logPath,
  normalizeFriendName,
  ownerUrl,
  pidPath,
  randomToken,
  revokeFriend,
  rotateFriendToken,
  samePath,
  saveState,
  statePath,
  type GangState,
} from "./state.ts"
import {
  OpenCodeClient,
  OpenCodeHttpError,
  canonicalSessionDirectory,
  ensureLocked,
  resolveConnection,
} from "./opencode.ts"
import { EventHub, PresenceStore, createGateway, runEventHub } from "./gateway.ts"

const ENTRY = fileURLToPath(import.meta.url)

export type FlagValue = string | boolean | Array<string | boolean>

export interface ParsedArgs {
  _: string[]
  flags: Record<string, FlagValue>
}

function pushFlag(flags: Record<string, FlagValue>, name: string, value: FlagValue): void {
  const existing = flags[name]
  if (existing === undefined) flags[name] = value
  else if (Array.isArray(existing)) existing.push(value as string | boolean)
  else flags[name] = [existing, value as string | boolean]
}

export function parseArgs(argv: string[]): ParsedArgs {
  const _: string[] = []
  const flags: Record<string, FlagValue> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "-h") {
      flags.help = true
      continue
    }
    if (!arg.startsWith("--")) {
      _.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    if (eq !== -1) {
      pushFlag(flags, arg.slice(2, eq), arg.slice(eq + 1))
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      pushFlag(flags, arg.slice(2), argv[++i])
    } else {
      pushFlag(flags, arg.slice(2), true)
    }
  }
  return { _, flags }
}

export function flagString(flags: Record<string, FlagValue>, name: string): string | undefined {
  const value = flags[name]
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      if (typeof value[i] === "string") return value[i] as string
    }
  }
  return undefined
}

export function flagBool(flags: Record<string, FlagValue>, name: string): boolean {
  const value = flags[name]
  const truthy = (item: FlagValue) => item === true || item === "true"
  return Array.isArray(value) ? value.some(truthy) : truthy(value)
}

/** Values for a repeatable flag, each also split on commas: --homie a,b --homie "c d". */
export function flagList(flags: Record<string, FlagValue>, name: string): string[] {
  const value = flags[name]
  if (value === undefined) return []
  const raw = Array.isArray(value) ? value : [value]
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    for (const part of item.split(",")) {
      const trimmed = part.trim()
      if (trimmed) out.push(trimmed)
    }
  }
  return out
}

export function flagInt(flags: Record<string, FlagValue>, name: string): number | undefined {
  const raw = flagString(flags, name)
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0 || value > 65535) throw new GangError(`--${name} must be a port number.`)
  return value
}

const RENAMED_COMMANDS: Record<string, string> = {
  share: "up",
  status: "rollcall",
  invite: "recruit",
  friends: "crew",
  revoke: "boot",
  approvals: "trust",
  owner: "boss",
}

/** Old command name -> new command name (used only to emit a loud migration error). */
export function renamedCommand(name: string): string | null {
  return RENAMED_COMMANDS[name] ?? null
}

const RENAMED_FLAGS: Record<string, string> = {
  friend: "homie",
}

/** Old flag name -> new flag name (used only to emit a loud migration error). */
export function renamedFlag(name: string): string | null {
  return RENAMED_FLAGS[name] ?? null
}

// Technical flags keep their plain names (--project, --session, --port, --tunnel, ...).
// Only the social flag is slang: --friend -> --homie.
const COMMAND_FLAGS: Record<string, string[]> = {
  up: ["project", "session", "title", "port", "homie", "tunnel", "server"],
  down: [],
  rollcall: [],
  recruit: ["new", "url"],
  crew: [],
  boot: [],
  trust: [],
  boss: [],
  lock: [],
  tunnel: [],
  public: ["clear"],
  start: ["port"],
  stop: [],
  init: ["project", "session", "title", "server", "force"],
  serve: ["port"],
  help: [],
}

/** Reject unknown or renamed flags per command, with a migration hint for the old --friend. */
export function validateFlags(command: string, flags: Record<string, FlagValue>): void {
  const allowed = COMMAND_FLAGS[command]
  if (!allowed) return
  for (const name of Object.keys(flags)) {
    if (name === "help" || allowed.includes(name)) continue
    const replacement = renamedFlag(name)
    if (replacement) {
      throw new GangError(
        `\`--${name}\` was renamed to \`--${replacement}\`. Update your command; old flag names are no longer accepted.`,
      )
    }
    throw new GangError(`Unknown flag \`--${name}\` for \`gang ${command}\`. Run \`gang help\`.`)
  }
}

function resolveProjectDir(input: string): string {
  if (!existsSync(input) || !statSync(input).isDirectory()) {
    throw new GangError(`Project directory does not exist: ${input}`)
  }
  return canonicalPath(input)
}

function clientFor(state?: GangState, explicitUrl?: string): OpenCodeClient {
  return new OpenCodeClient(resolveConnection(state?.opencodeUrl, explicitUrl))
}

async function requireOpenCode(client: OpenCodeClient): Promise<{ version: string; urls: string[] }> {
  try {
    const info = await client.getInfo()
    return { version: info.version, urls: info.urls ?? [] }
  } catch (error) {
    if (error instanceof OpenCodeHttpError) {
      throw new GangError(
        `OpenCode is reachable at ${client.url} but rejected the credentials (${error.status}). Is the background service running? Try \`opencode service status\`.`,
      )
    }
    throw new GangError(
      `OpenCode is not reachable at ${client.url}. Start it with \`opencode\` or check \`opencode service status\`. (${(error as Error).message})`,
    )
  }
}

function exposureWarning(urls: string[]): string | null {
  const external = urls.filter((value) => {
    try {
      const host = new URL(value).hostname
      return !(host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]")
    } catch {
      return false
    }
  })
  if (!external.length) return null
  return (
    `OpenCode's own server is reachable at ${external.join(", ")}. Anyone with its password or pairing link gets full ` +
    "server access. Never send friends the OpenCode password, pairing link, or /connect — share only gang invite links."
  )
}

function readPid(): number | null {
  try {
    const value = Number(readFileSync(pidPath(), "utf8").trim())
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function writePidFile(pid: number): void {
  ensureStateDir()
  writeFileSync(pidPath(), `${pid}\n`, { mode: 0o600 })
}

function clearPidFile(expected?: number): void {
  const pid = readPid()
  if (pid === null) return
  if (expected !== undefined && pid !== expected) return
  try {
    unlinkSync(pidPath())
  } catch {
    // already gone
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gatewayHealthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(800) })
    if (!res.ok) return false
    const body: any = await res.json()
    return body?.ok === true && body?.name === "opencode-gang"
  } catch {
    return false
  }
}

async function stopGatewayProcess(): Promise<number | null> {
  const pid = readPid()
  if (!pid || !pidAlive(pid)) {
    clearPidFile()
    return null
  }
  try {
    process.kill(pid, "SIGTERM")
  } catch {
    clearPidFile(pid)
    return null
  }
  const deadline = Date.now() + 4_000
  while (pidAlive(pid) && Date.now() < deadline) await Bun.sleep(100)
  if (pidAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // gone
    }
  }
  clearPidFile(pid)
  return pid
}

/** Ensure the background gateway is serving this state's port. Locks the session first. */
async function startGateway(state: GangState): Promise<{ alreadyRunning: boolean; pid: number | null }> {
  const port = state.port
  const existingPid = readPid()
  if (existingPid && pidAlive(existingPid)) {
    if (await gatewayHealthy(port)) return { alreadyRunning: true, pid: existingPid }
    // A live pid that does not answer on the expected port would be orphaned by a fresh start.
    await stopGatewayProcess()
  } else if (existingPid) {
    clearPidFile(existingPid)
  }
  if (await gatewayHealthy(port)) {
    throw new GangError(`Something else is already serving a gang gateway on port ${port}.`)
  }

  const client = clientFor(state)
  await requireOpenCode(client)
  await ensureLocked(client, state, { apply: true })

  ensureStateDir()
  const logFd = openSync(logPath(), "a", 0o600)
  const child = spawn(process.execPath, [ENTRY, "serve"], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: { ...process.env },
  })
  closeSync(logFd)
  child.unref()

  const deadline = Date.now() + 8_000
  let healthy = false
  while (Date.now() < deadline) {
    if (await gatewayHealthy(port)) {
      healthy = true
      break
    }
    const pid = readPid()
    if (pid === null && Date.now() > deadline - 6_500) break
    await Bun.sleep(120)
  }
  if (!healthy) {
    const log = tailLog()
    throw new GangError(`Gateway did not become healthy on port ${port}.${log ? `\n--- ${logPath()} ---\n${log}` : ""}`)
  }
  return { alreadyRunning: false, pid: readPid() ?? child.pid ?? null }
}

function tailLog(lines = 12): string {
  try {
    const text = readFileSync(logPath(), "utf8")
    return text.trimEnd().split("\n").slice(-lines).join("\n")
  } catch {
    return ""
  }
}

function printRoom(state: GangState): void {
  console.log(`  session   ${state.sessionId}  ${JSON.stringify(state.title)}`)
  console.log(`  project   ${state.projectDir}`)
  console.log(`  opencode  ${state.opencodeUrl}`)
  console.log(`  state     ${statePath()}`)
  console.log(`  owner     ${ownerUrl(state)}`)
  console.log(`  public    ${state.publicUrl ?? "local only (run `gang tunnel on`)"}`)
}

async function cmdInit(args: ParsedArgs): Promise<void> {
  const flags = args.flags
  const projectArg = flagString(flags, "project") ?? process.cwd()
  if (!existsSync(projectArg) || !statSync(projectArg).isDirectory()) {
    throw new GangError(`Project directory does not exist: ${projectArg}`)
  }
  const projectDir = canonicalPath(projectArg)
  if (existsSync(statePath()) && !flagBool(flags, "force")) {
    throw new GangError(
      `A gang room already exists (${statePath()}). Use \`gang rollcall\` to inspect it, or pass --force to replace it.`,
    )
  }

  const conn = resolveConnection(undefined, flagString(flags, "server"))
  const client = new OpenCodeClient(conn)
  const info = await requireOpenCode(client)

  const adoptId = flagString(flags, "session")
  let session: any
  if (adoptId) {
    session = await client.getSession(adoptId)
    if (!samePath(canonicalSessionDirectory(session), projectDir)) {
      throw new GangError(
        `Session ${adoptId} lives at ${session?.location?.directory ?? "?"}, not in ${projectDir}. ` +
          `A shared session must be in the project directory.`,
      )
    }
    await client.updateSession(adoptId, { permissions: LOCK_RULES })
    session = await client.getSession(adoptId)
  } else {
    const title = flagString(flags, "title") ?? `Gang prompt — ${basename(projectDir)}`
    session = await client.createSession({
      title,
      location: { directory: projectDir },
      permissions: LOCK_RULES,
    })
  }

  session = await client.getSession(session.id)
  if (!hasLock(session)) {
    throw new GangError("OpenCode did not keep the lock permissions on the session; refusing to share it.")
  }

  const state: GangState = {
    version: 1,
    sessionId: session.id,
    projectDir,
    title: session.title ?? flagString(flags, "title") ?? `Gang prompt — ${basename(projectDir)}`,
    opencodeUrl: conn.url,
    port: DEFAULT_PORT,
    publicUrl: null,
    tunnelRoute: null,
    ownerKey: randomToken(32),
    friends: [],
    settings: { allowFriendApprovals: false, maxPromptChars: DEFAULT_MAX_PROMPT_CHARS },
    createdAt: Date.now(),
  }
  saveState(state)

  console.log(`Gang room ready (${adoptId ? "adopted existing session" : "new session"}).`)
  printRoom(state)
  console.log("")
  console.log("  Locked onto this session: external directories denied, shell commands need owner approval,")
  console.log("  Code Mode disabled, common secret files unreadable.")
  console.log("")
  console.log("Next:")
  console.log("  gang up                # start the gateway and show the room (reuses this room)")
  console.log("  gang up --tunnel --homie alice   # public URL + invite in one go")
  const warning = exposureWarning(info.urls)
  if (warning) {
    console.log("")
    console.log(`WARNING: ${warning}`)
  }
}

async function cmdLock(): Promise<void> {
  const state = loadState()
  const client = clientFor(state)
  requireOpenCode(client)
  const { session, locked } = await ensureLocked(client, state, { apply: true })
  console.log(`Session ${state.sessionId} locked in ${session.location.directory} (${locked ? "verified" : "not verified"}).`)
}

async function cmdServe(args: ParsedArgs): Promise<void> {
  const flags = args.flags
  const state = loadState()
  const portOverride = flagInt(flags, "port")
  if (portOverride && portOverride !== state.port) {
    state.port = portOverride
    saveState(state)
  }
  const port = state.port
  const client = clientFor(state)
  await requireOpenCode(client)
  const { session, locked } = await ensureLocked(client, state, { apply: false })
  if (!locked) {
    throw new GangError(
      `Session ${state.sessionId} does not have the exact gang lock permissions. Run \`gang lock\` first.`,
    )
  }
  if (!samePath(canonicalSessionDirectory(session), state.projectDir)) {
    throw new GangError(`Session ${state.sessionId} is not in ${state.projectDir}; refusing to serve it.`)
  }

  const hub = new EventHub()
  const presence = new PresenceStore()
  const gateway = createGateway({
    client,
    hub,
    presence,
    log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
  })

  const abort = new AbortController()
  void runEventHub(client, hub, abort.signal)

  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      idleTimeout: 255,
      fetch: gateway,
    })
  } catch (error) {
    throw new GangError(`Could not listen on 127.0.0.1:${port}: ${(error as Error).message}`)
  }

  writePidFile(process.pid)
  console.log(`gang gateway listening on http://127.0.0.1:${port}`)
  console.log(`  sharing session ${state.sessionId} ${JSON.stringify(state.title)} in ${state.projectDir}`)
  console.log(`  owner console   ${ownerUrl(state)}`)
  if (state.publicUrl) console.log(`  public url      ${state.publicUrl}`)
  console.log(`  log             ${logPath()}`)

  let stopping = false
  const shutdown = (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`\n${signal} received, shutting down.`)
    abort.abort()
    try {
      server.stop(true)
    } catch {
      // ignore
    }
    clearPidFile(process.pid)
    process.exit(0)
  }
  process.on("SIGINT", () => shutdown("SIGINT"))
  process.on("SIGTERM", () => shutdown("SIGTERM"))
  await new Promise<void>(() => {})
}

async function cmdStart(args: ParsedArgs): Promise<void> {
  const flags = args.flags
  const state = loadState()
  const portOverride = flagInt(flags, "port")
  if (portOverride && portOverride !== state.port) {
    const stopped = await stopGatewayProcess()
    state.port = portOverride
    saveState(state)
    if (stopped) console.log(`Stopped previous gateway (pid ${stopped}).`)
  }
  const { alreadyRunning, pid } = await startGateway(state)
  const port = state.port
  if (alreadyRunning) {
    console.log(`Gang gateway is already running (pid ${pid}) on http://127.0.0.1:${port}`)
    console.log(`  owner console   ${ownerUrl(state)}`)
    return
  }
  console.log(`Gang gateway started (pid ${pid}) on http://127.0.0.1:${port}`)
  console.log(`  owner console   ${ownerUrl(state)}`)
  console.log(`  log             ${logPath()}`)
  if (!state.publicUrl) {
    console.log("  friends         local only for now — use `gang up --tunnel --homie <name>` or `gang recruit <name>`")
  }
}

async function cmdStop(): Promise<void> {
  const stopped = await stopGatewayProcess()
  console.log(stopped ? `Stopped gang gateway (pid ${stopped}).` : "Gang gateway is not running.")
}

/**
 * One-command room setup: create/adopt a session, lock it, (re)start the gateway,
 * optionally enable the public tunnel and mint invite links.
 */
async function cmdUp(args: ParsedArgs): Promise<void> {
  const flags = args.flags
  const existing = existsSync(statePath()) ? loadState() : null
  const explicitSession = flagString(flags, "session")
  const explicitProject = flagString(flags, "project")
  const explicitTitle = flagString(flags, "title")
  const explicitServer = flagString(flags, "server")
  const portOverride = flagInt(flags, "port")
  const wantTunnel = flagBool(flags, "tunnel")

  const friendNames: string[] = []
  const seenNames = new Set<string>()
  for (const raw of flagList(flags, "homie")) {
    const clean = normalizeFriendName(raw)
    const key = clean.toLowerCase()
    if (seenNames.has(key)) continue
    seenNames.add(key)
    friendNames.push(clean)
  }

  const conn = resolveConnection(undefined, explicitServer)
  const client = new OpenCodeClient(conn)
  const info = await requireOpenCode(client)

  const fetchSession = async (id: string): Promise<any> => {
    try {
      return await client.getSession(id)
    } catch (error) {
      if (error instanceof OpenCodeHttpError && error.status === 404) {
        throw new GangError(`OpenCode session not found: ${id}`)
      }
      throw error
    }
  }

  let projectDir: string
  let session: any
  let createdSession = false
  if (explicitSession) {
    session = await fetchSession(explicitSession)
    const sessionDir = canonicalSessionDirectory(session)
    if (!sessionDir) throw new GangError(`Session ${explicitSession} has no project directory.`)
    if (explicitProject) {
      const wanted = resolveProjectDir(explicitProject)
      if (!samePath(sessionDir, wanted)) {
        throw new GangError(
          `Session ${explicitSession} lives at ${sessionDir}, not in ${wanted}. Omit --project to use the session's own directory.`,
        )
      }
      projectDir = wanted
    } else {
      projectDir = sessionDir
    }
  } else {
    const projectArg = explicitProject ?? (existing ? existing.projectDir : process.cwd())
    projectDir = resolveProjectDir(projectArg)
    if (existing && samePath(existing.projectDir, projectDir)) {
      session = await fetchSession(existing.sessionId)
      if (!samePath(canonicalSessionDirectory(session), projectDir)) {
        throw new GangError(
          `Room session ${existing.sessionId} is no longer in ${projectDir}. Pass --session to choose a session.`,
        )
      }
    } else {
      const title = explicitTitle ?? `Gang prompt — ${basename(projectDir)}`
      session = await client.createSession({
        title,
        location: { directory: projectDir },
        permissions: LOCK_RULES,
      })
      createdSession = true
    }
  }

  // Lock the session (idempotent) before touching any running room, so failures leave the old room alone.
  await client.updateSession(session.id, { permissions: LOCK_RULES })
  session = await fetchSession(session.id)
  if (!hasLock(session)) {
    throw new GangError("OpenCode did not keep the lock permissions on the session; refusing to share it.")
  }
  if (!samePath(canonicalSessionDirectory(session), projectDir)) {
    throw new GangError(`Session ${session.id} is not in ${projectDir}; refusing to share it.`)
  }

  const sessionTitle = typeof session.title === "string" && session.title ? session.title : null
  const targetTitle = sessionTitle ?? explicitTitle ?? `Gang prompt — ${basename(projectDir)}`
  const switching = !existing || existing.sessionId !== session.id || !samePath(existing.projectDir, projectDir)
  const basePort = existing ? existing.port : DEFAULT_PORT
  const nextPort = portOverride ?? basePort
  const portChanged = nextPort !== basePort
  const urlChanged = !!existing && conn.url !== existing.opencodeUrl
  const needsRestart = switching || portChanged || urlChanged

  // A changed port would strand an existing tunnel route on the old port; clear it first.
  let tunnelNotice: string | null = null
  if (existing && portChanged && (existing.publicUrl || existing.tunnelRoute)) {
    try {
      const removed = tunnelOffState(existing)
      tunnelNotice = removed.length ? `previous tunnel route removed (${removed.join(", ")})` : "previous public URL cleared"
    } catch (error) {
      existing.publicUrl = null
      existing.tunnelRoute = null
      tunnelNotice = `could not remove previous tunnel route: ${(error as Error).message}`
    }
  }

  const nextState: GangState = existing
    ? { ...existing, sessionId: session.id, projectDir, title: targetTitle, opencodeUrl: conn.url, port: nextPort }
    : {
        version: 1,
        sessionId: session.id,
        projectDir,
        title: targetTitle,
        opencodeUrl: conn.url,
        port: nextPort,
        publicUrl: null,
        tunnelRoute: null,
        ownerKey: randomToken(32),
        friends: [],
        settings: { allowFriendApprovals: false, maxPromptChars: DEFAULT_MAX_PROMPT_CHARS },
        createdAt: Date.now(),
      }
  const previousFriends = existing ? activeFriends(existing).length : 0

  if (needsRestart) await stopGatewayProcess()
  saveState(nextState)
  const started = await startGateway(nextState)
  let state = loadState()

  let tunnelWarning: string | null = null
  if (wantTunnel) {
    try {
      tunnelOnState(state)
      state = loadState()
    } catch (error) {
      tunnelWarning = (error as Error).message
    }
  }

  let friendsChanged = false
  const invites: Array<{ name: string; url: string; reused: boolean }> = []
  for (const name of friendNames) {
    let friend = activeFriends(state).find((f) => f.name.toLowerCase() === name.toLowerCase())
    let reused = true
    if (!friend) {
      friend = addFriend(state, name)
      friendsChanged = true
      reused = false
    }
    invites.push({ name: friend.name, url: inviteUrl(state, friend.token), reused })
  }
  if (friendsChanged) saveState(state)

  console.log(
    `Gang's up — ${createdSession ? "new session" : "existing session"}${existing && switching ? "; room switched to it" : ""}.`,
  )
  console.log(`  title    ${JSON.stringify(targetTitle)}`)
  console.log(`  session  ${session.id}`)
  console.log(`  project  ${projectDir}`)
  console.log(`  gateway  http://127.0.0.1:${nextPort} (pid ${started.pid ?? "?"}${started.alreadyRunning ? ", already running" : ""})`)
  console.log(`  owner    ${ownerUrl(state)}`)
  console.log(`  public   ${state.publicUrl ?? "local only (add --tunnel to share beyond this machine)"}`)
  if (existing && switching && previousFriends > 0) {
    console.log(`  note     existing friend invites now reach this session (${previousFriends} active; \`gang boot <name>\` to remove)`)
  }
  if (tunnelNotice) console.log(`  tunnel   ${tunnelNotice}`)
  if (tunnelWarning) console.log(`  tunnel   could not be enabled: ${tunnelWarning}`)
  console.log("")
  if (invites.length) {
    console.log("Invites (share privately):")
    for (const invite of invites) {
      console.log(`  ${invite.name.padEnd(16)} ${invite.url}${invite.reused ? "  (existing link)" : ""}`)
    }
  } else {
    console.log("Add crew: gang recruit <name>   (or use the owner console)")
  }
  if (!state.publicUrl) {
    console.log("Localhost links only — add --tunnel to `gang up` (or run `gang tunnel on`) for a public URL.")
  }
  console.log("Shut it down: gang down")
  const warning = exposureWarning(info.urls)
  if (warning) {
    console.log("")
    console.log(`WARNING: ${warning}`)
  }
}

/** Stop the gateway and remove the public tunnel route in one go, keeping room state/invites. */
async function cmdDown(): Promise<void> {
  const state = loadState()
  const stopped = await stopGatewayProcess()
  const hadTunnel = !!(state.publicUrl || state.tunnelRoute)
  let tunnelText = "none active"
  let warning: string | null = null
  if (hadTunnel) {
    try {
      const removed = tunnelOffState(state)
      tunnelText = removed.length ? `route removed (${removed.join(", ")})` : "public URL cleared"
    } catch (error) {
      warning = (error as Error).message
      state.publicUrl = null
      state.tunnelRoute = null
      saveState(state)
      tunnelText = "local public URL cleared"
    }
  }
  console.log(stopped ? `Stopped gang gateway (pid ${stopped}).` : "Gang gateway was not running.")
  console.log(`Tunnel: ${tunnelText}${warning ? ` (warning: ${warning})` : ""}.`)
  console.log("Room state and invites kept. Bring it back with `gang up`.")
}

async function cmdStatus(): Promise<void> {
  const state = loadState()
  const port = state.port
  const healthy = await gatewayHealthy(port)
  const pid = readPid()
  console.log("Room")
  printRoom(state)

  let lockedText = "unknown (OpenCode unreachable)"
  let pending = "?"
  let warning: string | null = null
  try {
    const client = clientFor(state)
    const info = await client.getInfo()
    warning = exposureWarning(info.urls)
    const session = await client.getSession(state.sessionId)
    const locOk = samePath(canonicalSessionDirectory(session), state.projectDir)
    const lockOk = hasLock(session)
    lockedText = lockOk && locOk ? "yes (location + lock rules verified)" : `NO${locOk ? "" : " — wrong directory"}${lockOk ? "" : " — lock rules missing"} (run \`gang lock\`)`
    pending = String((await client.listPermissions(state.sessionId)).length)
  } catch (error) {
    lockedText = `unknown (${(error as Error).message})`
  }
  console.log(`  locked    ${lockedText}`)
  console.log(`  pending   ${pending} permission request(s)`)
  console.log(`  approvals ${state.settings.allowFriendApprovals ? "friends may approve (once/reject)" : "owner only"}`)

  console.log("Gateway")
  console.log(`  running   ${healthy ? `yes (pid ${pid ?? "?"})` : "no"} · http://127.0.0.1:${port}`)

  const active = activeFriends(state)
  console.log(`Crew (${active.length} active, ${state.friends.length - active.length} revoked)`)
  if (!active.length) console.log("  (none)")
  for (const friend of active) {
    console.log(`  ${friend.name.padEnd(16)} ${friend.id}  added ${new Date(friend.createdAt).toLocaleDateString()}`)
  }
  if (warning) {
    console.log("")
    console.log(`WARNING: ${warning}`)
  }
  if (!state.publicUrl) {
    console.log("")
    console.log("Friends can only reach the gateway on localhost until you run `gang tunnel on` or `gang public <url>`.")
  }
}

function cmdInvite(args: ParsedArgs): void {
  const name = args._[1]
  if (!name) throw new GangError("Usage: gang recruit <name> [--new] [--url <public-base-url>]")
  const state = loadState()
  let friend = activeFriends(state).find((f) => f.name.toLowerCase() === name.trim().toLowerCase())
  let reused = false
  if (friend && flagBool(args.flags, "new")) {
    friend = rotateFriendToken(state, name)
  } else if (friend) {
    reused = true
  } else {
    friend = addFriend(state, name)
  }
  saveState(state)
  const override = flagString(args.flags, "url")
  const link = inviteUrl(state, friend.token, override)
  console.log(`Invite for ${friend.name}${reused ? " (existing link — pass --new to rotate)" : ""}:`)
  console.log(`  ${link}`)
  console.log("")
  console.log("Share it privately. It grants access to the single shared session only.")
  if (!override && !state.publicUrl) {
    console.log("Note: that link only works on this machine until you run `gang tunnel on` or `gang public <url>`.")
  }
  if (reused) console.log("Revoking or passing --new invalidates the previous link.")
}

function cmdFriends(): void {
  const state = loadState()
  if (!state.friends.length) {
    console.log("No crew yet. Recruit someone with `gang recruit <name>`.")
    return
  }
  for (const friend of state.friends) {
    const status = friend.revokedAt ? `revoked ${new Date(friend.revokedAt).toLocaleString()}` : "active"
    console.log(`${friend.name.padEnd(16)} ${friend.id}  ${status}  added ${new Date(friend.createdAt).toLocaleDateString()}`)
  }
}

function cmdRevoke(args: ParsedArgs): void {
  const ref = args._[1]
  if (!ref) throw new GangError("Usage: gang boot <name-or-id>")
  const state = loadState()
  const friend = revokeFriend(state, ref)
  saveState(state)
  console.log(`Booted ${friend.name} (${friend.id}). Their invite link stops working immediately.`)
}

function cmdApprovals(args: ParsedArgs): void {
  const value = args._[1]
  if (value !== "on" && value !== "off") throw new GangError("Usage: gang trust on|off")
  const state = loadState()
  state.settings.allowFriendApprovals = value === "on"
  saveState(state)
  console.log(
    value === "on"
      ? "Trust on: friends can now approve permission requests (once/reject only; always/reject stays owner-only via dashboard)."
      : "Trust off: permission requests are owner-only again.",
  )
}

function cmdOwner(): void {
  const state = loadState()
  console.log(ownerUrl(state))
}

function cmdPublic(args: ParsedArgs): void {
  const state = loadState()
  if (flagBool(args.flags, "clear") || args._[1] === "clear") {
    state.publicUrl = null
    saveState(state)
    console.log("Cleared the public URL.")
    return
  }
  const raw = args._[1]
  if (!raw) throw new GangError("Usage: gang public <https://base-url>   (or `gang public clear`)")
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new GangError(`Not a URL: ${raw}`)
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new GangError("Public URL must be http(s).")
  state.publicUrl = raw.replace(/\/+$/, "")
  saveState(state)
  console.log(`Public URL set to ${state.publicUrl}`)
  console.log(`Owner console: ${ownerUrl(state)}`)
}

function runOpentunnel(args: string[]): { status: number | null; output: string } {
  const result = spawnSync("opentunnel", args, { encoding: "utf8" })
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code
    if (code === "ENOENT") {
      throw new GangError(
        "opentunnel CLI not found. Install it with `brew install anomalyco/tap/opentunnel` or `curl -fsSL https://opentunnel.xyz/install | sh`.",
      )
    }
    throw new GangError(`Could not run opentunnel: ${result.error.message}`)
  }
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

function tunnelOnState(state: GangState): { url: string; route: string | null } {
  const result = runOpentunnel(["route", "add", String(state.port)])
  const output = result.output.trim()
  if (result.status !== 0) throw new GangError(output || "opentunnel route add failed")
  const url = output.match(/https:\/\/[A-Za-z0-9._-]+/)?.[0]
  if (!url) throw new GangError(`Could not find a URL in opentunnel output:\n${output}`)
  // "Added route <name> → 127.0.0.1:<port>" — remember the route name so removal is exact.
  const route = output.match(/Added route\s+([A-Za-z0-9_-]+)/)?.[1] ?? null
  state.publicUrl = url
  state.tunnelRoute = route
  saveState(state)
  return { url, route }
}

function stopTunnelDaemonIfIdle(): void {
  try {
    const list = runOpentunnel(["route", "list"])
    if (!/No routes configured/i.test(list.output) && list.output.trim()) return
    runOpentunnel(["down"])
  } catch {
    // best effort; the route itself is already gone
  }
}

/** Remove this room's OpenTunnel route (by saved name, else by port) and clear publicUrl. */
function tunnelOffState(state: GangState): string[] {
  const port = state.port
  let routeName = state.tunnelRoute
  if (!routeName) {
    try {
      const list = runOpentunnel(["route", "list"])
      const line = list.output
        .split("\n")
        .find((entry) => entry.trim().endsWith(`:${port}`) || entry.includes(`127.0.0.1:${port}`))
      routeName = line?.trim().split(/\s+/)[0] ?? null
    } catch {
      routeName = null
    }
  }
  const removed: string[] = []
  if (routeName) {
    const result = runOpentunnel(["route", "remove", routeName])
    if (result.status !== 0) throw new GangError(result.output.trim() || "opentunnel route remove failed")
    removed.push(routeName)
  }
  state.publicUrl = null
  state.tunnelRoute = null
  saveState(state)
  if (removed.length) stopTunnelDaemonIfIdle()
  return removed
}

function cmdTunnel(args: ParsedArgs): void {
  const state = loadState()
  const action = args._[1] ?? "status"
  const port = state.port
  if (action === "status") {
    const result = runOpentunnel(["route", "list"])
    console.log(result.output.trim() || "(no routes)")
    return
  }
  if (action === "on") {
    const { url } = tunnelOnState(state)
    console.log(`Public URL ready: ${url}`)
    console.log(`  owner console: ${ownerUrl(state)}`)
    console.log("")
    console.log("Invite links now use the public URL (use `gang recruit <name>` or `gang up --homie <name>`).")
    console.log("Turn it off with `gang down` (or `gang tunnel off`).")
    return
  }
  if (action === "off") {
    const removed = tunnelOffState(state)
    if (!removed.length) {
      console.log(`No OpenTunnel route found for port ${port}. Public URL cleared.`)
      return
    }
    console.log(`Removed OpenTunnel route ${removed.join(", ")}. The gateway is local-only again.`)
    return
  }
  throw new GangError("Usage: gang tunnel on|off|status   (or `gang down` to stop everything)")
}

function printHelp(): void {
  console.log(`gang — share one OpenCode session with friends (gang prompting)

Quick start (one command):
  gang up                                        # the gang's up: share current project in a fresh session
  gang up --session SES_ID                       # ...or an existing session (project inferred)
  gang up --tunnel --homie alice --homie bob      # public URL + invites in one go
  gang up --project DIR --title "..."            # pick project/title explicitly
  gang down                                      # shut it down: stop gateway + remove tunnel route

Usage:
  gang up [--project DIR] [--session SES_ID] [--title TEXT] [--port PORT]
          [--homie NAME[,NAME...]]... [--tunnel] [--server URL]
  gang down
  gang rollcall                  room lock, gateway, permissions, crew
  gang recruit <name> [--new] [--url BASE_URL]   create/reuse an invite link
  gang crew                      list active and revoked friends
  gang boot <name-or-id>         boot a friend's link immediately
  gang trust on|off              let friends approve once/reject
  gang boss                      print the owner console URL
  gang lock                      re-apply and verify session lock rules
  gang tunnel on|off|status      manage the OpenTunnel route
  gang public <url> | clear      set/clear public base URL for your own tunnel
  gang start [--port PORT]
  gang stop
  gang init [--project DIR] [--title TEXT] [--session SES_ID] [--server URL] [--force]
  gang serve [--port PORT]       (foreground; used by start)
  gang help

Renamed in 0.1.2 (old names now error):
  share → up · status → rollcall · invite → recruit · friends → crew ·
  revoke → boot · approvals → trust · owner → boss
Renamed in 0.1.3 (old flag name now errors):
  --friend → --homie    (only the social flag is slang; technical flags keep their
                         plain names: --project, --session, --title, --port, --tunnel,
                         --server, --force, --new, --url, --clear)

How it works:
  * \`up\` is the one-command flow: create a fresh session in the project (or adopt
    --session), lock its permissions, start the local gateway on 127.0.0.1 (default
    ${DEFAULT_PORT}), optionally expose it with --tunnel, and mint a link for each
    --homie. Re-running it in the same project ensures everything is up and reuses
    the room (same owner link, friends, settings). Using --session or a different
    --project switches the shared session while keeping the room's owner key, friends
    and settings.
  * \`down\` stops the gateway and removes this room's OpenTunnel route in one step.
  * \`init\` is lower-level room setup (does not start the gateway or tunnel).
  * Permission requests are owner-only by default (approve in the owner console);
    \`gang trust on\` lets friends approve once/reject.
  * \`tunnel on\` routes the gateway through OpenTunnel for a public HTTPS URL.

State: ${statePath()}`)
}

async function main(): Promise<void> {
  const raw = process.argv.slice(2)
  const args = parseArgs(raw)
  const rawCommand = args._[0] ?? (args.flags.help ? "help" : "")
  const command = rawCommand
  if (!command || command === "help" || args.flags.help === true) {
    printHelp()
    return
  }
  validateFlags(command, args.flags)
  switch (command) {
    case "up":
      await cmdUp(args)
      return
    case "down":
      await cmdDown()
      return
    case "init":
      await cmdInit(args)
      return
    case "lock":
      await cmdLock()
      return
    case "serve":
      await cmdServe(args)
      return
    case "start":
      await cmdStart(args)
      return
    case "stop":
      await cmdStop()
      return
    case "rollcall":
      await cmdStatus()
      return
    case "recruit":
      cmdInvite(args)
      return
    case "crew":
      cmdFriends()
      return
    case "boot":
      cmdRevoke(args)
      return
    case "trust":
      cmdApprovals(args)
      return
    case "boss":
      cmdOwner()
      return
    case "public":
      cmdPublic(args)
      return
    case "tunnel":
      cmdTunnel(args)
      return
    default: {
      const renamed = renamedCommand(rawCommand)
      if (renamed) {
        throw new GangError(`\`gang ${rawCommand}\` was renamed to \`gang ${renamed}\`. Update your command; old names are no longer accepted.`)
      }
      throw new GangError(`Unknown command "${rawCommand}". Run \`gang help\`.`)
    }
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    if (process.env.GANG_DEBUG && error instanceof Error && error.stack) console.error(error.stack)
    process.exit(1)
  })
}

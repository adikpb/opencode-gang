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

interface ParsedArgs {
  _: string[]
  flags: Record<string, string | boolean>
}

function parseArgs(argv: string[]): ParsedArgs {
  const _: string[] = []
  const flags: Record<string, string | boolean> = {}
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
      flags[arg.slice(2, eq)] = arg.slice(eq + 1)
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      flags[arg.slice(2)] = argv[++i]
    } else {
      flags[arg.slice(2)] = true
    }
  }
  return { _, flags }
}

function flagString(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name]
  return typeof value === "string" ? value : undefined
}

function flagBool(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true || flags[name] === "true"
}

function flagInt(flags: Record<string, string | boolean>, name: string): number | undefined {
  const raw = flagString(flags, name)
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0 || value > 65535) throw new GangError(`--${name} must be a port number.`)
  return value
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
      `A gang room already exists (${statePath()}). Use \`gang status\` to inspect it, or pass --force to replace it.`,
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
  console.log("  gang start             # start the gateway on 127.0.0.1:" + state.port)
  console.log("  gang invite alice      # create an invite link")
  console.log("  gang tunnel on         # optional: expose the gateway over HTTPS via OpenTunnel")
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
    state.port = portOverride
    saveState(state)
  }
  const port = state.port

  const existingPid = readPid()
  if (existingPid && pidAlive(existingPid) && (await gatewayHealthy(port))) {
    console.log(`Gang gateway is already running (pid ${existingPid}) on http://127.0.0.1:${port}`)
    console.log(`  owner console   ${ownerUrl(state)}`)
    return
  }
  if (existingPid && !pidAlive(existingPid)) clearPidFile(existingPid)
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

  console.log(`Gang gateway started (pid ${readPid() ?? child.pid}) on http://127.0.0.1:${port}`)
  console.log(`  owner console   ${ownerUrl(state)}`)
  console.log(`  log             ${logPath()}`)
  if (!state.publicUrl) {
    console.log("  friends         local only for now — run `gang invite <name>` then `gang tunnel on`")
  }
}

async function cmdStop(): Promise<void> {
  const pid = readPid()
  if (!pid || !pidAlive(pid)) {
    clearPidFile()
    console.log("Gang gateway is not running.")
    return
  }
  process.kill(pid, "SIGTERM")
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
  console.log(`Stopped gang gateway (pid ${pid}).`)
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
  console.log(`Friends (${active.length} active, ${state.friends.length - active.length} revoked)`)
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
  if (!name) throw new GangError("Usage: gang invite <name> [--new] [--url <public-base-url>]")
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
    console.log("No friends yet. Add one with `gang invite <name>`.")
    return
  }
  for (const friend of state.friends) {
    const status = friend.revokedAt ? `revoked ${new Date(friend.revokedAt).toLocaleString()}` : "active"
    console.log(`${friend.name.padEnd(16)} ${friend.id}  ${status}  added ${new Date(friend.createdAt).toLocaleDateString()}`)
  }
}

function cmdRevoke(args: ParsedArgs): void {
  const ref = args._[1]
  if (!ref) throw new GangError("Usage: gang revoke <name-or-id>")
  const state = loadState()
  const friend = revokeFriend(state, ref)
  saveState(state)
  console.log(`Revoked ${friend.name} (${friend.id}). Their invite link stops working immediately.`)
}

function cmdApprovals(args: ParsedArgs): void {
  const value = args._[1]
  if (value !== "on" && value !== "off") throw new GangError("Usage: gang approvals on|off")
  const state = loadState()
  state.settings.allowFriendApprovals = value === "on"
  saveState(state)
  console.log(
    value === "on"
      ? "Friends can now approve permission requests (once/reject only; always/reject stays owner-only via dashboard)."
      : "Permission requests are owner-only again.",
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
    const result = runOpentunnel(["route", "add", String(port)])
    const output = result.output.trim()
    if (result.status !== 0) throw new GangError(output || "opentunnel route add failed")
    const url = output.match(/https:\/\/[A-Za-z0-9._-]+/)?.[0]
    if (!url) throw new GangError(`Could not find a URL in opentunnel output:\n${output}`)
    // "Added route <name> → 127.0.0.1:<port>" — remember the route name so `gang tunnel off` is exact.
    const route = output.match(/Added route\s+([A-Za-z0-9_-]+)/)?.[1] ?? null
    state.publicUrl = url
    state.tunnelRoute = route
    saveState(state)
    console.log(`Public URL ready: ${url}`)
    console.log(`  owner console: ${ownerUrl(state)}`)
    console.log("")
    console.log("Create an invite with `gang invite <name>` — links now use the public URL.")
    console.log("Turn it off with `gang tunnel off`.")
    return
  }
  if (action === "off") {
    let routeName = state.tunnelRoute
    if (!routeName) {
      const list = runOpentunnel(["route", "list"])
      const line = list.output
        .split("\n")
        .find((entry) => entry.trim().endsWith(`:${port}`) || entry.includes(`127.0.0.1:${port}`))
      routeName = line?.trim().split(/\s+/)[0] ?? null
    }
    if (!routeName) throw new GangError(`No OpenTunnel route found for port ${port}. Check \`opentunnel route list\`.`)
    const result = runOpentunnel(["route", "remove", routeName])
    if (result.status !== 0) throw new GangError(result.output.trim() || "opentunnel route remove failed")
    state.publicUrl = null
    state.tunnelRoute = null
    saveState(state)
    console.log(`Removed the tunnel route for port ${port}. The gateway is local-only again.`)
    return
  }
  throw new GangError("Usage: gang tunnel on|off|status")
}

function printHelp(): void {
  console.log(`gang — share one OpenCode session with friends (gang prompting)

Usage:
  gang init   [--project DIR] [--title TEXT] [--session SES_ID] [--server URL] [--force]
  gang start  [--port PORT]
  gang stop
  gang status
  gang invite <name> [--new] [--url BASE_URL]
  gang friends
  gang revoke <name-or-id>
  gang approvals on|off
  gang lock
  gang owner
  gang public <url> | clear
  gang tunnel on|off|status
  gang serve  [--port PORT]      (foreground; used by start)
  gang help

How it works:
  * \`init\` creates a fresh OpenCode session in --project and locks it: external
    directories denied, shell commands require approval, Code Mode disabled.
  * \`start\` runs the local gateway on 127.0.0.1 (default ${DEFAULT_PORT}). It can only
    talk to that one session; friends never get the OpenCode password.
  * \`invite\` mints a capability link for one friend (visible to the owner console).
  * Permission requests are owner-only by default. Approve from your own OpenCode
    client or the owner console; \`gang approvals on\` lets friends approve once/reject.
  * \`tunnel on\` routes the gateway through OpenTunnel for a public HTTPS URL.

State: ${statePath()}`)
}

async function main(): Promise<void> {
  const raw = process.argv.slice(2)
  const args = parseArgs(raw)
  const command = args._[0] ?? (args.flags.help ? "help" : "")
  if (!command || command === "help" || args.flags.help === true) {
    printHelp()
    return
  }
  switch (command) {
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
    case "status":
      await cmdStatus()
      return
    case "invite":
      cmdInvite(args)
      return
    case "friends":
      cmdFriends()
      return
    case "revoke":
      cmdRevoke(args)
      return
    case "approvals":
      cmdApprovals(args)
      return
    case "owner":
      cmdOwner()
      return
    case "public":
      cmdPublic(args)
      return
    case "tunnel":
      cmdTunnel(args)
      return
    default:
      throw new GangError(`Unknown command "${command}". Run \`gang help\`.`)
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    if (process.env.GANG_DEBUG && error instanceof Error && error.stack) console.error(error.stack)
    process.exit(1)
  })
}

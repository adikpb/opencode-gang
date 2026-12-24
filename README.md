# opencode-gang

[![GitHub stars](https://img.shields.io/github/stars/adikpb/opencode-gang?style=flat)](https://github.com/adikpb/opencode-gang/stargazers)
[![npm](https://img.shields.io/npm/v/opencode-gang?logo=npm&logoColor=white)](https://www.npmjs.com/package/opencode-gang)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
![Bun](https://img.shields.io/badge/runtime-Bun-1.4-000000?logo=bun&logoColor=white)
![TypeScript](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)

Share **one** OpenCode session with friends who are far away, so you can gang-prompt
the same agent — without giving them your OpenCode server, your password, or any
other project.

```text
 friend A ─┐  invite link /j/<token>                              ┌─ OpenCode API ─┐
 friend B ─┼──────────────────────▶  gang gateway (127.0.0.1) ─────┤  PATCH lock    │──▶ the one
   you   ─┘  owner link /o/<key>       small Bun HTTP server       │  GET messages  │    shared
                                      only knows one session id   └─ prompt/perms ─┘    session
```

## Why this exists

OpenCode V2 (2.6.7 at the time of writing) does **not** support session-scoped sharing.
Its server auth is all-or-nothing: one server password, HTTP Basic user `opencode`,
single-use pairing links (5 min), and session tokens that unlock every route. Pairing
with `--remote` exposes the whole server through OpenTunnel. Related upstream requests
for scoped sharing (#73506, #75352) and multi-user accounts (#65873 / PR #64637) are
closed, not implemented.

Anomalyco projects reviewed:

- **opentunnel** — blind TLS tunnel for any local port; gives an unguessable HTTPS URL,
  but it is a pipe, not authentication. Used here only to expose the gateway.
- **opencode**, **opencode-mobile**, **opencode-rune**, **opencode-pty** — clients/tools
  that connect to a whole server.
- **opencode-console-cli / OpenCode Console** — hosted team, budgets, provider gateway
  and policies. Not session sharing.
- **rune**, **blood** — a native Rust UI framework and a fast language. Interesting for
  scaling this up; not needed for v1.
- **@antimeme/opencode-multiplayer** — party/chat MCP for one shared OpenCode process;
  not a scoped-access boundary.

So `opencode-gang` sits in front of OpenCode as a capability-token gateway. It holds the
OpenCode credentials; friends only hold a token that reaches a tiny allow-listed API
which is hard-wired to one session id.

## What friends can and cannot do

Friends can:

- read a sanitized transcript of the shared session (text, reasoning, tool input/output);
- send plain-text prompts into that session;
- see pending permission requests (and, only if you enable the toggle, answer them with
  **Allow once** or **Deny** — never "always");
- see who else is in the room.

Friends cannot (enforced by the gateway):

- choose a session id, directory, agent, model, files, skills or metadata — all request
  fields other than `text` are ignored, and calls always target the stored session id;
- call any OpenCode API route directly (`/api/info`, session list, config, etc. are not
  proxied);
- approve permissions unless you turn on `gang trust on`, and even then cannot save
  permanent approvals;
- interrupt the agent, change settings, add/revoke friends, or see each other's tokens,
  the owner key, server password or raw message metadata.

And the session is deliberately locked down with permissions appended after your global
and agent rules (last match wins):

| Rule | Effect |
| --- | --- |
| `execute *` | deny — Code Mode is removed from this session |
| `shell *` | ask — overrides global shell allow-lists; every command needs approval |
| `external_directory *` | deny — tools targeting outside the project are blocked |
| `read /*`, `edit /*` | deny — absolute paths outside the project |
| `read *.env`, `*.env.*`, `*id_rsa*`, `*id_ed25519*`, `*.pem` | deny — common secrets inside the project |

`gang lock` / `gang start` verify this exact ruleset is still on the session and refuse
to serve otherwise. If the session moves out of the project directory, the friend portal
returns 409 and `gang rollcall` flags it.

## Threat model — read this before sharing

- **Invite links are passwords.** Anyone with a friend link can prompt the agent and read
  the shared transcript until you revoke them. Don't post links in group chats, screenshots
  or public repos.
- **The OpenCode server password/pairing link is the real key to your machine.** Never
  give it to friends. Your server may already be reachable on your LAN or via a route such
  as `*.opentunnel.xyz`; check `opencode service status` / your OpenCode remote settings
  and close anything you don't need. `gang rollcall` prints a warning when OpenCode reports
  non-loopback URLs.
- **Everything the agent can read is readable by all friends through the transcript.**
  The lock blocks outside paths and common secret filenames, but files inside the project
  (and anything the agent prints, including env values from running commands you approve)
  land in the shared transcript. Only point this at a project you're comfortable sharing,
  and read permission prompts before approving.
- **Owner-only approvals by default.** Approving a command means it runs as you, on your
  machine. The owner console is at `/o/<ownerKey>`; anyone with that link has full room
  control, so keep it private. The local state file (`~/.local/state/opencode-gang/room.json`)
  holds tokens and should stay mode `0600`.
- **Friends can spend your quota and run the agent in loops.** Prompts are rate limited
  to 20/min per friend and 6000 chars by default. `Interrupt` is owner-only. Use
  `gang boot <name>` if someone abuses it.
- **No per-friend isolation of the conversation.** All invited friends share one room and
  see each other's prompts; message authors are recorded as `metadata.gang.author` and
  shown in the UI, but that is a label, not an audit-grade identity.
- **OpenTunnel is a blind pipe.** The URL is unguessable and traffic is TLS, but the
  tunnel provider sees traffic metadata and the URL. Put your own reverse proxy or
  Cloudflare Tunnel in front if you need more; then `gang public https://your-domain`.
- **The security boundary is this small gateway.** It has no runtime dependencies, uses
  timing-safe token comparisons, escapes everything via `textContent`, sends strict CSP and
  no-store headers, redacts tokens in logs, and is covered by tests — but it runs as your
  user, so treat it as part of your personal machine security.

## Requirements

- Bun (tested with 1.4.5) — required at runtime even when you launch via `npx`
- A running OpenCode V2 server (the background service is fine; the CLI reads
  `~/.local/state/opencode/service.json`, or pass `--server` / set `GANG_OPENCODE_URL` and
  `GANG_OPENCODE_PASSWORD`)
- Optional: `opentunnel` CLI for public HTTPS access (`brew install anomalyco/tap/opentunnel`)

## For users: bunx or npx (no clone needed)

The CLI is published on npm as
[`opencode-gang`](https://www.npmjs.com/package/opencode-gang). **Bun must be installed and
on your `PATH`** — the package's bin is TypeScript with `#!/usr/bin/env bun`, so it runs on
Bun even when launched through `npx`. OpenCode V2 should be running locally; the CLI finds
your background service automatically.

Run it without cloning or installing anything globally:

```sh
# with Bun's runner
bunx opencode-gang up
bunx opencode-gang up --tunnel --homie alice --homie bob
bunx opencode-gang up --session ses_...     # adopt an existing session
bunx opencode-gang rollcall
bunx opencode-gang down

# or with npm's runner (Bun is still required at runtime)
npx -y opencode-gang up
npx -y opencode-gang@latest up --tunnel --homie alice
npx -y opencode-gang help
```

Every example in this README works through `bunx opencode-gang <command>` or
`npx -y opencode-gang <command>` — just replace `gang`.

Prefer a permanent `gang` command on your PATH?

```sh
bun install -g opencode-gang      # or: npm install -g opencode-gang
gang up --tunnel --homie alice
```

> If Bun isn't installed yet: `curl -fsSL https://bun.sh/install | bash` or
> `brew install bun`. Without Bun on `PATH`, `npx opencode-gang` exits with a
> "bun: not found" error.

## Install from source (for development)

```sh
git clone https://github.com/adikpb/opencode-gang.git
cd opencode-gang
bun install          # dev dependencies only (typescript, @types/bun)
bun link             # optional: puts `gang` on PATH via ~/.bun/bin (or use ./gang)
```

## Quick start

One command does the whole room setup — create (or adopt) the session, lock it, start the
gateway, optionally turn on the public tunnel, and mint invite links. The examples below
use `gang`; without a global install, replace it with `bunx opencode-gang` or
`npx -y opencode-gang`:

```sh
# Bring the room up for the current project in a fresh locked session (local gateway on 127.0.0.1:8787)
gang up

# Public HTTPS URL + invites for two friends, all at once
gang up --tunnel --homie alice --homie bob

# Share an existing OpenCode session instead (project inferred from the session)
gang up --session ses_...
```

The output includes the owner console URL (`/o/<ownerKey>`) and every invite link.
Re-running `gang up` in the same project is idempotent: it reuses the room, keeps the
same owner key/friends/settings, and restarts the gateway if needed. `--homie` is
repeatable and also accepts comma-separated names (`--homie alice,bob`).

### Adopting or switching sessions

`gang up --session <ses_id>` points the room at an existing session in its own project
directory. Passing `--session` or a different `--project` switches the shared session
while keeping the room's owner key, friends, and settings (active friend invites follow
the new session). The chosen session's permissions are overwritten with the lock rules,
and its existing transcript becomes visible to friends through the sanitized portal —
don't adopt a session whose history or tool output you don't want to share.

### Shut it down

```sh
gang down      # stop gateway + remove the OpenTunnel route + clear public URL (keeps room state/invites)
gang stop      # stop gateway only
```

What `up` sets up, if you want the pieces separately:

- `init` creates a **new** OpenCode session in `--project` (or adopts `--session`) with the
  lock rules and saves a room state file. Nothing else in OpenCode changes; your other
  sessions are not shared.
- `start` runs the detached gateway on `127.0.0.1:8787`.
- `recruit <name>` creates/reuses a named friend token (links derive from the current public
  URL, so run `tunnel on` first if you want public links).
- `tunnel on` runs `opentunnel route add 8787`, saves the HTTPS URL, and links start using
  it. `tunnel off` removes only that route and clears the public URL.

Open the owner console from the printed `owner` URL (or `gang boss`). From there you can
approve permissions, toggle friend approvals, send prompts, interrupt the agent, and
create/copy/revoke invite links.

## Commands

```
gang up   [--project DIR] [--session SES_ID] [--title TEXT] [--port PORT]
          [--homie NAME[,NAME...]]... [--tunnel] [--server URL]
                                     session + lock + gateway + tunnel + invites in one command
gang down                            stop gateway and remove this room's tunnel route
gang rollcall                        verify lock + pending count + friends + exposure warning
gang recruit <name> [--new] [--url BASE_URL]   create/reuse invite, print link
gang crew                            list active and revoked friends
gang boot <name-or-id>               boot a friend's invite link immediately
gang trust on|off                    allow friends to approve once/reject (default off)
gang boss                            print the owner console URL
gang tunnel on|off|status            manage the OpenTunnel route for the gateway
gang public <url> | clear            set/clear public base URL when using your own tunnel
gang lock                            re-apply and verify session lock rules

Lower-level:
gang init    [--project DIR] [--title TEXT] [--session SES_ID] [--server URL] [--force]
gang start   [--port PORT]           verify lock, start gateway in background on 127.0.0.1
gang stop                            stop background gateway
gang serve   [--port PORT]           foreground server used by start
gang help
```

> **Renamed in 0.1.2 — old names now error (no aliases):** `share → up`,
> `status → rollcall`, `invite → recruit`, `friends → crew`, `revoke → boot`,
> `approvals → trust`, `owner → boss`.
>
> **Flag rename in 0.1.3 — old flag now errors:** `--friend → --homie` (only the social
> flag is slang). Technical flags keep their plain names: `--project`, `--session`,
> `--title`, `--port`, `--tunnel`, `--server`, `--force`, `--new`, `--url`, `--clear`.
> Unknown flags are rejected.

Environment: `GANG_STATE_DIR` (default `~/.local/state/opencode-gang`), `GANG_OPENCODE_URL`,
`GANG_OPENCODE_PASSWORD`.

## Permissions flow

- Default: every OpenCode permission request (shell commands, and anything else the agent
  asks for) goes to **you**. Approve from the owner console (Once / Always / Deny), or
  from OpenCode's own permission prompt if you have the session open in the TUI. Friends
  only see "waiting for the owner".
- `gang trust on` (or the owner console toggle): friends see the pending action and
  may **Allow once** or **Deny**. "Always" stays owner-only.
- You can pause a room at any time with `gang down` (stops gateway + tunnel) or `gang stop`
  (gateway only), and disconnect friends with `gang boot <name>`.

## Limits and scale-up path

This is the simple version on purpose. Options when you need more:

1. **Multiple rooms** — the CLI processes one state dir; set `GANG_STATE_DIR` per room,
   or wrap init/invite in a small manager if you want many projects at once.
2. **Rune owner console** — the owner UI is plain DOM today. A native Rune desktop client
   could hold the owner key in the OS keychain, show notifications for permission
   requests, and control multiple gateways.
3. **Blood gateway/policy layer** — if you outgrow a single Bun process or want fast
   custom policy evaluation (per-friend rules, audit streams, token issuance), Blood is a
   natural fit. It wasn't needed for the simple v1.
4. **Dedicated sandbox** — for sharing with less-trusted friends, run a second OpenCode
   server in a container/VM with only the project mounted and the gateway in front of it,
   so even an approved shell command cannot see the rest of your home directory.
5. **Per-friend capabilities** — read-only observers, per-friend revocable tokens with
   hashed storage, per-friend prompt budgets, push notifications, an append-only audit log.
6. **Better transcript rendering** — the UI is plain-text by design (no HTML injection);
   a richer renderer would need careful escaping.

## Launch video

The launch videos live in this repo as source, not as committed media. They are built
with [HyperFrames](https://hyperframes.heygen.com): HTML + CSS + seekable GSAP timelines that
render locally to MP4, so copy, UI and lock-rule changes can be reflected by editing the
scenes and re-rendering.

| Cut | Generated output (gitignored) | Specs |
| --- | --- | --- |
| 60s hero launch film (16:9) | `video/out/hero.mp4` | 1920×1080 · 30 fps |
| 30s vertical cut (9:16) | `video/out/vertical.mp4` | 1080×1920 · 30 fps |
| 12s README loop | `video/out/loop.mp4` · `video/out/loop.gif` | 1280×720 · 30 fps / 15 fps GIF |

Reproduce or update (needs Node 22.19+, FFmpeg and Bun for the wrappers):

```sh
bun run video:check       # HyperFrames lint/runtime/layout/contrast gate
bun run video             # render the 60s hero film → video/out/hero.mp4
bun run video:all         # hero + vertical + loop MP4 + loop GIF
bun run video:snapshots   # key-frame PNG/contact sheets for visual review
```

Renders land in `video/out/`, which is gitignored — only the compositions, assets, scripts
and docs are committed. Everything is silent for now: voiceover is intentionally the last
step, once the visuals are approved. Timed narration and delivery notes are in
[`video/voiceover/script.md`](video/voiceover/script.md); scene map, update checklist and
audio integration are in [`video/README.md`](video/README.md).

## Development

```sh
bun install          # dev deps only: typescript, @types/bun
bun run typecheck
bun test             # unit + gateway tests
./gang help
```

Source layout: `src/state.ts` (room state, lock rules, tokens), `src/opencode.ts`
(OpenCode HTTP/SSE client), `src/transcript.ts` (metadata-stripping sanitizer),
`src/gateway.ts` (routes, SSE hub, rate limits), `src/gang.ts` (CLI),
`src/web/` (friend + owner pages), `test/`, and `video/` (HyperFrames launch videos).

State lives in `~/.local/state/opencode-gang/room.json` (mode 0600); logs in
`gang.log`, pid in `gang.pid`.

## License

MIT © 2026 Adithya Kozham Burath Bijoy. See [LICENSE](LICENSE).

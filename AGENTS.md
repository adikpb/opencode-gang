# opencode-gang

Bun-only TypeScript CLI + local HTTP gateway that shares one OpenCode V2 session through capability-token links. `src/` is the runtime package; `video/` is a separate HyperFrames project. User-facing command reference: `README.md`.

## Commands

```sh
bun install
bun run typecheck    # tsc --noEmit over src/ and test/
bun test             # all tests; no OpenCode server or network needed
bun test test/args.test.ts
bun test -t "lock rules"
./gang help          # or: bun run src/gang.ts <command>
```

- No build, bundle, lint, formatter, or CI config exists. Run `bun run typecheck` then `bun test` after edits. `src/web/` files are loaded directly at gateway startup (restart the gateway to pick up edits).
- Keep the runtime dependency-free (Bun APIs / Node stdlib only); dev dependencies are only `typescript` and `@types/bun`.
- Commands that contact OpenCode (`up`, `init`, `lock`, `start`, `serve`, `rollcall`, etc.) need a running OpenCode V2 server, resolved from `GANG_OPENCODE_URL`/`GANG_OPENCODE_PASSWORD`, `~/.local/state/opencode/service.json`, then saved state. For manual runs set `GANG_STATE_DIR=$(mktemp -d)` so the real room file is untouched; `up`/`init` still create or PATCH real OpenCode sessions, so use a disposable server. `GANG_DEBUG=1` prints CLI stack traces.

## Architecture

- `src/gang.ts` — arg parser, flag allow-list (`COMMAND_FLAGS`), help, and commands. Old command names (`share`, `status`, `invite`, ...) and `--friend` are hard errors, not aliases. Adding/renaming a command or flag means updating `COMMAND_FLAGS`, `printHelp()`, `README.md`, and `test/args.test.ts` (spawns the real CLI).
- `src/state.ts` — `room.json` schema (mode `0600`, atomic rename), friend tokens, and `LOCK_RULES`. `hasLock` requires an exact ruleset match including order: `serve` refuses to run if it is missing/wrong, while `up`/`start`/`lock` PATCH the lock and verify OpenCode kept it. Default state dir is `~/.local/state/opencode-gang` unless `GANG_STATE_DIR` is set. Use `secretsEqual` for token/key comparisons.
- `src/opencode.ts` — only HTTP/SSE client. Connection precedence: explicit `--server`, `GANG_OPENCODE_URL`, live `~/.local/state/opencode/service.json`, saved state, then `http://127.0.0.1:49374`; passwords come from env (`GANG_OPENCODE_PASSWORD` or `OPENCODE_PASSWORD`) or `service.json`. `0.0.0.0`/`::` are normalized to loopback. Unwraps `{data: ...}` responses; `listMessages` requests newest-first (`order=desc`).
- `src/transcript.ts` — browser sanitization boundary. `sanitizeMessages` emits only text, reasoning, tool state, compaction notes, and `metadata.gang.author`; clips sizes and strips all other OpenCode metadata. Add new message fields here + in tests first; never send raw OpenCode payloads to clients.
- `src/gateway.ts` — Bun fetch handler. Only exposes `/healthz`, whitelisted `/static/*`, `/j/<friendToken>` (+ `/api/*`), and `/o/<ownerKey>` (+ `/api/*`); never add a generic OpenCode proxy. State is reloaded per request. Friends can prompt/approve only within rate limits (20/min per friend, 32 KiB body); friend approvals are once/reject only and gated by `settings.allowFriendApprovals`; owner has once/always/reject, interrupt, settings, and friend management. The friend portal returns 409 if the session moved out of `projectDir` (owner state reports `locked: false`). `SESSION_EVENT_TYPES` + `runEventHub` keep one filtered OpenCode SSE subscription for live refresh/activity; UI also polls as fallback. New static files must be added to `STATIC_TYPES`.
- `src/web/` — unbuilt vanilla HTML/CSS/JS. Strict CSP blocks inline script/style and cross-origin connections; build DOM via `common.js` `h()`/`textContent` (never `innerHTML`) and put styles in `app.css` classes. Token paths are redacted in logs by `describePath`; keep it that way.
- Tests use `bun:test`: `args.test.ts` covers CLI parsing/help/renames via subprocesses, `unit.test.ts` covers state/lock/sanitizer/rate limiter/EventHub, `gateway.test.ts` drives the gateway with `FakeClient` and never listens on a port. Tests isolate state via temp `GANG_STATE_DIR`.

## Video

- Authoritative contract: `video/AGENTS.md` (project map in `video/README.md`). Root wrappers: `bun run video:check`, `bun run video`, `bun run video:all`, `bun run video:snapshots`.
- Requires Node 22.19+ and FFmpeg (separate from the Bun-only main package). Renders go to gitignored `video/out/` and `.hyperframes/`; commit source only.
- Three compositions: `video/index.html` (60s hero), `video/cuts/vertical/index.html` (30s), `video/cuts/loop/index.html` (12s). `video/assets/` is the source of truth; committed `cuts/*/assets/` copies are refreshed with `cd video && bun run sync:assets` (snapshot/render scripts call it automatically). Product copy/flag changes, `src/web/app.css` palette changes, and lock-rule changes must be reflected across all three cuts. Voiceover/audio is intentionally deferred.

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `adikpb/opencode-gang`, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context docs: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

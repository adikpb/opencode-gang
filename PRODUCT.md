# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Owner** — runs OpenCode locally and shares exactly one session with a small group from a browser. They approve or deny permission requests, interrupt the agent, create and revoke invites, and adjust room settings. Their console is reached through `/o/<ownerKey>`, which grants full room control.
- **Friends** — typically 2–5 people in a room, using both phones and desktops, often far away from the owner's machine. They open one invite link (`/j/<token>`), read the shared session, and send plain-text prompts into it. They never see OpenCode credentials, server config, or any other project.

## Product Purpose

Let a small group gang-prompt one OpenCode session through capability-token links, without handing anyone the OpenCode server password or access to other projects. Success means friends can follow the shared agent's work and contribute prompts from any device, while the owner stays in control of approvals, membership, spend limits, and interruption.

## Positioning

A session-scoped gateway in front of OpenCode V2. OpenCode's server auth is all-or-nothing, so `opencode-gang` holds the real credentials and exposes only an allow-listed, single-session API behind unguessable links. The lock ruleset restricts the shared session's tools; friends cannot reach any other route or session.

## Operating Context

- Runs as a local Bun HTTP gateway on the owner's machine next to the OpenCode V2 background service; an optional tunnel provides a public HTTPS URL.
- One room = one OpenCode session in one project directory. Everyone shares the same transcript, and message authors are recorded as a label via `metadata.gang.author`.
- A room is normally live for one prompt-and-approval session, then revoked. Invite links are secrets; owner and friend links are capability paths.
- Everything in the browser is served from the gateway itself under a strict CSP: no external fonts, scripts, or network requests.
- Mobile and desktop are both first-class for friends; the owner works from the same browser surface.

## Capabilities and Constraints

- Friends can read the sanitized transcript (text, reasoning, tool input/output), send prompts into the one shared session, see who is in the room, and see pending permission requests. When the owner turns on `allowFriendApprovals`, friends may answer a permission request with **Allow once** or **Deny** only.
- Owner can answer permissions with **Allow once**, **Allow always**, or **Deny**, interrupt the agent, create and revoke invites, toggle friend approvals, set the max prompt length, and send prompts.
- Runtime stays dependency-free (Bun / Node stdlib only); frontend is unbuilt static HTML/CSS/JS served by `src/gateway.ts`. `src/transcript.ts` is the sanitization boundary: never send raw OpenCode payloads to clients. Build DOM via `createElement`/`textContent` (never `innerHTML`), keep token paths out of logs (`describePath`), and never add a generic OpenCode proxy.
- Fixed limits: friend prompts rate-limited 20/min and 6000 chars by default; request bodies 32 KiB; transcript capped at 150 sanitized messages.
- `serve` refuses to run unless the exact lock ruleset is present. Session moved out of `projectDir` pauses the friend portal (409).
- UI scope is the two browser surfaces built from `src/web/` (`owner.html/js` and `friend.html/js` sharing `common.js` and `app.css`); gateway API and auth behavior stay unchanged.

## Brand Commitments

- **Pinned visual direction (owner, this session):** "I want it to mirror opencodes web ui as closely as possible. I dont mind if we lift the entire ting as is, lets prototype the different layouts for owner and friends first beofre deciding on design". Recreate the OpenCode web UI shell, palette, type, and component vocabulary as closely as possible; reuse OpenCode's own self-hosted fonts/icons locally rather than external requests.
- Product name remains **opencode-gang** (owner link label "owner console" / room language as appropriate); OpenCode's mark is the reference visual system, not a claim that this is OpenCode.
- **Layout direction (owner, this session):** Split Admin. Both roles use one OpenCode session shell with a single right-hand sidebar: the owner's Admin sidebar holds approvals, friends, settings, and room status; the friend's Room sidebar holds members and room policy. Every action appears once. The owner's composer permission card is passive; friend approvals happen only in the composer card when enabled.
- **Audience fit (owner, this session):** friends use both phones and desktops; typical room is 2–5 friends. Both widths must feel intentional.

## Evidence on Hand

- Web implementation: `src/web/owner.html`, `src/web/friend.html`, `src/web/app.css`, `src/web/common.js`, `src/web/owner.js`, `src/web/friend.js`, plus locally bundled fonts in `src/web/fonts/`.
- No testimonials, customer logos, benchmarks, or marketing claims exist; do not invent any.

## Product Principles

- **One shared session, nothing more.** Every surface should make it obvious that this room reaches one session and one project, and that permissions are the owner's call.
- **Friends are guests, not admins.** Friend UI stays calm and conversational; owner controls never leak into the friend view.
- **OpenCode is the home.** The web surfaces should feel like a native extension of the OpenCode web UI, not a separate dashboard brand.
- **Status is glanceable, not noisy.** Connection, agent activity, lock state, and pending approvals deserve quiet, precise indicators.
- **Trust through restraint.** Local assets, strict CSP, plain text, and predictable controls carry the experience.

## Resolved Decisions

- **Layout:** Split Admin chosen and built for both roles (see Layout direction above).
- **Visual system:** OpenCode mirror built with its dark/light tokens, shell, typography, and locally bundled InterVariable/OpenMono fonts under a strict CSP. The earlier custom gradients, colored pills, and card-grid dashboard were removed.

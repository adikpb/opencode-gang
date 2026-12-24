# opencode-gang launch videos

This folder turns the launch videos into **reproducible source in the repo**: HTML, CSS and
seekable GSAP timelines rendered locally to MP4 with [HyperFrames](https://hyperframes.heygen.com).
When the CLI copy, UI, lock rules or command names change, edit the matching scene and
re-render instead of re-cutting footage by hand.

## Outputs (generated locally)

`out/` is a gitignored build folder: the renders are reproducible from this source, so the
media files are **not committed**. Run the render scripts to produce:

| Output path | Cut | Specs | Use |
| --- | --- | --- | --- |
| `out/hero.mp4` | 60s hero launch film | 1920×1080 · 30 fps · H.264 | main launch video (friends + wider audience) |
| `out/vertical.mp4` | 30s vertical cut | 1080×1920 · 30 fps · H.264 | Reels / Shorts / TikTok |
| `out/loop.mp4` | 12s silent loop | 1280×720 · 30 fps · H.264 | README / website embed, looping player |
| `out/loop.gif` | 12s silent loop | 1280×720 · 15 fps · GIF | inline README preview |

All outputs are currently **silent**. Voiceover (and any music/SFX) is intentionally the last
step, once the visuals are locked — see [Voiceover (do last)](#voiceover-do-last).

## Requirements

- **Node.js 22.19+** (the HyperFrames CLI runs via `npx --yes hyperframes@0.10.69`)
- **FFmpeg** + **ffprobe** (encoding, media probing)
- **Bun** if you use the `bun run …` wrappers (or run the `npx` commands directly)
- First render downloads HyperFrames' pinned headless Chrome and caches the CLI; after
  that, renders need no network: fonts and GSAP are vendored in this folder and the
  compositions fetch nothing.

## Render, check, preview

```sh
cd video

bun run check             # HyperFrames lint + runtime + layout + contrast gate for index.html
bun run snapshot          # hero key frames   → .hyperframes/artifacts/snapshots/ (ignored)
bun run snapshot:vertical # vertical key frames
bun run snapshot:loop     # loop key frames

bun run render            # out/hero.mp4
bun run render:vertical   # out/vertical.mp4
bun run render:loop       # out/loop.mp4
bun run render:loop:gif   # out/loop.gif
bun run render:all        # all four outputs

bun run dev               # live HyperFrames preview in the browser (foreground; Ctrl+C to stop)
```

From the repo root:

```sh
bun run video:check       # same as `cd video && bun run check`
bun run video             # render the hero cut
bun run video:all         # render all four outputs
bun run video:snapshots   # hero + vertical + loop key frames
```

`hyperframes@0.10.69` is pinned in `video/package.json` so renders stay repeatable over time.
You can also call the CLI directly, e.g. `npx --yes hyperframes@0.10.69 render --quality draft -o out/test.mp4`.

> **Composition layout:** HyperFrames allows exactly one root-level `index.html` with a
> `data-composition-id`. The vertical and loop cuts are standalone full-document
> compositions inside `cuts/<name>/index.html`, so `check` stays clean while `render` can
> select them with `--composition cuts/vertical/index.html` / `--composition cuts/loop/index.html`.
> Single-file snapshot/render only serves assets inside the composition's own folder, so
> each cut carries its own `assets/` copy; the video-root `assets/` is the source of truth
> and `bun run sync:assets` (called by the render/snapshot scripts) refreshes the copies.
> Files under `compositions/` are different: HyperFrames treats them as scoped
> sub-compositions (`<template>` + `data-composition-src`) — don't put these cuts there.

## Project map

| Path | What it is |
| --- | --- |
| `index.html` | 60s, 16:9 hero film (`hero`, 1920×1080, 30 fps, 7 scenes) |
| `cuts/vertical/index.html` | 30s, 9:16 cut (`vertical`, 1080×1920, 30 fps, 6 scenes) — self-contained folder |
| `cuts/loop/index.html` | 12s, 16:9 silent loop (`loop`, 1280×720, 30 fps, 4 scenes) — self-contained folder |
| `assets/base.css` | shared visual system: OpenCode-style palette, type, terminal, room shell, Admin/Room sidebars, permission cards |
| `assets/fonts/` | InterVariable + OpenMono woff2 with their licenses (vendored, offline) |
| `assets/vendor/gsap.min.js` | GSAP 3.15.0, pinned locally (license header included) |
| `scripts/sync-assets.ts` | copies `assets/` into `cuts/vertical/assets` and `cuts/loop/assets` |
| `cuts/<name>/assets/` | synced asset copies required for standalone single-file snapshot/render |
| `voiceover/script.md` | timed narration + delivery notes for the final voice pass |
| `AGENTS.md` | short conventions for AI coding agents editing this folder |
| `out/` | rendered deliverables — generated locally, gitignored (not committed) |
| `.hyperframes/` | local render artifacts/state — ignored by git |

## How it works

- Each scene is a timed element (`class="clip"`, `data-start`, `data-duration`,
  `data-track-index`) inside the composition root (`data-composition-id`, `data-width`,
  `data-height`, `data-duration`, `data-fps`).
- One paused GSAP root timeline per composition is registered on
  `window.__timelines[compositionId]`; the renderer seeks it frame by frame. All motion is
  deterministic — no `Date.now()`, no randomness, no network calls, no CSS animations.
- The command typewriter splits the command text into per-character spans and fades them
  with a deterministic `stagger` (not a width animation), so layout checks and spacing stay
  clean.
- The thin progress line at the top of each composition is driven by the same timeline.

### Hero scene map (`index.html`, 60s)

| Time | Scene | Beat |
| --- | --- | --- |
| 0–6s | Hook | "Share one OpenCode session. Not your whole machine." + invite card vs. server password |
| 6–13s | 01 · One command | `bunx opencode-gang up --tunnel --homie alice` types out; gateway/public/invite output appears |
| 13–21s | 02 · Friend view | Alice opens the invite link into the OpenCode shell (Room sidebar), sends "Run the tests…", agent starts working, composer becomes an owner-only permission card |
| 21–36s | 03 · Owner approval | Split view: friend waits with a passive permission card; owner's Admin sidebar cursor clicks **Allow once** (~25.2s); friend sees `3 failed, 12 passed` + explanation |
| 36–45s | 04 · Locked down | `/etc/hosts` read → `Permission denied: external_directory`; lock rules card |
| 45–52s | 05 · Shut it down | `gang down` output + Admin sidebar settings card + outcome chips |
| 52–60s | End card | Wordmark, tagline, `bunx opencode-gang up`, repo/npm/MIT, capability badges |

Built-in bottom captions (6 total) carry the story without audio. The vertical cut (`30s`)
compresses the same beats into: 0–4 hook, 4–9.5 command, 9.5–15.5 friend view, 15.5–22.5
owner approval + result, 22.5–26 hard-denied + rules, 26–30 end card. The loop (`12s`) is:
0–3 command, 3–7 approval split, 7–10 hard-denied + rules, 10–12 end card.

## Keeping it up to date

- Copy and visuals are **code-drawn** in the compositions using tokens in
  `assets/base.css` that mirror `src/web/app.css` (the same `#080808`/`#161616`/`#242424`
  OpenCode palette, InterVariable + OpenMono, flat terminal/window styling, `.oc-*` room
  shell with right-hand Room/Admin sidebars, composer and permission cards).
- When the product changes, update the matching scene text/CSS in all three compositions:
  1. CLI output copy / command or flag names → hero scene 2 + 6, vertical scene 2 + 4,
     loop scene 1 + 4.
  2. Friend portal copy / layout → friend window scenes (hero 3–5, vertical 3–4, loop 2–3)
     and `assets/base.css` tokens / `.oc-*` components.
  3. Owner console copy / lock rules → owner window scenes, Admin sidebar, rule cards
     (hero 4–6, vertical 4–5, loop 2–3).
- Then run `bun run check` and the relevant `snapshot:*` commands, look at the frames,
  and run `bun run render:all`. Outputs land in gitignored `out/`; commit only the source,
  assets, scripts and docs (never the rendered media).
- If you changed `assets/base.css` (or fonts/vendor files), run `bun run sync:assets`
  before snapshotting/rendering cuts so `cuts/*/assets/` match the source of truth (the
  render/snapshot scripts also call it automatically). Commit the refreshed copies.
- Demo values are illustrative placeholders (`ses_demo7f3a91c4`, `40e2c1d9.opentunnel.xyz`,
  `/j/HAMs8eB0…`, the test failure lines). Keep them demo-shaped if copy changes.
- Known `check` warnings on `index.html` (no errors): silent film until audio is added,
  small type in the UI mockups, and HyperFrames' size/sub-composition advice for the single
  hero file. Check exits 0.

## Agent skills (optional, not required)

HyperFrames CLI may print `HyperFrames skills ... out of date or missing` on every command.
Those skills are agent-facing instructions (HTML composition rules, CLI recipes, style
guides), **not** a runtime or render dependency — ignore the nag and the videos still build.
This folder already carries the contract in `AGENTS.md` + this README. If an AI agent will
be editing compositions on your machine and you want the extra guidance, install the skills
from the pinned CLI at user level (not vendored in the repo, to avoid committing stale
copies): `npx --yes hyperframes@0.10.69 skills update`. Refresh them when you bump the
`hyperframes@0.10.69` pin. Do not add skills to the npm package (`files` whitelist already
excludes `video/`).

## Voiceover (do last)

Voice is deliberately not wired yet. When the cut is approved:

1. Use [`voiceover/script.md`](voiceover/script.md) — it has timed lines for the 60s hero
   and 30s vertical, plus delivery/recording notes. Adjust wording to the final edit.
2. Record dry narration (48 kHz / 24-bit WAV, peaks ≤ −6 dBFS, no music bed). Optional:
   a separate music/SFX bed; keep it well under the voice (−18 to −24 dB under speech).
3. Put audio files under `assets/audio/` (e.g. `voiceover-hero.wav`,
   `voiceover-vertical.wav`, `music.mp3`).
4. Add timed `<audio>` elements inside the composition root, e.g. for the hero:

   ```html
   <audio id="voiceover" src="assets/audio/voiceover-hero.wav"
          data-start="0" data-duration="60" data-volume="1"></audio>
   ```

   (Per-scene clips can use `data-start`, `data-duration`, `data-media-start`,
   `data-fade-in` / `data-fade-out`, plus `data-volume`; music/SFX go on additional
   `<audio>` elements. Re-run `check`/`snapshot` after adding them to confirm the syntax
   against the pinned HyperFrames version.)
5. Re-run `bun run check` (the `film_silent` warning should disappear), inspect a couple of
   frames, then `bun run render:all` and update the outputs.

The loop is designed to stay silent.

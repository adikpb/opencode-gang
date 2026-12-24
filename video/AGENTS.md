# opencode-gang video project

This folder is a [HyperFrames](https://hyperframes.heygen.com) video project: HTML, CSS and
seekable GSAP animations rendered to MP4 by `hyperframes`. The launch videos live in this
repo so they can be re-rendered after product/copy changes instead of drifting out of date.

- `index.html` — root composition: 60s, 16:9 hero launch film (`hero`, 1920×1080, 30 fps)
- `cuts/vertical/index.html` — self-contained 30s, 9:16 vertical cut (`vertical`, 1080×1920)
- `cuts/loop/index.html` — self-contained 12s, 16:9 silent README loop (`loop`, 1280×720)
- `assets/base.css` — shared visual system (mirrors `src/web/app.css` palette + fonts)
- `assets/fonts/` — InterVariable + OpenMono (with license files), vendored for offline deterministic renders
- `assets/vendor/gsap.min.js` — GSAP 3.15.0 (license header included)
- `scripts/sync-assets.ts` — copies `assets/` into both cut folders
- `voiceover/script.md` — timed narration script for the final voice pass
- `out/` — rendered deliverables, generated locally (gitignored; not committed)

**Layout rule:** HyperFrames allows exactly one root-level `index.html` with a
`data-composition-id`. The vertical/loop cuts therefore live in `cuts/<name>/index.html`
(not at the root, and not under `compositions/`, which is for scoped sub-compositions).
Single-file snapshot/render only serves assets inside the cut's own folder, so each cut has
its own `assets/` copy; `assets/` at the video root is the source of truth and
`bun run sync:assets` refreshes the copies (render/snapshot scripts call it).

`index.html` is the hero timeline. `cuts/vertical/index.html` and `cuts/loop/index.html`
are separate top-level-style documents rendered with `--composition cuts/<name>/index.html`.

## Rules

1. Follow HyperFrames conventions: every timed element is `class="clip"` with `data-start`
   and `data-duration`; one paused GSAP root timeline per composition is registered on
   `window.__timelines["<composition-id>"]`.
2. Keep motion deterministic — no `Date.now()`, no `Math.random()`, no network fetches, no
   CSS animations.
3. After editing any composition, run `npx --yes hyperframes@0.10.69 check` (covers
   `index.html`) and the matching `snapshot` script, look at the frames, then render.
4. When editing `assets/base.css`, run `bun run sync:assets` before snapshot/render.
5. Keep fonts, tokens and copy aligned with the current product (`src/web/app.css`, CLI
   output). The compositions mirror the OpenCode-style `.oc-*` shell, Room/Admin sidebars,
   and composer permission cards. Update all three cuts when product wording, UI or flags change.
6. Voiceover/audio is intentionally deferred to the very last step — see `README.md` and
   `voiceover/script.md`.
7. HyperFrames CLI may suggest `npx hyperframes skills update`. Those skills are optional
   agent instructions, not a build dependency; this file + `README.md` carry the contract.

## Commands

```sh
bun run check                                             # lint + runtime + layout + contrast gate (index)
bun run sync:assets                                       # refresh cut asset copies from assets/
bun run snapshot                                          # hero key frames
bun run snapshot:vertical                                 # vertical key frames (cuts/vertical)
bun run snapshot:loop                                     # loop key frames (cuts/loop)
bun run render                                            # out/hero.mp4
bun run render:vertical                                   # out/vertical.mp4
bun run render:loop                                       # out/loop.mp4
bun run render:loop:gif                                   # out/loop.gif
bun run render:all                                        # all four outputs
bun run dev                                               # live Studio preview (foreground)
```

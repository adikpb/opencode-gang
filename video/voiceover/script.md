# Voiceover script (recorded last)

Status: **not recorded, not wired.** Voice is the final phase once the visuals are approved.
These lines are timed to the current cuts (`index.html` hero 60s, `vertical.html` 30s) and
their on-screen captions. Adjust wording as the edit evolves, then record against the final
video with a count-in or click.

## Delivery notes

- Voice: calm, direct, a little playful ("I built this because my friends are far away"),
  not hyped-up ad read. Think developer explaining a tool they actually use.
- Pace: ~145–160 wpm, with real pauses at scene cuts. The totals below are approximate.
- Record dry: 48 kHz / 24-bit WAV, mono or tight stereo, peaks ≤ −6 dBFS, no music bed.
- Keep "opencode-gang" as one phrase (oh-pen-code-gang). Pronounce `bunx` as "bun-ex".
- The final mix can add a quiet synth/beat bed under the hero (−18 to −24 dB under speech);
  the vertical cut and loop can use the same bed, or voice + light whooshes only.
- Leave the 12s loop silent.

## Hero film — 60s (`video/out/hero.mp4`)

| In–out | Scene | Line to record |
| --- | --- | --- |
| 0.2–5.6s | Hook | "My friends live far away. I wanted them to gang-prompt my agent — without handing over my whole machine." |
| 6.1–12.7s | 01 · One command | "One command locks a session, opens a tunnel, and mints Alice an invite." |
| 13.2–20.6s | 02 · Friend view | "Alice opens the link. No server password. No SSH. No setup. Just this one room." |
| 21.2–27.5s | 03 · Owner approval (waiting) | "When the agent wants to run a shell command, it waits for me. Alice can't approve it." |
| 28.0–35.5s | 03 · Owner approval (approved) | "I allow it once from the Admin sidebar, and only that command runs. The tests come back — three failing — and the agent explains why." |
| 36.2–44.5s | 04 · Locked down | "Ask it to read outside the project? Hard-denied. The lock lives on the session itself — friends can't override it." |
| 45.2–51.6s | 05 · Shut it down | "Approvals stay owner-only. One command — gang down — stops the gateway and tunnel, and keeps the room." |
| 52.2–59.2s | End card | "Share one session. Not your machine. opencode-gang — open source, MIT, on GitHub and npm." |

Timing anchors: cursor click on **Allow once** lands at ~25.2s (mention the wait before it);
card disappears at ~26.0s and the result appears ~26.4–27.0s; denied card lands ~37.5s;
`gang down` lines appear 45.5–46.2s.

If a read runs long, trim adjectives rather than speeding up; there is ~1–2s of breathing
room at the end of most scenes, and the end card holds 52–60s.

## Vertical cut — 30s (`video/out/vertical.mp4`)

Faster, tighter read (~160–170 wpm). Keep every line under its window; the cuts are 3–7s.

| In–out | Scene | Line to record |
| --- | --- | --- |
| 0.1–3.8s | Hook | "Let far-away friends gang-prompt your agent. Not your machine." |
| 4.1–9.3s | 01 · One command | "One command locks a session, opens a tunnel, and invites Alice." |
| 9.6–13.0s | 02 · Friend view | "Alice opens the link. No password. No SSH." |
| 13.2–15.3s | 02 · Friend view (banner) | "Just this one room." |
| 15.7–19.4s | 03 · Owner approval (waiting) | "Shell command? It waits for me." |
| 19.7–22.3s | 03 · Owner approval (result) | "Allow once. Only that command runs." |
| 22.7–25.7s | 04 · Hard-denied | "Outside the project? Hard-denied. No override." |
| 26.1–29.6s | End card | "Share one session. Not your machine." (optional: "opencode-gang.") |

Timing anchors: cursor click **Allow once** ~18.6s; pending card clears ~19.0–19.3s and the
test result arrives ~19.8s; the denied panel + rules are on screen 23.0–25.7s.

## Mix checklist (when voice is recorded)

- [ ] VO fits without time-stretching (if not, trim lines first)
- [ ] Music/SFX bed mixed under voice, ducked while speaking
- [ ] Loudness target: around −16 LUFS integrated for web/vertical; true peak ≤ −1 dBTP
- [ ] Add `<audio>` clips in `index.html` / `vertical.html` (see `video/README.md`)
- [ ] `bun run check` passes without `film_silent`
- [ ] `bun run render:all`, spot-check voice sync at 6s, 25s, 45s, 52s
- [ ] Loop stays silent

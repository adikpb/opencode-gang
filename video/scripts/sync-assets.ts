/**
 * The vertical and loop cuts live in self-contained folders (cuts/<name>/index.html)
 * because HyperFrames' single-file snapshot/render only serves files inside the
 * composition's own folder. This copies the source-of-truth ../assets into each cut.
 *
 * Run via `bun run sync:assets`; render/snapshot scripts call it automatically.
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "assets");

for (const cut of ["vertical", "loop"]) {
  const target = join(root, "cuts", cut, "assets");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true });
  console.log(`synced assets → cuts/${cut}/assets`);
}

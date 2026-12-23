// VED (HIS v10 points 2/8): stage the opencut-core bundled fonts into the
// web app's public dir so the vite build ships them at /fonts/bundled/*.
// Runs in the studio-build stage AFTER `npm run build --workspace=opencut-core`
// (which emits packages/opencut-core/fonts via copy-assets.mjs) and BEFORE
// the web build. Dev servers run it via `npm run dev --workspace=@adsurf/web`
// predev hook equivalently (see apps/web package.json delta).
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
// Prefer the built package assets; fall back to the source tree so the web
// dev server works before the package has been built once.
import { existsSync } from "node:fs";
const built = join(root, "packages", "opencut-core", "fonts", "bundled");
const source = join(root, "packages", "opencut-core", "src", "fonts", "bundled");
const from = existsSync(built) ? built : source;
const to = join(root, "apps", "web", "public", "fonts", "bundled");

mkdirSync(to, { recursive: true });

cpSync(from, to, { recursive: true });

console.log("staged VED fonts into apps/web/public/fonts/bundled");

// Glyph atlas (HIS v13 area 1): the text renderer's atlas cache must ship
// with the web app at /fonts/font-atlas.json + /fonts/font-chunk-N.avif -
// previously only the fork carried these, so a packaged VED UI silently
// ran with no atlas.
const builtAtlas = join(root, "packages", "opencut-core", "fonts", "atlas");
const sourceAtlas = join(root, "packages", "opencut-core", "src", "fonts", "atlas");
const fromAtlas = existsSync(builtAtlas) ? builtAtlas : sourceAtlas;
const toAtlas = join(root, "apps", "web", "public", "fonts");

cpSync(fromAtlas, toAtlas, { recursive: true });

console.log("staged VED font atlas into apps/web/public/fonts");

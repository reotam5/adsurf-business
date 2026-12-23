// Package asset step (HIS v10 point 8): tsc emits only JS; the bundled
// fonts are binary package content. Copies them to <pkg>/fonts/bundled so
// the published package ships them and build-render-bundle.mjs can copy
// them into the render bundle.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));

mkdirSync(join(here, "fonts"), { recursive: true });

cpSync(join(here, "src", "fonts", "bundled"), join(here, "fonts", "bundled"), { recursive: true });

console.log("copied fonts/bundled");

// Glyph atlas (HIS v13 area 1): font-atlas.json + font-chunk-N.avif are
// binary package content too; the render bundle and the web app stage
// them from here.
cpSync(join(here, "src", "fonts", "atlas"), join(here, "fonts", "atlas"), { recursive: true });

console.log("copied fonts/atlas");

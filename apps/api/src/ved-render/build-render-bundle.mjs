// build-render-bundle.mjs - builds the headless render page bundle (HIS v9
// point 10): render.js (esbuild bundle of render-headless.ts with the
// opencut-wasm async bootstrap alias) + render.html shell. Run from anywhere:
//   node build-render-bundle.mjs <outdir>
// The integrated repo runs it in the Dockerfile's ved-render-bundle stage
// with the repo's own esbuild (workspace dependency).
import { build } from "esbuild";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const outdir = process.argv[2];
if (!outdir) { console.error("usage: node build-render-bundle.mjs <outdir>"); process.exit(1); }
mkdirSync(outdir, { recursive: true }); // Docker target does not pre-create it
const here = fileURLToPath(new URL(".", import.meta.url));

// Precise bare-specifier alias (the --alias flag concatenates subpaths and
// breaks the wrapper's own opencut-wasm/opencut_wasm_bg.js import).
const wasmAlias = {
	name: "ved-wasm-alias",
	setup(b) {
		b.onResolve({ filter: /^opencut-wasm$/ }, () => ({ path: join(here, "wasm-esm-init.ts") }));
	},
};

await build({
	entryPoints: [join(here, "render-headless.ts")],
	bundle: true,
	format: "esm",
	platform: "browser",
	target: "chrome120",
	loader: { ".wasm": "binary" },
	plugins: [wasmAlias],
	outfile: join(outdir, "render.js"),
	logLevel: "warning",
});

writeFileSync(join(outdir, "render.html"), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ved-render</title>
<style>html,body{margin:0;padding:0;background:#000}</style>
</head>
<body>
<script type="module" src="/render.js"></script>
</body>
</html>
`);
// Deterministic fonts (HIS v10 point 2): the page loads FontFaces from
// /fonts/bundled served by the loopback server - same files the web app
// serves - so measurement and rendering are metric-identical headless.
const require_ = createRequire(join(here, "render-headless.ts"));
const corePkg = dirname(require_.resolve("opencut-core/package.json"));
cpSync(join(corePkg, "fonts", "bundled"), join(outdir, "fonts", "bundled"), { recursive: true });
// Glyph atlas (HIS v13 area 1): the text renderer's atlas cache
// (/fonts/font-atlas.json + /fonts/font-chunk-N.avif) ships INSIDE the
// bundle - the headless page can never silently render with an empty
// atlas because the assets were never packaged.
cpSync(join(corePkg, "fonts", "atlas"), join(outdir, "fonts"), { recursive: true });

cpSync(join(corePkg, "LICENSE-OPENCUT"), join(outdir, "LICENSE-OPENCUT"));
console.log("render bundle written to", outdir);

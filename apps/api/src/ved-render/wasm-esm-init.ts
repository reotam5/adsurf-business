// Bundle-entry wasm bootstrap for the headless render page (build artifact
// wiring, HIS v9 point 10). The opencut-wasm package's own entry imports the
// .wasm as an ES module namespace - a webpack/vite integration esbuild has
// no equivalent for. The render bundle aliases the bare "opencut-wasm"
// specifier HERE instead: the bytes embed via esbuild's binary loader and
// instantiate asynchronously (top-level await, valid in the esm bundle),
// then the wasm-bindgen JS surface re-exports with the live instance wired
// in. Same semantics as the package entry: __wbg_set_wasm +
// __wbindgen_start, then the named function exports.
// Typecheck note: deep subpaths have no .d.ts (the package types only its
// main entry); the @ts-expect-error lines are load-bearing.
// @ts-expect-error - wasm-bindgen JS surface has no bundled .d.ts
import * as bg from "opencut-wasm/opencut_wasm_bg.js";
import wasmBytes from "opencut-wasm/opencut_wasm_bg.wasm"; // Uint8Array via the bundle's binary loader (wasm-binary.d.ts)

// TS's WebAssembly typing resolves instantiate() to the Module overload in
// some lib versions; the BufferSource overload's { instance, module } shape
// is what the browser actually returns here.
const instantiated: unknown = await WebAssembly.instantiate(wasmBytes, {
  "./opencut_wasm_bg.js": bg,
});

const instance = (instantiated as { instance: WebAssembly.Instance }).instance;

(bg as unknown as { __wbg_set_wasm: (w: WebAssembly.Exports) => void }).__wbg_set_wasm(instance.exports);

(instance.exports as { __wbindgen_start: () => void }).__wbindgen_start();

// @ts-expect-error - same surface the package entry re-exports
export * from "opencut-wasm/opencut_wasm_bg.js";

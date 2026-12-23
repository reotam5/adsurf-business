// Browser wasm bootstrap for the Vite web app (HIS visual-capture blocker).
// The opencut-wasm package entry (opencut_wasm.js) imports the .wasm as an
// ES module namespace - the webpack-style integration Vite does not
// implement ("ESM integration proposal for Wasm is not supported"), so the
// exact bare "opencut-wasm" specifier is aliased HERE from
// apps/web/vite.config.ts. Deep subpaths (the bindgen JS surface, the
// .wasm?init bytes) keep resolving to the real package files unchanged.
// Same semantics as the package entry and the render bundle's accepted
// wasm-esm-init.ts: instantiate with the bindgen JS surface as the import
// object, __wbg_set_wasm + __wbindgen_start, then re-export the named
// function surface. Vite's native ?init factory resolves to the live
// WebAssembly.Instance (vite:wasm-helper, Vite 7.3.7). Top-level await is
// valid in this ESM graph (target ES2022 / module ESNext; Vite 7 baseline).
// @ts-expect-error - wasm-bindgen JS surface has no bundled .d.ts
import * as bg from "opencut-wasm/opencut_wasm_bg.js";
// Typed by vite/client's *.wasm?init module declaration: an async factory
// resolving to the live WebAssembly.Instance.
import initWasm from "opencut-wasm/opencut_wasm_bg.wasm?init";

const instance = await initWasm({ "./opencut_wasm_bg.js": bg });

(bg as unknown as { __wbg_set_wasm: (w: WebAssembly.Exports) => void }).__wbg_set_wasm(instance.exports);

(instance.exports as { __wbindgen_start: () => void }).__wbindgen_start();

// @ts-expect-error - same surface the package entry re-exports
export * from "opencut-wasm/opencut_wasm_bg.js";

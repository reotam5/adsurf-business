// esbuild's binary loader (worker/build-render-bundle.mjs): bundled .wasm
// imports carry a Uint8Array default export. The repo's real .wasm import in
// opencut-wasm never reaches this declaration - it is excluded from the
// render bundle by the wasm-esm-init alias.
declare module "*.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}

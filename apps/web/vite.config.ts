import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { workspaceCoreVitePlugin } from "../../scripts/ved/workspace-core.mjs";

export default defineConfig({
  plugins: [workspaceCoreVitePlugin(), react()],
  resolve: {
    alias: [
      // VED wasm bootstrap (HIS visual-capture blocker): the opencut-wasm
      // package entry imports its .wasm as an ESM namespace - a webpack-only
      // integration Vite rejects - so ONLY the exact bare specifier redirects
      // to the Vite-native async bootstrap; deep subpaths resolve unchanged.
      { find: /^opencut-wasm$/, replacement: fileURLToPath(new URL("./src/editor/video-edit-wasm-init.ts", import.meta.url)) },
    ],
  },
  server: { port: 5173, host: "0.0.0.0", proxy: { "/api": process.env.VITE_API_URL ?? "http://localhost:3100", "/mcp": process.env.VITE_API_URL ?? "http://localhost:3100", "/.well-known": process.env.VITE_API_URL ?? "http://localhost:3100" } },
});

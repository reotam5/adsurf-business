import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { workspaceCoreVitePlugin } from "ved-workspace-core";

export default defineConfig({
  plugins: [workspaceCoreVitePlugin(), react()],
  resolve: {
    alias: [
      // VED wasm bootstrap (HIS visual-capture blocker): the opencut-wasm
      // package entry imports its .wasm as an ESM namespace - a webpack-only
      // integration Vite rejects - so ONLY the exact bare specifier redirects
      // to the Vite-native async bootstrap; deep subpaths resolve unchanged.
      {
        find: /^opencut-wasm$/,
        replacement: fileURLToPath(new URL("./src/editor/video-edit-wasm-init.ts", import.meta.url)),
      },
    ],
  },
  server: {
    port: 5173,
    host: "0.0.0.0",
    // Auth is served per browser origin: better-auth signs the OAuth state cookie
    // for the origin the browser used and builds redirect_uri from it, so the API
    // needs to know that origin (http://localhost:5173 or the tailnet preview).
    // Vite's proxy rewrites Host to the target by default; keep the browser's host
    // and also pass it in x-forwarded-host. See apps/api/src/auth-dev-origin.ts.
    proxy: {
      "/api": { target: process.env.VITE_API_URL ?? "http://localhost:3100", changeOrigin: false, xfwd: true },
      "/mcp": { target: process.env.VITE_API_URL ?? "http://localhost:3100", changeOrigin: false, xfwd: true },
      "/.well-known": {
        target: process.env.VITE_API_URL ?? "http://localhost:3100",
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
});

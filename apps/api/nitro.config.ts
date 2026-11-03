import { defineNitroConfig } from "nitro/config";

export default defineNitroConfig({
  modules: ["workflow/nitro"],
  compatibilityDate: "2025-11-01",
  routes: {
    "/**": { handler: "./src/nitro-entry.ts", format: "node" },
  },
});

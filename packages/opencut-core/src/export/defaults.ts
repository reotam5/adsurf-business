import type { ExportOptions } from "./index.js";

export const DEFAULT_EXPORT_OPTIONS = {
  format: "mp4",
  quality: "high",
  includeAudio: true,
} satisfies ExportOptions;

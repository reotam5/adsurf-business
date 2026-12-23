import { parseAss } from "./ass.js";
import { parseSrt } from "./srt.js";
import type { ParseSubtitleResult } from "./types.js";
export type { ParseSubtitleResult, SubtitleCue } from "./types.js";

export function parseSubtitleFile({ fileName, input }: { fileName: string; input: string }): ParseSubtitleResult {
  const extension = getFileExtension({ fileName });

  switch (extension) {
    case "srt":
      return parseSrt({ input });
    case "ass":
      return parseAss({ input });
    default:
      throw new Error("Unsupported subtitle format");
  }
}

function getFileExtension({ fileName }: { fileName: string }): string {
  const extension = fileName.split(".").pop();
  return extension?.toLowerCase() ?? "";
}

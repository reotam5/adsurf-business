// clip-element.ts - THE shared native media-clip element builder for the
// VED port (HIS v13 area 2: one builder/schema across compact node, full
// editor UI and MCP instead of handwritten shape drift).
//
// Produces the exact JSON element shape a clip.insert op carries and the
// fork's own element-utils builders produce. Lives in platform/ (not
// timeline/) so the API server and the web shell construct IDENTICAL
// payloads; browser-only additions (AudioBuffer) are layered on by
// element-utils, never invented per call site.
import { buildDefaultParamValues, getBuiltInElementParams } from "../params/registry.js";
import { ZERO_MEDIA_TIME, type MediaTime } from "./time-core.js";

export type VedClipKind = "video" | "image" | "audio";

export interface VedClipElementPayload {
  type: VedClipKind;
  mediaId: string;
  name: string;
  startTime: MediaTime;
  duration: MediaTime;
  trimStart: MediaTime;
  trimEnd: MediaTime;
  sourceDuration: MediaTime;
  params: Record<string, number | string | boolean>;
  /** video only */
  isSourceAudioEnabled?: boolean;
  /** audio only: mediaId-backed audio resolves ONLY for sourceType upload */
  sourceType?: "upload";
  hidden?: boolean;
}

/** Build the canonical media-clip element payload. startTime/duration are
 *  MediaTime ticks; sourceDuration ticks defaults to duration (a fresh,
 *  untrimmed clip). */
export function buildVedClipElement({
  kind,
  mediaId,
  name,
  startTime,
  duration,
  sourceDuration,
}: {
  kind: VedClipKind;
  mediaId: string;
  name: string;
  startTime: MediaTime;
  duration: MediaTime;
  sourceDuration?: MediaTime;
}): VedClipElementPayload {
  const base = {
    mediaId,
    name,
    startTime,
    duration,
    trimStart: ZERO_MEDIA_TIME,
    trimEnd: ZERO_MEDIA_TIME,
    sourceDuration: sourceDuration ?? duration,
    params: buildDefaultParamValues(getBuiltInElementParams({ type: kind })),
  };
  if (kind === "video") {
    return { type: "video", ...base, isSourceAudioEnabled: true, hidden: false };
  }

  if (kind === "image") {
    return { type: "image", ...base, hidden: false };
  }

  return { type: "audio", ...base, sourceType: "upload" };
}

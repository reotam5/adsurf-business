/* VED render resource bounds - SINGLE SOURCE (HIS v9 point 9, v10 points 1
 * + 10). Pure module, no DB/storage imports: the API (enqueue), the worker
 * (claim), and the headless render page (pre-render frame cap) all import
 * the same numbers and the same pure checks. */

export const VED_MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB per input asset
export const VED_MAX_OUTPUT_BYTES = 1024 * 1024 * 1024; // 1 GiB per render output (aggregate)
export const VED_MAX_DOCUMENT_SECONDS = 30 * 60; // no render over 30 minutes of timeline
export const VED_MAX_INPUT_ASSETS = 100;
export const VED_MAX_TOTAL_INPUT_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB across all inputs
export const VED_MAX_EXPORT_PIXELS = 3840 * 2160; // 4K UHD canvas/output ceiling
export const VED_MAX_RENDER_FRAMES = VED_MAX_DOCUMENT_SECONDS * 60; // duration x 60fps ceiling

// Decoded-audio memory bounds (HIS v12 area 6): disk spooling bounds
// COMPRESSED bytes only. A 2GiB compressed asset decodes to far more PCM;
// per-clip and aggregate decoded budgets bound the actual working set.
export const VED_MAX_DECODED_AUDIO_BYTES = 768 * 1024 * 1024; // per clip (PCM)
export const VED_MAX_TOTAL_DECODED_AUDIO_BYTES = 2 * 1024 * 1024 * 1024; // all clips in one render
export const VED_MAX_WSOLA_BYTES = 1024 * 1024 * 1024; // stretcher working set (in + out + mix + norm)

// Declared-font bounds (HIS arch B): owned-font acquisition/delivery enforce
// these exact numbers (host/app/ved-fonts.ts imports the worker-side twin;
// the worker's MAX_FONT_BYTES must stay equal to VED_MAX_FONT_BYTES). The
// compressed bound is enforced on the RECEIVED STREAM before buffering; the
// expansion bound is checked from the WOFF2 header's declared sfnt size
// BEFORE any registration, so registered/decompressed memory per face is
// capped too. The worker font cache holds COMPRESSED bytes per content id.
export const VED_MAX_FONT_BYTES = 16 * 1024 * 1024; // 16 MiB compressed per subset
/** Aggregate in-memory font cache in the render worker (all distinct owned
 *  subset binaries held for one job). Bounded so a document naming many
 *  fonts cannot grow the bridge cache without limit. */
export const VED_MAX_FONT_CACHE_BYTES = 128 * 1024 * 1024;
/** Per-job budget over the DECLARED EXPANDED (decompressed sfnt) bytes of
 *  every distinct font content the render touches. Stored-byte bounds alone
 *  miss compression ratio; this charges the real expansion. */
export const VED_MAX_JOB_FONT_EXPANDED_BYTES = 256 * 1024 * 1024;
export const VED_MAX_FONT_EXPANDED_BYTES = 64 * 1024 * 1024; // 64 MiB declared sfnt per subset
export const VED_MAX_FONT_STYLESHEET_BYTES = 256 * 1024; // css2 stylesheet
export const VED_MAX_FONT_SUBSETS_PER_FACE = 32; // absurd-input guard per acquire

const TICKS = 120_000; // fork storage migration v22-to-v23 + wasm media-time

export type VedBoundElement = { startTime?: unknown; duration?: unknown };

export type VedBoundTrack = { elements?: VedBoundElement[] };

// REAL shared document shape (HIS v10 point 1): scene.tracks is the fork's
// SceneTracks record {main, overlay[], audio[]}, NOT an array.
export type VedBoundSceneTracks = {
  main?: VedBoundTrack;
  overlay?: VedBoundTrack[];
  audio?: VedBoundTrack[];
};

export type VedBoundScene = { tracks?: VedBoundSceneTracks };

export function eachSceneTrack(tracks: VedBoundSceneTracks | undefined, fn: (track: VedBoundTrack) => void): void {
  if (!tracks) return;
  if (tracks.main) fn(tracks.main);
  for (const track of tracks.overlay ?? []) fn(track);
  for (const track of tracks.audio ?? []) fn(track);
}

function isValidTime(value: unknown): boolean {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0;
}

/** null = invalid timing found; otherwise the document duration in seconds. */
export function vedDocumentDurationSeconds(document: unknown): number | null {
  const scenes = (document as { scenes?: VedBoundScene[] } | null)?.scenes ?? [];
  let maxEnd = 0;
  for (const scene of scenes) {
    let invalid = false;
    eachSceneTrack(scene.tracks, (track) => {
      for (const el of track.elements ?? []) {
        if (!isValidTime(el.startTime) || !isValidTime(el.duration)) {
          invalid = true;
          return;
        }

        const end = Number(el.startTime) + Number(el.duration);
        if (end > maxEnd) maxEnd = end;
      }
    });
    if (invalid) return null;
  }

  return maxEnd / TICKS;
}

export type VedRenderBoundViolation =
  "invalid_document" | "duration_bound" | "frame_bound" | "input_bound" | "pixel_bound" | null;

function isValidDimension(value: unknown): boolean {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0;
}

/** Effective frames-per-second the RENDERER will use (HIS v11 area 6 +
 *  follow-through): the native fork FrameRate is RATIONAL
 *  ({numerator, denominator} - project/types.ts, fps/defaults.ts), and
 *  RendererManager exports at project.settings.fps. A render params override
 *  wins when present (normalizeExportParams emits rational; a legacy scalar
 *  is read as n/1). Returns null for anything non-rational/nonfinite - the
 *  caller fails closed. */
export function vedEffectiveFpsOf(document: unknown, params?: Record<string, unknown> | null): number | null {
  // Params override: an API input edge - accept a legacy scalar as n/1 (the
  // enqueue normalizes to rational before the job row is written).
  if (params?.fps != null) {
    const v = params.fps;
    if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
    return readRational(v);
  }

  // Document settings: NATIVE RATIONAL ONLY (HIS v12 area 2). A scalar
  // document fps is a foreign/unmigrated shape; validateDocument normalizes
  // it BEFORE bounds run, so a scalar here fails closed instead of reaching
  // a renderer that dereferences numerator/denominator.
  const settings = (document as { settings?: { fps?: unknown } } | null)?.settings;
  return readRational(settings?.fps);
}

function readRational(v: unknown): number | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const r = v as { numerator?: unknown; denominator?: unknown };
  const n = Number(r.numerator);
  const d = Number(r.denominator);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) return null;
  return n / d;
}

/** Document fps ceiling: also keeps ticksPerFrame = 120000/fps >= 500 ticks,
 *  so frame-time rounding can never collapse to zero (HIS v12 area 2). */
export const VED_MAX_EFFECTIVE_FPS = 240;
const MAX_FPS_COMPONENT = 1_000_000;

/** Normalize a document settings.fps to the native rational FrameRate.
 *  Returns the normalized object, or null when the value is not a usable
 *  frame rate. Legacy scalars become n/1 (integer, 1..240); rational
 *  components must be positive safe integers within bounds. */
export function normalizeVedDocumentFps(v: unknown): { numerator: number; denominator: number } | null {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v < 1 || v > VED_MAX_EFFECTIVE_FPS) return null;
    return { numerator: v, denominator: 1 };
  }

  if (typeof v === "object" && v !== null && !Array.isArray(v)) {
    const r = v as { numerator?: unknown; denominator?: unknown };
    const n = Number(r.numerator);
    const d = Number(r.denominator);
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 1 || d < 1) return null;
    if (n > MAX_FPS_COMPONENT || d > MAX_FPS_COMPONENT) return null;
    if (n / d > VED_MAX_EFFECTIVE_FPS) return null;
    return { numerator: n, denominator: d };
  }

  return null;
}

/** Pure bound check over the pinned input (document + assets + params). */
export function vedRenderBoundViolation(args: {
  document: unknown;
  assets: Array<{ sizeBytes?: unknown }>;
  params?: Record<string, unknown> | null;
}): VedRenderBoundViolation {
  // Timing: nonfinite/negative start or duration anywhere fails closed
  // (HIS v10 point 1) instead of being clamped into a pass.
  const durationSeconds = vedDocumentDurationSeconds(args.document);
  if (durationSeconds == null) return "invalid_document";
  if (durationSeconds > VED_MAX_DOCUMENT_SECONDS) return "duration_bound";

  // Output frames: duration x the EFFECTIVE fps the renderer will resolve
  // (rational override, else the document's own settings.fps - never a
  // guessed constant, HIS v11 area 6).
  const fps = vedEffectiveFpsOf(args.document, args.params);
  if (fps == null) return "invalid_document";
  if (Math.ceil(durationSeconds * fps) > VED_MAX_RENDER_FRAMES) return "frame_bound";

  // Inputs: per-asset cap AND aggregate cap; every size must be a real
  // non-negative number (an unreadable size is not a zero).
  let totalInputBytes = 0;
  for (const asset of args.assets) {
    const size = Number(asset.sizeBytes);
    if (!Number.isFinite(size) || size < 0) return "invalid_document";
    if (size > VED_MAX_MEDIA_BYTES) return "input_bound";
    totalInputBytes += size;
  }

  if (args.assets.length > VED_MAX_INPUT_ASSETS || totalInputBytes > VED_MAX_TOTAL_INPUT_BYTES) return "input_bound";

  // Pixels: canvas dims and any requested output dims must be finite
  // positive numbers before the product is compared.
  const canvas = (args.document as { settings?: { canvasSize?: { width?: unknown; height?: unknown } } } | null)
    ?.settings?.canvasSize;
  if (canvas != null && (!isValidDimension(canvas.width) || !isValidDimension(canvas.height))) {
    return "invalid_document";
  }

  if (canvas != null && Number(canvas.width) * Number(canvas.height) > VED_MAX_EXPORT_PIXELS) return "pixel_bound";
  const hasW = args.params?.width != null,
    hasH = args.params?.height != null;
  if (hasW !== hasH) return "invalid_document"; // one-sided resize is meaningless
  if (hasW && hasH) {
    if (!isValidDimension(args.params?.width) || !isValidDimension(args.params?.height)) return "invalid_document";
    if (Number(args.params?.width) * Number(args.params?.height) > VED_MAX_EXPORT_PIXELS) return "pixel_bound";
  }

  return null;
}

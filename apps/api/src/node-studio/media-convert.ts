// Byte-bound conversion contract v1. Transcoding MUST happen outside the API
// process in a separately qualified contained worker (convert-worker.py). This
// file never invokes ffmpeg, Docker, a shell, or a remote URL. It validates
// the returned bytes against the target contract and re-hashes them; the
// derivative is then probe-verified like any upload before it is stored.
import { createHash } from "node:crypto";
import type { MediaKind } from "./media-metadata.js";

export type ConvertTarget = "image-jpeg" | "image-png" | "video-mp4" | "audio-aac";

export const CONVERT_TARGETS: Record<ConvertTarget, { kind: MediaKind; contentType: string; deadlineMs: number }> = {
  "image-jpeg": { kind: "image", contentType: "image/jpeg", deadlineMs: 120_000 },
  // EXPLICIT meaning-changing conversions only: animation -> still (GIF) and
  // vector -> raster (SVG). Never an automatic normalization target; the
  // original asset is always retained and the derivative is probe-verified.
  "image-png": { kind: "image", contentType: "image/png", deadlineMs: 180_000 },
  "video-mp4": { kind: "video", contentType: "video/mp4", deadlineMs: 900_000 },
  "audio-aac": { kind: "audio", contentType: "audio/aac", deadlineMs: 180_000 },
};

export const CONVERT_LIMITS = { maxInputBytes: 512 * 1024 * 1024, maxOutputBytes: 256 * 1024 * 1024 } as const;

export class ConvertContentRejected extends Error {}

export type ContainedMediaConverter = {
  // Adapter identity supplied by reviewed server wiring, never an upload or
  // asset row (same rule as the probe adapter).
  implementation: string;
  revision: string;
  convertFile(input: {
    chunks: AsyncIterable<Buffer>;
    sha256: string;
    byteLength: number;
    kind: MediaKind;
    target: ConvertTarget;
    signal: AbortSignal;
  }): Promise<unknown>;
};

export type ConvertedMedia = {
  status: "converted";
  bytes: Buffer;
  contentType: string;
  sha256: string;
  byteLength: number;
};

export type ConvertOutcome =
  | ConvertedMedia
  | {
      status: "unavailable" | "rejected";
      reason:
        | "converter_unavailable"
        | "converter_busy"
        | "converter_infrastructure_unavailable"
        | "content_rejected"
        | "invalid_report"
        | "unknown_target";
    };

// Resource envelope, NOT user product policy: one conversion per API process.
// Same reasoning as the probe admission in media-metadata.ts.
let activeConverts = 0;
let retainedConvertBytes = 0;

export async function convertMediaBytes(
  bytes: Buffer,
  target: ConvertTarget,
  adapter?: ContainedMediaConverter,
): Promise<ConvertOutcome> {
  const spec = CONVERT_TARGETS[target];
  if (!spec) return { status: "rejected", reason: "unknown_target" };
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length < 1 || bytes.length > CONVERT_LIMITS.maxInputBytes)
    return { status: "rejected", reason: "content_rejected" };
  if (!adapter) return { status: "unavailable", reason: "converter_unavailable" };
  if (activeConverts >= 1 || retainedConvertBytes + bytes.length > CONVERT_LIMITS.maxInputBytes)
    return { status: "unavailable", reason: "converter_busy" };
  activeConverts++;
  retainedConvertBytes += bytes.length;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error("convert deadline"));
        reject(new Error("convert deadline"));
      }, spec.deadlineMs);
    });
    const work = Promise.resolve().then(() =>
      adapter.convertFile({
        chunks: (async function* () {
          for (let p = 0; p < bytes.length; p += 65536) yield bytes.subarray(p, p + 65536);
        })(),
        sha256: digest,
        byteLength: bytes.length,
        kind: spec.kind,
        target,
        signal: controller.signal,
      }),
    );
    const release = () => {
      activeConverts--;
      retainedConvertBytes -= bytes.length;
    };
    work.then(release, release);
    const raw = await Promise.race([work, timeout]);
    const m = raw as Record<string, unknown>;
    // Strict normalized report + returned bytes. The sha256/byteLength fields
    // must bind to the actual returned bytes; never trust the worker's claim.
    if (
      !m ||
      m.status !== "converted" ||
      m.target !== target ||
      m.kind !== spec.kind ||
      m.contentType !== spec.contentType ||
      typeof m.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(m.sha256) ||
      typeof m.byteLength !== "number" ||
      !Number.isSafeInteger(m.byteLength) ||
      !Buffer.isBuffer(m.bytes)
    )
      return { status: "rejected", reason: "invalid_report" };
    if (m.bytes.length !== m.byteLength || m.byteLength < 1 || m.byteLength > CONVERT_LIMITS.maxOutputBytes)
      return { status: "rejected", reason: "invalid_report" };
    if (createHash("sha256").update(m.bytes).digest("hex") !== m.sha256)
      return { status: "rejected", reason: "invalid_report" };
    return {
      status: "converted",
      bytes: m.bytes,
      contentType: m.contentType,
      sha256: m.sha256,
      byteLength: m.byteLength,
    };
  } catch (error) {
    if (error instanceof ConvertContentRejected) return { status: "rejected", reason: "content_rejected" };
    return { status: "unavailable", reason: "converter_infrastructure_unavailable" };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort(new Error("convert complete"));
  }
}

// One admission path for every stored image/video/audio asset (upload, generated
// output, derivative). SVG is only admitted on a contained-parser verdict
// (probe adapter with formatHint "svg"); no verdict means unavailable, never a
// regex pass. Bytes are never rewritten.
import {
  inspectMediaBytes,
  type ContainedMediaProbe,
  type MediaFormatHint,
  type MediaKind,
  type MediaMetadata,
} from "./media-metadata.js";
import { svgPrefilterIssue, documentProbeHint } from "./media-formats.js";

export async function inspectAssetBytes(
  bytes: Buffer,
  mime: string,
  kind: MediaKind,
  probe?: ContainedMediaProbe,
): Promise<MediaMetadata> {
  if (kind === "document") {
    const hint = documentProbeHint(mime) as MediaFormatHint | undefined;
    return inspectMediaBytes(bytes, kind, probe, hint);
  }

  if (mime !== "image/svg+xml") return inspectMediaBytes(bytes, kind, probe);
  const m = await inspectMediaBytes(bytes, "image", probe, "svg");
  if (m.status === "verified" && m.vector !== true)
    return { version: 1, status: "rejected", sha256: m.sha256, byteLength: m.byteLength, reason: "content_rejected" };
  if (m.status !== "unavailable" && svgPrefilterIssue(bytes))
    return { version: 1, status: "rejected", sha256: m.sha256, byteLength: m.byteLength, reason: "content_rejected" };
  return m;
}

// DTO `url` the editor puts in <img>/<video>. SVG must not use the signed
// storage URL (forced to an opaque attachment); it uses the sandboxed
// same-origin media route instead. Everything else keeps its signed URL.
export function previewUrlFor(
  asset: { objectKey: string; contentType: string },
  signedUrl: string,
  workflowId?: string | null,
): string {
  if (asset.contentType !== "image/svg+xml") return signedUrl;
  return `/api/studio/media/${asset.objectKey}${workflowId ? `?workflow=${workflowId}` : ""}`;
}

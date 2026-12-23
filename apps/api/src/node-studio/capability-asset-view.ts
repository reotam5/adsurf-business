import { assetMediaMetadata, type MediaAssetBinding } from "./media-metadata.js";
import { documentProviderEligibility, midiProviderEligibility, formatFor } from "./media-formats.js";
import type { CapabilityAsset } from "./capability-contract.js";
// Public, bounded facts, not probe implementation, byte hashes or provider IDs.
export function capabilityMediaFacts(asset: MediaAssetBinding & { contentType: string }): Record<string, unknown> {
  const metadata = assetMediaMetadata(asset);
  const contentType = asset.contentType;
  const eligibility =
    asset.kind === "document"
      ? { providerEligibility: documentProviderEligibility(contentType, metadata) }
      : asset.kind === "midi"
        ? { providerEligibility: midiProviderEligibility(contentType, asset.sizeBytes, metadata) }
        : {};
  if (!metadata || metadata.status !== "verified") return { status: "unavailable", ...eligibility };
  const facts: Record<string, unknown> = {
    status: "verified",
    ...eligibility,
    durationSeconds: metadata.durationSeconds,
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    hasAudio: metadata.hasAudio,
  };
  if (
    typeof metadata.width === "number" &&
    typeof metadata.height === "number" &&
    metadata.width > 0 &&
    metadata.height > 0
  ) {
    const ratio = metadata.width / metadata.height,
      pixels = metadata.width * metadata.height;
    if (Number.isFinite(ratio)) facts.aspectRatio = ratio;
    if (Number.isFinite(pixels)) facts.pixelCount = pixels;
  }

  if (metadata.fps && metadata.fps.denominator > 0) {
    const fps = metadata.fps.numerator / metadata.fps.denominator;
    if (Number.isFinite(fps)) facts.fpsValue = fps;
  }

  // The media owner may extend its verified protocol. Pass only facts actually
  // admitted by that protocol; never infer static/opaque from a missing field.
  const extra = metadata as unknown as Record<string, unknown>;
  if (typeof extra.hasAlpha === "boolean") facts.hasAlpha = extra.hasAlpha;
  if (typeof extra.pageCount === "number" && Number.isSafeInteger(extra.pageCount) && extra.pageCount > 0)
    facts.pageCount = extra.pageCount;
  const animation = extra.animation;
  if (animation && typeof animation === "object" && !Array.isArray(animation)) {
    const value = animation as Record<string, unknown>;
    if (typeof value.animated === "boolean") facts.animated = value.animated;
    if (typeof value.frameCount === "number" && Number.isSafeInteger(value.frameCount) && value.frameCount > 0)
      facts.frameCount = value.frameCount;
  }

  return facts;
}

export function publicCapabilityAsset(
  asset: MediaAssetBinding & { id: string; contentType: string },
): Omit<CapabilityAsset, "url" | "lineage"> {
  const format = formatFor(asset.contentType);
  return {
    assetId: asset.id,
    kind: asset.kind as CapabilityAsset["kind"],
    contentType: asset.contentType,
    format: format?.ext,
    sizeBytes: asset.sizeBytes,
    metadata: { ...capabilityMediaFacts(asset), ...(format?.vector ? { vector: true } : {}) },
  };
}

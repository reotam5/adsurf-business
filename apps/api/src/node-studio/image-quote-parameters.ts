import type { ImageModelDef } from "../image-models.js";

// Replacement contracts own the entire provider input. Quote from the same
// validated mapping as dispatch, never an overlay of old UI parameter slots.
// Registry field metadata identifies pricing dimensions without model IDs.
export function imageQuoteParameters(
  def: ImageModelDef,
  legacy: Record<string, unknown>,
  capabilityInput?: Record<string, unknown>,
): Record<string, unknown> | null {
  if (capabilityInput === undefined) return legacy.capabilityVersion === 2 ? null : legacy;
  const input = capabilityInput;
  const out: Record<string, unknown> = {};
  const copy = (from: string, to: string) => {
    if (Object.hasOwn(input, from)) out[to] = input[from];
  };
  copy(def.resolutionKey ?? "resolution", "resolution");
  copy(def.aspectKey ?? "aspect_ratio", "aspectRatio");
  copy(def.pricing?.qualityKey ?? "quality", "quality");
  if (def.numImages && Object.hasOwn(input, def.numImages.key)) {
    const value = input[def.numImages.key];
    // Numeric-string wire counts are explicit in some validated contracts.
    // This is a quote projection, not settings validation or default injection.
    const n =
      typeof value === "number" ? value : typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(n) || n < 1 || n < def.numImages.min || n > def.numImages.max) return null;
    out.numImages = n;
  }

  return out;
}

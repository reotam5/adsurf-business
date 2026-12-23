import { GUIDE_REGISTRY } from "./registry.js";
import type { GuideDefinition } from "./types.js";

export { GUIDE_REGISTRY, isGuideId } from "./registry.js";

export type { GuideDefinition, GuideId, GuideRenderProps } from "./registry.js";

export { getGuidePreviewOverlaySource } from "./preview-overlay.js";

export function getGuideById(guideId: string | null): GuideDefinition | null {
  if (!guideId) {
    return null;
  }

  return GUIDE_REGISTRY.find((guide) => guide.id === guideId) ?? null;
}

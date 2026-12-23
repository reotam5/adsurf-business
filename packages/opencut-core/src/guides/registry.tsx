import type { GuideDefinition } from "./types.js";
import { gridGuide } from "./definitions/grid.js";
// import { customGuide } from "./definitions/custom.js";
import { tiktokGuide, igReelsGuide, ytShortsGuide, spotlightGuide } from "./definitions/platforms.js";

export type { GuideDefinition, GuideRenderProps } from "./types.js";

export const GUIDE_REGISTRY = [
  gridGuide,
  tiktokGuide,
  igReelsGuide,
  ytShortsGuide,
  spotlightGuide,

  // todo: wire up custom guide fully, then uncomment this:
  // customGuide,
] as const satisfies readonly GuideDefinition[];

export type GuideId = (typeof GUIDE_REGISTRY)[number]["id"];

export function isGuideId(value: string): value is GuideId {
  return GUIDE_REGISTRY.some((guide) => guide.id === value);
}

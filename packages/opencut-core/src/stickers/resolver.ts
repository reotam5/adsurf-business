import { stickersRegistry } from "./registry.js";
import { parseStickerId } from "./sticker-id.js";
import { registerDefaultStickerProviders } from "./providers/index.js";
import type { StickerResolveOptions } from "./types.js";

export function resolveStickerId({
  stickerId,
  options,
}: {
  stickerId: string;
  options?: StickerResolveOptions;
}): string {
  registerDefaultStickerProviders();

  const parsedStickerId = parseStickerId({ stickerId });
  return stickersRegistry.get(parsedStickerId.providerId).resolveUrl({
    stickerId,
    options,
  });
}

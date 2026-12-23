import type { StickerProvider } from "./types.js";
import { DefinitionRegistry } from "../params/registry.js";

export class StickersRegistry extends DefinitionRegistry<string, StickerProvider> {
  constructor() {
    super("sticker provider");
  }
}

export const stickersRegistry = new StickersRegistry();

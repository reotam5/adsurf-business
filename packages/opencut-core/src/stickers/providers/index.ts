import { stickersRegistry } from "../registry.js";
import type { StickerProvider } from "../types.js";
import { flagsProvider } from "./flags.js";
import { logosProvider } from "./logos.js";
import { shapesProvider } from "./shapes.js";

const defaultProviders: StickerProvider[] = [logosProvider, flagsProvider, shapesProvider];

export function registerDefaultStickerProviders({
  providersToRegister = defaultProviders,
}: {
  providersToRegister?: StickerProvider[];
} = {}): void {
  for (const provider of providersToRegister) {
    if (stickersRegistry.has(provider.id)) {
      continue;
    }

    stickersRegistry.register({ key: provider.id, definition: provider });
  }
}

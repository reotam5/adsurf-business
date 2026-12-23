import { DefinitionRegistry } from "../params/registry.js";
import type { EffectDefinition } from "./types.js";

export class EffectsRegistry extends DefinitionRegistry<string, EffectDefinition> {
  constructor() {
    super("effect");
  }
}

export const effectsRegistry = new EffectsRegistry();

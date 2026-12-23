import { effectsRegistry } from "../registry.js";
import { blurEffectDefinition } from "./blur.js";

import { nativeStylizeEffectDefinitions } from "./native-stylize.js";

const defaultEffects = [blurEffectDefinition, ...nativeStylizeEffectDefinitions];

export function registerDefaultEffects(): void {
  for (const definition of defaultEffects) {
    if (effectsRegistry.has(definition.type)) {
      continue;
    }

    effectsRegistry.register({
      key: definition.type,
      definition,
    });
  }
}

import { generateUUID } from "../utils/id.js";
import { buildDefaultParamValues } from "../params/registry.js";
import { effectsRegistry } from "./registry.js";
import type { ParamValues } from "../params/index.js";
import type { Effect, EffectDefinition, EffectPass } from "./types.js";
import { VISUAL_ELEMENT_TYPES } from "../timeline/index.js";

export { effectsRegistry } from "./registry.js";

export { registerDefaultEffects } from "./definitions/index.js";

export function resolveEffectPasses({
  definition,
  effectParams,
  width,
  height,
}: {
  definition: EffectDefinition;
  effectParams: ParamValues;
  width: number;
  height: number;
}): EffectPass[] {
  if (definition.renderer.buildPasses) {
    return definition.renderer.buildPasses({ effectParams, width, height });
  }

  return definition.renderer.passes.map((pass) => ({
    shader: pass.shader,
    uniforms: pass.uniforms({ effectParams, width, height }),
  }));
}

export const EFFECT_TARGET_ELEMENT_TYPES = VISUAL_ELEMENT_TYPES;

export function buildDefaultEffectInstance({ effectType }: { effectType: string }): Effect {
  const definition = effectsRegistry.get(effectType);
  const params: ParamValues = buildDefaultParamValues(definition.params);

  return {
    id: generateUUID(),
    type: effectType,
    params,
    enabled: true,
  };
}

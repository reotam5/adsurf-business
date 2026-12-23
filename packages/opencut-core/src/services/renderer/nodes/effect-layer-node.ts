import type { EffectPass } from "../../../effects/types.js";
import type { ParamValues } from "../../../params/index.js";
import { BaseNode } from "./base-node.js";

export type EffectLayerNodeParams = {
  effectType: string;
  effectParams: ParamValues;
  timeOffset: number;
  duration: number;
};

export type ResolvedEffectLayerNodeState = {
  passes: EffectPass[];
};

export class EffectLayerNode extends BaseNode<EffectLayerNodeParams, ResolvedEffectLayerNodeState> {}

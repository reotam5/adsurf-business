import { BaseNode } from "./base-node.js";
import type { Effect, EffectPass } from "../../../effects/types.js";
import type { Mask } from "../../../masks/types.js";
import type { BlendMode, Transform } from "../../../rendering/index.js";
import type { RetimeConfig, VisualElement } from "../../../timeline/index.js";
import type { TransitionRenderRef } from "../../../transitions/types.js";
import type { Filter } from "../../../filters/types.js";

export interface VisualNodeParams {
  duration: number;
  timeOffset: number;
  trimStart: number;
  trimEnd: number;
  retime?: RetimeConfig;
  transform: Transform;
  animations?: VisualElement["animations"];
  opacity: number;
  blendMode?: BlendMode;
  effects?: Effect[];
  masks?: Mask[];
  /** Set by the scene builder when this element transitions with its
   *  adjacent neighbour; extends/blends the node's render window. */
  transition?: TransitionRenderRef;
  /** Separate tail role so an intermediate clip retains its incoming seam. */
  transitionOut?: TransitionRenderRef;
  filters?: Filter[];
}

export interface ResolvedVisualNodeState {
  localTime: number;
  transform: Transform;
  opacity: number;
  effectPasses: EffectPass[][];
  /** CSS filter chain applied when the source texture is rasterized
   *  (color filters/grading; NOT WASM effect passes). */
  cssFilters: string[];
  dissolve?: { pairId: string; role: "outgoing" | "incoming"; progress: number };
}

export interface ResolvedVisualSourceNodeState extends ResolvedVisualNodeState {
  source: CanvasImageSource;
  sourceWidth: number;
  sourceHeight: number;
}

export abstract class VisualNode<
  Params extends VisualNodeParams = VisualNodeParams,
  Resolved extends ResolvedVisualNodeState = ResolvedVisualNodeState,
> extends BaseNode<Params, Resolved> {}

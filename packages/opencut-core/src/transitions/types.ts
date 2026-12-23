import type { ParamDefinition, ParamValues } from "../params/index.js";
import type { MediaTime } from "../wasm/index.js";

/**
 * A transition instance lives on the element it leads INTO (transitionIn at
 * the element's head), blending it with the preceding visible element on the
 * same track across [startTime, startTime + duration].
 *
 * Handle-less model (documented author decision): the outgoing element's
 * final frame is held for the duration of the transition instead of
 * consuming source handles. No timeline math changes, works with any
 * adjacent clips. The window requires exact adjacency: the preceding
 * element's end must equal this element's startTime.
 */
export interface TransitionInstance {
  id: string;
  type: string;
  duration: MediaTime;
  params: ParamValues;
}

/** Blend multipliers for one side of the transition at a given progress.
 *  Offsets are fractions of the full canvas dimension (1 = whole width). */
export interface TransitionBlend {
  opacityMul: number;
  offsetX: number;
  offsetY: number;
  scaleMul: number;
}

export type TransitionRole = "outgoing" | "incoming";

export interface TransitionDefinition {
  type: string;
  name: string;
  keywords: string[];
  params: ParamDefinition[];
  /** Pure function of progress in [0,1]; both roles must be total. */
  blend: (args: { progress: number; params: ParamValues }) => Record<TransitionRole, TransitionBlend>;
}

export const IDENTITY_BLEND: TransitionBlend = {
  opacityMul: 1,
  offsetX: 0,
  offsetY: 0,
  scaleMul: 1,
};

/** Renderer-side annotation carried on a visual node's params. Duration is
 *  in the same integer-tick MediaTime units as element timing. */
export interface TransitionRenderRef {
  pairId?: string;
  role: TransitionRole;
  type: string;
  duration: MediaTime;
  params: ParamValues;
}

import type { ParamDefinition, ParamValues } from "../params/index.js";

/**
 * Color filter / grading layer. Author decision (grounded): the fork's WASM
 * compositor supports only the gaussian-blur WGSL shader and rejects unknown
 * shader ids, so filters do NOT ride the effect-pass path. They resolve to a
 * CSS filter chain applied when the element's source texture is rasterized
 * (2D canvas ctx.filter, supported on OffscreenCanvas in Chromium including
 * headless). Color operations commute with the geometric transform, so the
 * result matches a post-effect. Custom-shader stylize effects need an
 * opencut-wasm fork rebuild - a separate later decision.
 *
 * Filter params may be keyframed through the same animations channel shape
 * as effect params (resolved by id in resolve.ts).
 */
export interface Filter {
  id: string;
  type: string;
  params: ParamValues;
  enabled: boolean;
}

export interface FilterDefinition {
  type: string;
  name: string;
  keywords: string[];
  params: ParamDefinition[];
  /** CSS `filter` function chain for the resolved params. */
  toCssFilter: (args: { params: ParamValues }) => string;
}

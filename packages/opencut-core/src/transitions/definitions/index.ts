import type { TransitionBlend, TransitionDefinition } from "../types.js";
import { transitionsRegistry } from "../registry.js";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const blend = (opacityMul: number, offsetX = 0, offsetY = 0, scaleMul = 1): TransitionBlend => ({
  opacityMul: clamp01(opacityMul),
  offsetX,
  offsetY,
  scaleMul,
});

/** Crossfade: outgoing fades out while incoming fades in. Beginner default. */
export const crossfadeDefinition: TransitionDefinition = {
  type: "crossfade",
  name: "クロスフェード",
  keywords: ["dissolve", "fade", "crossfade", "default"],
  params: [],
  blend: ({ progress: t }) => ({
    outgoing: blend(1 - t),
    incoming: blend(t),
  }),
};

/** Fade through black: outgoing fades out in the first half, incoming fades
 *  in over the second half. */
export const fadeBlackDefinition: TransitionDefinition = {
  type: "fade-black",
  name: "暗転",
  keywords: ["dip", "black", "fade"],
  params: [
    {
      key: "color",
      label: "色",
      type: "select",
      default: "black",
      options: [
        { value: "black", label: "黒" },
        { value: "white", label: "白" },
      ],
    },
  ],
  // Color fill is applied by the renderer between the two layers; the blend
  // only carries opacities. (White variant rides the same opacities.)
  blend: ({ progress: t }) => ({
    outgoing: blend(1 - 2 * t),
    incoming: blend(2 * t - 1),
  }),
};

/** Slide: both layers translate across the seam. Direction is the travel
 *  direction of the outgoing clip. */
export const slideDefinition: TransitionDefinition = {
  type: "slide",
  name: "スライド",
  keywords: ["slide", "push", "move"],
  params: [
    {
      key: "direction",
      label: "方向",
      type: "select",
      default: "left",
      options: [
        { value: "left", label: "左" },
        { value: "right", label: "右" },
        { value: "up", label: "上" },
        { value: "down", label: "下" },
      ],
    },
  ],
  blend: ({ progress: t, params }) => {
    const direction = String(params.direction ?? "left");
    const signX = direction === "left" ? -1 : direction === "right" ? 1 : 0;
    const signY = direction === "up" ? -1 : direction === "down" ? 1 : 0;
    return {
      outgoing: blend(1, signX * t, signY * t),
      incoming: blend(1, -signX * (1 - t), -signY * (1 - t)),
    };
  },
};

/** Zoom: "in" grows the incoming clip from 1.3x with a fade; "out" grows the
 *  outgoing clip to 1.3x while the incoming fades in beneath it. */
export const zoomDefinition: TransitionDefinition = {
  type: "zoom",
  name: "ズーム",
  keywords: ["zoom", "scale", "punch"],
  params: [
    {
      key: "mode",
      label: "モード",
      type: "select",
      default: "in",
      options: [
        { value: "in", label: "ズームイン" },
        { value: "out", label: "ズームアウト" },
      ],
    },
  ],
  blend: ({ progress: t, params }) => {
    const mode = String(params.mode ?? "in");
    if (mode === "out") {
      return {
        outgoing: blend(1 - t, 0, 0, 1 + 0.3 * t),
        incoming: blend(t),
      };
    }

    return {
      outgoing: blend(1 - t),
      incoming: blend(t, 0, 0, 1.3 - 0.3 * t),
    };
  },
};

const defaultTransitions = [crossfadeDefinition, fadeBlackDefinition, slideDefinition, zoomDefinition];

export function registerDefaultTransitions(): void {
  for (const definition of defaultTransitions) {
    if (transitionsRegistry.has(definition.type)) {
      continue;
    }

    transitionsRegistry.register({
      key: definition.type,
      definition,
    });
  }
}

import { filtersRegistry } from "../registry.js";
import type { FilterDefinition } from "../types.js";

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" ? v : Number.parseFloat(String(v)) || fallback;

/** Intensity-scaled adjustment filter. amount 0..100 maps to a neutral..full
 *  application of the named CSS function between its unit bounds. */
function scaled(fn: (t: number) => string): (args: { params: Record<string, unknown> }) => string {
  return ({ params }) => {
    const intensity = Math.min(100, Math.max(0, num(params.intensity, 100)));
    return fn(intensity / 100);
  };
}

const brightnessDef: FilterDefinition = {
  type: "brightness",
  name: "明るさ",
  keywords: ["bright", "exposure", "light"],
  params: [{ key: "amount", label: "適用量", type: "number", default: 100, min: 0, max: 200, step: 1 }],
  toCssFilter: ({ params }) => `brightness(${num(params.amount, 100) / 100})`,
};

const contrastDef: FilterDefinition = {
  type: "contrast",
  name: "コントラスト",
  keywords: ["contrast", "punch"],
  params: [{ key: "amount", label: "適用量", type: "number", default: 100, min: 0, max: 200, step: 1 }],
  toCssFilter: ({ params }) => `contrast(${num(params.amount, 100) / 100})`,
};

const saturationDef: FilterDefinition = {
  type: "saturation",
  name: "彩度",
  keywords: ["saturation", "vivid", "color"],
  params: [{ key: "amount", label: "適用量", type: "number", default: 100, min: 0, max: 200, step: 1 }],
  toCssFilter: ({ params }) => `saturate(${num(params.amount, 100) / 100})`,
};

const grayscaleDef: FilterDefinition = {
  type: "grayscale",
  name: "グレースケール",
  keywords: ["mono", "black and white", "bw"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled((t) => `grayscale(${t})`),
};

const sepiaDef: FilterDefinition = {
  type: "sepia",
  name: "セピア",
  keywords: ["sepia", "vintage", "old"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled((t) => `sepia(${t})`),
};

const hueRotateDef: FilterDefinition = {
  type: "hue-rotate",
  name: "色相回転",
  keywords: ["hue", "color shift"],
  params: [{ key: "degrees", label: "角度", type: "number", default: 0, min: -180, max: 180, step: 1 }],
  toCssFilter: ({ params }) => `hue-rotate(${num(params.degrees, 0)}deg)`,
};

const invertDef: FilterDefinition = {
  type: "invert",
  name: "反転",
  keywords: ["invert", "negative"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled((t) => `invert(${t})`),
};

// Composite looks (grading presets) - single definitions, chained functions.
const warmDef: FilterDefinition = {
  type: "look-warm",
  name: "暖色",
  keywords: ["warm", "golden", "look"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled((t) => `sepia(${0.35 * t}) saturate(${1 + 0.25 * t}) hue-rotate(${-10 * t}deg)`),
};

const coolDef: FilterDefinition = {
  type: "look-cool",
  name: "寒色",
  keywords: ["cool", "blue", "look"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled((t) => `saturate(${1 + 0.1 * t}) hue-rotate(${15 * t}deg) brightness(${1 + 0.03 * t})`),
};

const filmDef: FilterDefinition = {
  type: "look-film",
  name: "フィルム",
  keywords: ["film", "cinematic", "faded", "look"],
  params: [{ key: "intensity", label: "強度", type: "number", default: 100, min: 0, max: 100, step: 1 }],
  toCssFilter: scaled(
    (t) => `contrast(${1 - 0.12 * t}) brightness(${1 + 0.06 * t}) saturate(${1 - 0.18 * t}) sepia(${0.18 * t})`,
  ),
};

const defaultFilters = [
  brightnessDef,
  contrastDef,
  saturationDef,
  grayscaleDef,
  sepiaDef,
  hueRotateDef,
  invertDef,
  warmDef,
  coolDef,
  filmDef,
];

export function registerDefaultFilters(): void {
  for (const definition of defaultFilters) {
    if (filtersRegistry.has(definition.type)) {
      continue;
    }

    filtersRegistry.register({ key: definition.type, definition });
  }
}

// Stylize effect definitions beyond blur, executed by the native opencut-wasm
// fork (WGSL in stylize.wgsl). Each effect is one pass with an
// "amount"-style intensity so it keyframes like blur's `intensity`.

import type { EffectDefinition, EffectPass } from "../types.js";

type Num = { key: string; label: string; def: number; min: number; max: number; step: number };

interface Stylize {
  type: string;
  name: string;
  keywords: string[];
  params: Num[];
  /** Map effect params (+ surface size) to the pass uniforms. */
  uniforms: (p: Record<string, number>, w: number, h: number) => Record<string, number | number[]>;
}

const asNum = (v: unknown, d: number): number => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : d;
};

export const STYLIZE_EFFECTS: Stylize[] = [
  {
    type: "pixelate",
    name: "モザイク",
    keywords: ["pixel", "mosaic", "8bit"],
    params: [{ key: "size", label: "ブロックサイズ", def: 12, min: 1, max: 100, step: 1 }],
    uniforms: (p) => ({ u_block: Math.max(1, p.size) }),
  },
  {
    type: "vignette",
    name: "ビネット",
    keywords: ["vignette", "dark edges", "cinematic"],
    params: [
      { key: "amount", label: "適用量", def: 60, min: 0, max: 100, step: 1 },
      { key: "softness", label: "柔らかさ", def: 50, min: 1, max: 100, step: 1 },
    ],
    uniforms: (p) => ({ u_amount: p.amount / 100, u_soft: p.softness / 100 }),
  },
  {
    type: "chromatic-aberration",
    name: "色収差",
    keywords: ["rgb split", "chromatic", "lens"],
    params: [{ key: "amount", label: "適用量", def: 20, min: 0, max: 100, step: 1 }],
    uniforms: (p) => ({ u_off: p.amount / 1000 }),
  },
  {
    type: "glitch",
    name: "RGBグリッチ",
    keywords: ["glitch", "digital", "distort"],
    params: [
      { key: "amount", label: "適用量", def: 40, min: 0, max: 100, step: 1 },
      { key: "seed", label: "シード", def: 1, min: 0, max: 1000, step: 1 },
    ],
    uniforms: (p) => ({ u_amt: p.amount / 100, u_seed: p.seed }),
  },
  {
    type: "film-grain",
    name: "フィルム粒子",
    keywords: ["grain", "noise", "film"],
    params: [
      { key: "amount", label: "適用量", def: 30, min: 0, max: 100, step: 1 },
      { key: "seed", label: "シード", def: 1, min: 0, max: 1000, step: 1 },
    ],
    uniforms: (p) => ({ u_amt: p.amount / 100, u_seed: p.seed }),
  },
  {
    type: "sharpen",
    name: "シャープ",
    keywords: ["sharpen", "crisp", "detail"],
    params: [{ key: "amount", label: "適用量", def: 50, min: 0, max: 100, step: 1 }],
    uniforms: (p) => ({ u_amt: p.amount / 100 }),
  },
  {
    type: "posterize",
    name: "ポスタリゼーション",
    keywords: ["posterize", "poster", "levels"],
    params: [{ key: "levels", label: "階調数", def: 5, min: 2, max: 32, step: 1 }],
    uniforms: (p) => ({ u_levels: Math.max(2, Math.round(p.levels)) }),
  },
  {
    type: "duotone",
    name: "デュオトーン",
    keywords: ["duotone", "two tone", "gradient map"],
    params: [
      { key: "amount", label: "適用量", def: 100, min: 0, max: 100, step: 1 },
      { key: "hue", label: "色相", def: 220, min: 0, max: 360, step: 1 },
    ],
    uniforms: (p) => ({ u_amt: p.amount / 100, u_hue: (((p.hue % 360) + 360) % 360) / 360 }),
  },
  {
    type: "emboss",
    name: "エンボス",
    keywords: ["emboss", "relief", "3d"],
    params: [{ key: "amount", label: "適用量", def: 60, min: 0, max: 100, step: 1 }],
    uniforms: (p) => ({ u_amt: p.amount / 100 }),
  },
  {
    type: "edge-detect",
    name: "輪郭検出",
    keywords: ["edge", "outline", "sketch"],
    params: [{ key: "amount", label: "適用量", def: 80, min: 0, max: 100, step: 1 }],
    uniforms: (p) => ({ u_amt: p.amount / 100 }),
  },
  {
    type: "mirror",
    name: "ミラー",
    keywords: ["mirror", "kaleidoscope", "flip"],
    params: [{ key: "axis", label: "軸（0: 水平、1: 垂直、2: 両方）", def: 0, min: 0, max: 2, step: 1 }],
    uniforms: (p) => ({ u_axis: Math.round(Math.min(2, Math.max(0, p.axis))) }),
  },
  {
    type: "scanlines",
    name: "走査線",
    keywords: ["scanlines", "crt", "retro"],
    params: [
      { key: "amount", label: "適用量", def: 40, min: 0, max: 100, step: 1 },
      { key: "density", label: "線の太さ", def: 3, min: 1, max: 20, step: 1 },
    ],
    uniforms: (p) => ({ u_amt: p.amount / 100, u_size: Math.max(1, p.density) }),
  },
  {
    type: "glow",
    name: "グロー",
    keywords: ["glow", "bloom", "dreamy"],
    params: [
      { key: "amount", label: "適用量", def: 50, min: 0, max: 100, step: 1 },
      { key: "radius", label: "半径", def: 12, min: 1, max: 60, step: 1 },
    ],
    uniforms: (p, w, h) => ({ u_amt: p.amount / 100, u_rad: p.radius * (Math.max(w, h) / 1920) }),
  },
];

function toDefinition(s: Stylize, idOf: (type: string) => string): EffectDefinition {
  const defaults = Object.fromEntries(s.params.map((p) => [p.key, p.def]));
  const values = (effectParams: Record<string, unknown>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const p of s.params)
      out[p.key] = Math.min(p.max, Math.max(p.min, asNum(effectParams[p.key], defaults[p.key])));
    return out;
  };
  const build = ({
    effectParams,
    width,
    height,
  }: {
    effectParams: Record<string, unknown>;
    width: number;
    height: number;
  }): EffectPass[] => [{ shader: idOf(s.type), uniforms: s.uniforms(values(effectParams), width, height) }];
  return {
    type: s.type,
    name: s.name,
    keywords: s.keywords,
    params: s.params.map((p) => ({
      key: p.key,
      label: p.label,
      type: "number" as const,
      default: p.def,
      min: p.min,
      max: p.max,
      step: p.step,
    })),
    renderer: {
      passes: [
        {
          shader: idOf(s.type),
          uniforms: ({ effectParams, width, height }) => s.uniforms(values(effectParams), width, height),
        },
      ],
      buildPasses: build,
    },
  };
}

/** Plain shader ids ("pixelate", ...) registered by the patched opencut-wasm
 *  effects pipeline (rust/crates/effects/src/pipeline.rs STYLIZE_SHADERS).
 *  Uniform names and counts match that table exactly. No TS runner. */
export const nativeStylizeEffectDefinitions: EffectDefinition[] = STYLIZE_EFFECTS.map((s) => toDefinition(s, (t) => t));

import type { FreeformPathPoint } from "../masks/freeform/path.js";
// Shared mask parameter admission. Definitions are the UI's own metadata.
import { getMaskDefinition, registerDefaultMasks } from "../masks/index.js";
import type { MaskType } from "../masks/types.js";
import { parseColorToLinearRgba } from "../params/index.js";

export type MaskParamPatch = Record<string, number | string | boolean | FreeformPathPoint[]>;

// Resource bounds for external path input. Native points are normalized local
// coordinates/handles, never executable SVG or a serialized path string.
export const MAX_FREEFORM_POINTS = 512;
export const MAX_FREEFORM_COORDINATE = 1_000_000;

export function validateMaskParamPatch(maskType: MaskType, patch: unknown, current?: unknown): MaskParamPatch {
  registerDefaultMasks();
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("マスクの設定が不正です。");
  const definition = getMaskDefinition(maskType);
  const result: MaskParamPatch = {};
  for (const [key, value] of Object.entries(patch)) {
    if (maskType === "freeform" && key === "path") {
      if (!Array.isArray(value) || value.length > MAX_FREEFORM_POINTS) throw new Error("Invalid freeform point count");
      const ids = new Set<string>();
      result.path = value.map((point) => {
        if (!point || typeof point !== "object" || Array.isArray(point)) throw new Error("Invalid freeform point");
        const keys = ["id", "x", "y", "inX", "inY", "outX", "outY"];
        if (Object.keys(point).length !== keys.length || Object.keys(point).some((k) => !keys.includes(k)))
          throw new Error("Invalid freeform point fields");
        if (typeof point.id !== "string" || !point.id || point.id.length > 128 || ids.has(point.id))
          throw new Error("Invalid or duplicate freeform point ID");
        ids.add(point.id);
        for (const k of keys.slice(1))
          if (
            typeof point[k] !== "number" ||
            !Number.isFinite(point[k]) ||
            Math.abs(point[k]) > MAX_FREEFORM_COORDINATE
          )
            throw new Error("Invalid freeform coordinate");
        return {
          id: point.id,
          x: point.x,
          y: point.y,
          inX: point.inX,
          inY: point.inY,
          outX: point.outX,
          outY: point.outY,
        };
      });
      continue;
    }

    if (maskType === "freeform" && key === "closed") {
      if (typeof value !== "boolean") throw new Error("Invalid freeform closed state");
      result.closed = value;
      continue;
    }

    const param = definition.params.find((entry) => entry.key === key);
    if (!param || key === "__proto__" || key === "constructor" || key === "prototype")
      throw new Error(`未対応のマスク設定: ${key}`);
    if (param.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value))
        throw new Error(`${key}: 有限の数値を指定してください。`);
      const displayValue = value * (param.displayMultiplier ?? 1);
      if (displayValue < param.min || (param.max !== undefined && displayValue > param.max))
        throw new Error(`${key}: 許容範囲外です。`);
    } else if (param.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`${key}: 真偽値を指定してください。`);
    } else {
      if (typeof value !== "string" || value.length > 20000) throw new Error(`${key}: 文字列が不正です。`);
      if (param.type === "select" && !param.options.some((option) => option.value === value))
        throw new Error(`${key}: 選択肢が不正です。`);
      if (param.type === "color" && !parseColorToLinearRgba({ color: value }))
        throw new Error(`${key}: 色が不正です。`);
    }

    result[key] = value as number | string | boolean;
  }

  if (maskType === "freeform") {
    const previous = (current ?? {}) as { path?: FreeformPathPoint[]; closed?: boolean };
    const points = (result.path ?? previous.path ?? []) as FreeformPathPoint[];
    if ((result.closed ?? previous.closed ?? false) && points.length < 3)
      throw new Error("Closed freeform paths require at least three points");
  }

  return result;
}

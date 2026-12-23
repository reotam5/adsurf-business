// Native no-media graphic admission shared by UI reducer commands and MCP.
import { getGraphicDefinition } from "../graphics/index.js";
import { buildDefaultParamValues, getBuiltInElementParams } from "../params/registry.js";
import { parseColorToLinearRgba, type ParamValues } from "../params/index.js";

export function buildGraphicParams(definitionId: string, patch: unknown): ParamValues {
  const definition = getGraphicDefinition({ definitionId }); // native registry rejects unknown IDs
  const definitions = [...getBuiltInElementParams({ type: "graphic" }), ...definition.params];
  if (patch !== undefined && (!patch || typeof patch !== "object" || Array.isArray(patch)))
    throw new Error("Graphic params must be an object");
  const result = buildDefaultParamValues(definitions);
  for (const [key, value] of Object.entries(patch ?? {})) {
    const param = definitions.find((item) => item.key === key);
    if (!param || ["__proto__", "prototype", "constructor"].includes(key))
      throw new Error(`Unknown graphic parameter: ${key}`);
    if (param.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid graphic number: ${key}`);
      const displayed = value * (param.displayMultiplier ?? 1);
      if (displayed < param.min || (param.max !== undefined && displayed > param.max))
        throw new Error(`Graphic parameter out of range: ${key}`);
    } else if (param.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`Invalid graphic boolean: ${key}`);
    } else {
      if (typeof value !== "string" || value.length > 20000) throw new Error(`Invalid graphic string: ${key}`);
      if (param.type === "color" && !parseColorToLinearRgba({ color: value }))
        throw new Error(`Invalid graphic color: ${key}`);
      if (param.type === "select" && !param.options.some((option) => option.value === value))
        throw new Error(`Invalid graphic selection: ${key}`);
    }

    result[key] = value as number | string | boolean;
  }

  return result;
}

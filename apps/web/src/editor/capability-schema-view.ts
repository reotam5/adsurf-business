import type { ContractSchema } from "../lib/capability-contract";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    record(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );

/** Collapse duplicate anyOf branches for presentation only. Original schema,
 * defaults, validation and stored values are never rewritten. oneOf duplicate
 * branches are deliberately not equivalent: their exclusivity must remain. */
export function capabilityPresentationSchema(schema: ContractSchema): ContractSchema {
  if (!record(schema) || !Array.isArray(schema.anyOf) || schema.anyOf.length < 2) return schema;
  // A declared string with const/pattern alternatives is still one text
  // value, not a choice of input methods. Keep its saved value in a text box.
  // The source schema stays authoritative; this view performs no validation.
  const stringKeys = [
    "type",
    "const",
    "pattern",
    "minLength",
    "maxLength",
    "format",
    "title",
    "description",
    "default",
  ];
  if (
    schema.type === "string" &&
    schema.anyOf.every(
      (branch) =>
        record(branch) &&
        Object.keys(branch).every((key) => stringKeys.includes(key)) &&
        (branch.type === undefined || branch.type === "string") &&
        (!Object.hasOwn(branch, "const") || typeof branch.const === "string"),
    )
  ) {
    const view = { ...schema };
    delete view.anyOf;
    return view as ContractSchema;
  }

  // Numeric const/range alternatives describe one scalar, not input methods.
  // Preserve the original schema and all saved values; this only chooses the
  // existing number editor. Mixed kinds and exclusive oneOf stay untouched.
  const numericKeys = [
    "type",
    "const",
    "enum",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "title",
    "description",
    "default",
  ];
  const pureNumericWrapper =
    schema.type === undefined &&
    Object.keys(schema).every((key) => ["anyOf", "title", "description"].includes(key)) &&
    schema.anyOf.every((branch) => record(branch) && (branch.type === "number" || branch.type === "integer"));
  if (
    (schema.type === "number" || schema.type === "integer" || pureNumericWrapper) &&
    schema.anyOf.every(
      (branch) =>
        record(branch) &&
        Object.keys(branch).every((key) => numericKeys.includes(key)) &&
        (branch.type === undefined || branch.type === "number" || branch.type === "integer") &&
        (!Object.hasOwn(branch, "const") || typeof branch.const === "number") &&
        (!Object.hasOwn(branch, "enum") ||
          (Array.isArray(branch.enum) && branch.enum.every((v) => typeof v === "number"))),
    )
  ) {
    const view: Record<string, unknown> = {
      ...schema,
      type:
        schema.type ??
        (schema.anyOf.every((branch) => record(branch) && branch.type === "integer") ? "integer" : "number"),
    };
    delete view.anyOf;
    return view as ContractSchema;
  }

  // Enum-only scalar alternatives share one menu. Keep constraints and
  // heterogeneous/structured alternatives intact, including exclusive oneOf.
  const annotations = ["anyOf", "title", "description"];
  const enumKeys = ["enum", "type", "title", "description", "default"];
  if (
    Object.keys(schema).every((key) => annotations.includes(key)) &&
    schema.anyOf.every(
      (branch) =>
        record(branch) &&
        Object.keys(branch).every((key) => enumKeys.includes(key)) &&
        Array.isArray(branch.enum) &&
        branch.enum.length > 0 &&
        branch.enum.every((v) => ["string", "number", "boolean"].includes(typeof v)),
    )
  ) {
    const values = schema.anyOf.flatMap((branch) => (branch as Record<string, unknown>).enum as unknown[]);
    const kind = typeof values[0];
    if (
      values.every((v) => typeof v === kind) &&
      schema.anyOf.every(
        (branch) =>
          !record(branch) ||
          branch.type === undefined ||
          branch.type === kind ||
          (branch.type === "integer" && kind === "number" && values.every((v) => Number.isInteger(v))),
      )
    ) {
      const merged: Record<string, unknown> = {
        ...schema,
        type: kind,
        enum: [...new Map(values.map((v) => [JSON.stringify(v), v])).values()],
      };
      delete merged.anyOf;
      return merged as ContractSchema;
    }
  }

  const first = schema.anyOf[0];
  if (!record(first) || !schema.anyOf.every((branch) => stable(branch) === stable(first))) return schema;
  // Only flatten a pure anyOf wrapper. Sibling constraints need composition,
  // not object spread that could replace one constraint with another.
  if (Object.keys(schema).some((key) => !["anyOf", "title", "description"].includes(key))) return schema;
  return {
    ...first,
    ...(typeof schema.title === "string" ? { title: schema.title } : {}),
    ...(typeof schema.description === "string" ? { description: schema.description } : {}),
  };
}

/** Presentation only: use the exact selected mode's declared field, rather
 * than the catalogue-wide union of alternative endpoint shapes. Ambiguous
 * or absent mode declarations preserve the existing field schema. */
export function capabilityModeFieldSchema(
  root: ContractSchema | undefined,
  mode: string,
  group: "settings" | "roles",
  key: string,
  fallback: ContractSchema,
): ContractSchema {
  if (!record(root) || !Array.isArray(root.anyOf)) return fallback;
  const branches = root.anyOf.filter((branch) => {
    if (!record(branch) || !record(branch.properties) || !record(branch.properties.mode)) return false;
    const m = branch.properties.mode;
    return m.const === mode || (Array.isArray(m.enum) && m.enum.length === 1 && m.enum[0] === mode);
  });
  if (branches.length !== 1) return fallback;
  const branch = branches[0];
  if (!record(branch) || !record(branch.properties)) return fallback;
  const collection = branch.properties[group];
  if (!record(collection) || !record(collection.properties) || !Object.hasOwn(collection.properties, key))
    return fallback;
  return collection.properties[key] as ContractSchema;
}

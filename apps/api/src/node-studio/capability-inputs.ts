import type { CapabilityAsset, CapabilityContext } from "./capability-contract.js";

export type StoredCapabilityAssetReference = { $asset: string };

export type StoredCapabilityValueReference = { $result: { runId: string; name: string; index: number } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const forbidden = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "assetId",
  "lineage",
  "metadata",
  "contentType",
  "sizeBytes",
]);

const marker = (v: Record<string, unknown>, key: string) => Object.hasOwn(v, key);

// Bounded parsing only. $asset and $result are opaque references, never an
// uploaded URL, caller-supplied probe report, producer ID or provider task ID.
export function inspectStoredCapabilityInputs(input: unknown): {
  assetIds: string[];
  resultRefs: StoredCapabilityValueReference["$result"][];
} {
  const assetIds = new Set<string>();
  const resultRefs: StoredCapabilityValueReference["$result"][] = [];
  let nodes = 0;
  function visit(value: unknown, depth: number): void {
    if (++nodes > 5000 || depth > 16) throw new Error("Structured input is too large/deep");
    if (value === null || typeof value === "boolean") return;
    if (typeof value === "string") {
      if (value.length > 20480) throw new Error("Structured string is too long");
      return;
    }

    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("Structured number is not finite");
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    if (!plain(value)) throw new Error("Structured input must be JSON");
    if (marker(value, "$asset")) {
      if (Object.keys(value).length !== 1 || typeof value.$asset !== "string" || !UUID.test(value.$asset))
        throw new Error("Invalid structured asset reference");
      assetIds.add(value.$asset);
      return;
    }

    if (marker(value, "$result")) {
      const ref = value.$result;
      if (
        Object.keys(value).length !== 1 ||
        !plain(ref) ||
        Object.keys(ref).sort().join(",") !== "index,name,runId" ||
        typeof ref.runId !== "string" ||
        !UUID.test(ref.runId) ||
        typeof ref.name !== "string" ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(ref.name) ||
        typeof ref.index !== "number" ||
        !Number.isSafeInteger(ref.index) ||
        ref.index < 0 ||
        ref.index > 1000
      )
        throw new Error("Invalid structured result reference");
      resultRefs.push({ runId: ref.runId, name: ref.name, index: ref.index });
      return;
    }

    for (const [key, item] of Object.entries(value)) {
      if (forbidden.has(key) || key.startsWith("$")) throw new Error(`Reserved structured field: ${key}`);
      visit(item, depth + 1);
    }
  }

  if (input === undefined) return { assetIds: [], resultRefs: [] };
  if (!plain(input) || Object.values(input).some((v) => !Array.isArray(v)))
    throw new Error("Structured inputs must be role arrays");
  visit(input, 0);
  return { assetIds: [...assetIds], resultRefs };
}

export async function resolveStoredCapabilityInputs(
  input: unknown,
  loaders: {
    // Must enforce ownership, immutable bytes and current generated provenance.
    // Execution additionally rechecks all returned rows under admission locks.
    asset: (id: string) => Promise<CapabilityAsset>;
    // Must load an exact selected successful run/result, not latest or caller ID.
    result?: (ref: StoredCapabilityValueReference["$result"]) => Promise<unknown>;
  },
): Promise<Record<string, readonly unknown[]>> {
  inspectStoredCapabilityInputs(input);
  async function resolve(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map(resolve));
    if (!plain(value)) return value;
    if (marker(value, "$asset")) return loaders.asset(value.$asset as string);
    if (marker(value, "$result")) {
      if (!loaders.result) throw new Error("Registered result storage is not available for this capability");
      return loaders.result(value.$result as StoredCapabilityValueReference["$result"]);
    }

    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = await resolve(item);
    return result;
  }

  return (await resolve(input ?? {})) as Record<string, readonly unknown[]>;
}

// V2 values live in a separate explicit namespace. Legacy parameter values are
// retained by graph saves; this parser never migrates, strips or coerces them.
export function parseCapabilityParameters(
  parameters: Record<string, unknown>,
): Pick<CapabilityContext, "mode" | "settings"> {
  if (parameters.capabilityVersion !== 2)
    throw new Error("Capability version 2 is required; review and migrate this node's settings");
  if (typeof parameters.capabilityMode !== "string" || !parameters.capabilityMode)
    throw new Error("Select a capability mode");
  if (!plain(parameters.capabilitySettings)) throw new Error("Capability settings must be an object");
  inspectStoredCapabilityInputs(parameters.capabilityInputs);
  // Settings are plain reviewed values, never a second unvalidated reference
  // namespace. Assets/results belong in role arrays with authoritative loaders.
  const settingsRefs = inspectStoredCapabilityInputs({ settings: [parameters.capabilitySettings] });
  if (settingsRefs.assetIds.length || settingsRefs.resultRefs.length)
    throw new Error("Asset/result references belong in capabilityInputs roles, not settings");
  return { mode: parameters.capabilityMode, settings: parameters.capabilitySettings };
}

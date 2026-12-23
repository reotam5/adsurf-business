import { collectCapabilityResults, matchesCapabilityCondition, selectContractValues } from "./capability-evaluator.js";
import type { CapabilityContract } from "./capability-contract.js";
import type {
  CapabilityHttpRoute,
  CapabilityResponseMapping,
  CapabilityResponseRoot,
  CapabilityTransportDefinition,
  CapabilityTransportReceipt,
} from "./capability-transport.js";

function setDecoded(root: unknown, path: string, value: unknown): void {
  const parts = path.split(".");
  let target = root;
  for (const part of parts.slice(0, -1)) {
    if (
      ["__proto__", "prototype", "constructor", "*"].includes(part) ||
      !target ||
      typeof target !== "object" ||
      !Object.hasOwn(target, part)
    )
      throw new Error("Invalid JSON decode path");
    target = (target as Record<string, unknown>)[part];
  }

  const last = parts.at(-1)!;
  if (["__proto__", "prototype", "constructor", "*"].includes(last) || !target || typeof target !== "object")
    throw new Error("Invalid JSON decode destination");
  (target as Record<string, unknown>)[last] = value;
}

// A single canonical result root for real and mock transports. JSON strings
// decode only at reviewed paths, exactly once. Never parse inside the output
// collector or turn a malformed success receipt into an empty successful run.
export function normalizeCapabilityResponse(raw: unknown, mapping: CapabilityResponseMapping): CapabilityResponseRoot {
  const selected = mapping.root === undefined ? [raw] : selectContractValues(raw, mapping.root);
  if (selected.length !== 1) throw new Error("Provider response root is missing or ambiguous");
  const payload = structuredClone(selected[0]);
  for (const path of mapping.decodeJsonPaths ?? []) {
    const values = selectContractValues(payload, path);
    if (!values.length) continue;
    if (values.length !== 1) throw new Error("JSON decode path is ambiguous");
    if (typeof values[0] === "string") {
      if (new TextEncoder().encode(values[0]).length > 2 * 1024 * 1024)
        throw new Error("Encoded provider result exceeds bounds");
      let decoded: unknown;
      try {
        decoded = JSON.parse(values[0]);
      } catch {
        throw new Error(`Malformed provider JSON at ${path}`);
      }

      // A nested JSON string is NOT decoded a second time.
      if (decoded === null || typeof decoded !== "object")
        throw new Error("Decoded provider result must be an object/array");
      setDecoded(payload, path, decoded);
    } else if (values[0] === null || typeof values[0] !== "object")
      throw new Error("Provider result JSON field has invalid type");
  }

  return { payload, raw };
}

function optionalScalar(root: unknown, path: string | undefined): unknown {
  if (path === undefined) return undefined;
  const values = selectContractValues(root, path);
  if (values.length > 1) throw new Error(`Ambiguous provider scalar: ${path}`);
  return values[0];
}

export function capabilityTransportReceipt(
  raw: unknown,
  mapping: CapabilityResponseMapping,
  outputs: CapabilityContract["outputs"],
  fallbackTaskId: string | null = null,
): CapabilityTransportReceipt {
  let root = normalizeCapabilityResponse(raw, { ...mapping, decodeJsonPaths: [] });
  const matched = mapping.states.filter((s) => matchesCapabilityCondition(s.when, root));
  if (matched.length > 1) throw new Error("Provider response matches multiple task states");
  const state = matched[0]?.state ?? "unknown";
  if (state === "success") root = normalizeCapabilityResponse(raw, mapping);
  const id = optionalScalar(root, mapping.taskIdPath);
  if (id !== undefined && (typeof id !== "string" || !id || id.length > 1000))
    throw new Error("Invalid provider task ID");
  if (typeof id === "string" && fallbackTaskId !== null && id !== fallbackTaskId)
    throw new Error("Provider response task ID does not match the requested task");
  const credits = optionalScalar(root, mapping.creditsPath);
  const actual = typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
  const results =
    state === "success"
      ? collectCapabilityResults({ version: 2, modes: [], roles: [], settings: [], outputs }, root)
      : [];
  return { taskId: typeof id === "string" ? id : fallbackTaskId, state, raw, credits: actual, results };
}

export function capabilityHttpRequest(
  route: CapabilityHttpRoute,
  body: { model: string; input: Record<string, unknown> },
  allowedPaths: ReadonlySet<string>,
): { path: string; method: "GET" | "POST"; body?: string } {
  if (!allowedPaths.has(route.path) || !/^\/api\/v1\/[A-Za-z0-9_/-]+$/.test(route.path) || route.path.includes(".."))
    throw new Error("Provider route is not allowlisted");
  if (route.method === "GET") {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(body.input)) {
      if (
        !["string", "number", "boolean"].includes(typeof value) ||
        (typeof value === "number" && !Number.isFinite(value))
      )
        throw new Error("GET provider fields must be finite primitive values");
      query.set(key, String(value));
    }

    return { path: route.path + (query.size ? `?${query}` : ""), method: "GET" };
  }

  return { path: route.path, method: "POST", body: JSON.stringify(route.body === "model-input" ? body : body.input) };
}

export async function dispatchCapabilityTransport(
  definition: CapabilityTransportDefinition,
  body: { model: string; input: Record<string, unknown> },
  request: (route: CapabilityHttpRoute, body: { model: string; input: Record<string, unknown> }) => Promise<unknown>,
): Promise<CapabilityTransportReceipt> {
  const raw = await request(definition.transport.create.route, body);
  return capabilityTransportReceipt(raw, definition.transport.create.response, definition.outputs);
}

export async function pollCapabilityTransport(
  definition: CapabilityTransportDefinition,
  taskId: string,
  request: (route: CapabilityHttpRoute, body: { model: string; input: Record<string, unknown> }) => Promise<unknown>,
): Promise<CapabilityTransportReceipt> {
  const poll = definition.transport.poll;
  if (!poll) throw new Error("This provider action has no poll route; retain its immediate receipt");
  if (!taskId) throw new Error("A stored provider task ID is required");
  const raw = await request(poll.route, { model: "", input: { [poll.taskIdField]: taskId } });
  return capabilityTransportReceipt(raw, poll.response, definition.outputs, taskId);
}

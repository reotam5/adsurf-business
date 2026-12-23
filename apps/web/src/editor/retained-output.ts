import type { Run, RunAsset, RunTypedResult } from "../api";

// Node kind -> stored asset kind, mirroring the server's assetKindFor
// (execution.ts): voice/sfx/bgm nodes produce assets stored as kind "audio".
// Every kind filter below normalizes through this BEFORE comparing, so audio
// nodes resolve their outputs exactly like the server binds them. Kinds with
// VARIABLE or unknown output types (preview/compose: video OR audio by
// content; anything unrecognized) map to undefined = NO asset-kind
// constraint - never a guessed mapping that would blank stored runs.
export function assetKindForNode(nodeKind: unknown): unknown {
  if (nodeKind === "image" || nodeKind === "video" || nodeKind === "llm") return nodeKind;
  if (nodeKind === "voice" || nodeKind === "sfx" || nodeKind === "bgm") return "audio";
  return undefined;
}

// Runtime display/binding evidence, independent of the latest attempt's status.
// An explicit unavailable selection must stay empty, never fall back to latest.
// Multi-output: a run is retained when ANY of its outputs is usable - one
// expired output must not blank siblings (selection resolves per-asset below).
export function retainedOutputRun(run: Run | null | undefined, nodeKind: unknown, now = Date.now()): Run | null {
  const kind = run?.output?.capabilityVersion === 2 ? undefined : assetKindForNode(nodeKind);
  if (!run || run.status !== "succeeded") return null;
  if (runTypedResults(run).length) return run; // retained display is distinct from strict downstream eligibility
  const assets = Array.isArray(run.output?.assets) ? run.output.assets : [];
  if (assets.length) {
    return assets.some((a) => assetUsable(a, now) && (kind === undefined || a.kind === kind)) ? run : null;
  }

  return kind === "llm" && !!run.output?.text ? run : null;
}

// Display usability of one output asset: URL present and not expired.
// The DTO stale flag is NOT unavailability: routes.ts runDto maps it as
// `a.stale || !current` - DB stale (license revocation / stale-on-arrival
// provenance) OR "node config changed since this run". The user keeps old
// usable outputs across edits and reruns, so a currency-mismatched output
// stays displayed with its stale badge. The server's narrower DB-stale bind
// gate (execution.ts) remains the fail-closed authority at bind time; the
// client cannot see that narrower flag, so it never pre-empts it here.
export function assetUsable(a: RunAsset | null | undefined, now = Date.now()): boolean {
  return (
    !!a && !!a.url && !(a.expiresAt && (!Number.isFinite(Date.parse(a.expiresAt)) || Date.parse(a.expiresAt) <= now))
  );
}

export type SelectedAsset = { status: "ok"; asset: RunAsset } | { status: "pin_broken" } | { status: "none" };

// THE one selected-asset resolver shared by hydration, wire typing, bindability
// and the picker (fail closed): an explicit pin yields exactly that asset while
// it is usable; a missing/unusable pin is pin_broken - the UI must show a clear
// reselect state and binding must refuse, NEVER silently substitute another
// output (the server rejects the same pin with 400 selected_asset_unavailable).
// No pin: canonical index 0 strictly; legacy unindexed assets use index 0.
// kind, when given, scopes usability to the consuming node's media kind - the
// same check the server applies when binding a typed input role.
export function resolveSelectedAsset(
  run: Run | null | undefined,
  selectedAssetId: unknown,
  nodeKind?: unknown,
  now = Date.now(),
): SelectedAsset {
  const kind = run?.output?.capabilityVersion === 2 ? undefined : assetKindForNode(nodeKind);
  const all = run?.status === "succeeded" && Array.isArray(run?.output?.assets) ? run.output.assets : [];
  const assets = kind === undefined ? all : all.filter((a) => a.kind === kind);
  if (!assets.length) return { status: "none" };
  if (typeof selectedAssetId === "string" && selectedAssetId) {
    const a = assets.find((x) => x.id === selectedAssetId);
    return a && assetUsable(a, now) ? { status: "ok", asset: a } : { status: "pin_broken" };
  }

  const canonical = assets.find((a) => (a.index ?? 0) === 0);
  return assetUsable(canonical, now) ? { status: "ok", asset: canonical! } : { status: "pin_broken" };
}

// Typed values are retained data, not files and not fake media socket kinds.
// Showing stale history is allowed; a picker must separately flag it stale,
// and server-side result-reference admission remains authoritative.
export function runTypedResults(run: Run | null | undefined): RunTypedResult[] {
  if (!run || run.status !== "succeeded" || !Array.isArray(run.output?.typedResults)) return [];
  return run.output.typedResults.filter(
    (r) =>
      r &&
      typeof r.name === "string" &&
      /^[A-Za-z0-9_-]{1,100}$/.test(r.name) &&
      Number.isSafeInteger(r.index) &&
      r.index >= 0 &&
      r.index <= 1000 &&
      typeof r.primary === "boolean" &&
      ["image", "video", "audio", "text", "document", "structured"].includes(r.kind) &&
      Object.hasOwn(r, "value"),
  );
}

export type SelectedTypedResult =
  | { status: "ok"; result: RunTypedResult; reference: { $result: { runId: string; name: string; index: number } } }
  | { status: "unavailable" | "stale" };

export function resolveSelectedTypedResult(
  run: Run | null | undefined,
  reference: { runId: string; name: string; index: number },
): SelectedTypedResult {
  if (!run || run.id !== reference.runId || run.status !== "succeeded") return { status: "unavailable" };
  if (run.stale) return { status: "stale" };
  const result = runTypedResults(run).find((r) => r.name === reference.name && r.index === reference.index);
  return result
    ? { status: "ok", result, reference: { $result: { runId: run.id, name: result.name, index: result.index } } }
    : { status: "unavailable" };
}

/** Call only after a new run was accepted. History/background completion does
 * not call this: an explicit history selection stays a separate user intent. */
export function freshRunSelection<T extends Record<string, unknown>>(data: T): T {
  const next = { ...data };
  delete next.selectedRunId;
  delete next.selectedAssetId;
  return next;
}

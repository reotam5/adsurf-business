import type { CapabilityContract } from "./capability-contract.js";
export function registeredResultName(contract: CapabilityContract | undefined, role: string): string | undefined {
  const r = contract?.roles.find((r) => r.role === role);
  return r?.presentation?.kind === "registered"
    ? r.presentation.references?.find((ref) => ref.path === "" && ref.kind === "result")?.resultName
    : undefined;
}

export function uniqueResultBindings<T>(values: readonly T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const v = value as any;
    const r = v?.$result ?? v?.result;
    if (!r || typeof r.runId !== "string" || typeof r.name !== "string" || !Number.isInteger(r.index)) return true;
    const key = JSON.stringify([r.runId, r.name, r.index]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

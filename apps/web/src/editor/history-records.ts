import type { Run } from "../api";

// The live-run DTO intentionally omits history-only config/version fields.
// Enrich the same run with fresh output/status without erasing those facts.
// Explicit null config remains authoritative for legacy/unrestorable records.
export function mergeHistoryRun(runs: Run[], incoming: Run): Run[] {
  const prior = runs.find((run) => run.id === incoming.id);
  const merged: Run = prior
    ? {
        ...prior,
        ...incoming,
        ...(incoming.config === undefined && prior.config !== undefined ? { config: prior.config } : {}),
        ...(incoming.version === undefined && prior.version !== undefined ? { version: prior.version } : {}),
      }
    : incoming;
  return [...runs.filter((run) => run.id !== incoming.id), merged].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

import type { Run } from "../api";

// Runtime display/binding evidence, independent of the latest attempt's status.
// An explicit unavailable selection must stay empty, never fall back to latest.
export function retainedOutputRun(run: Run | null | undefined, kind: unknown, now = Date.now()): Run | null {
  if (!run || run.status !== "succeeded") return null;
  const asset = run.output?.assets?.[0];
  if (asset) {
    if (asset.kind !== kind || !asset.url) return null;
    if (asset.expiresAt && (!Number.isFinite(Date.parse(asset.expiresAt)) || Date.parse(asset.expiresAt) <= now)) return null;
    return run;
  }
  return kind === "llm" && !!run.output?.text ? run : null;
}

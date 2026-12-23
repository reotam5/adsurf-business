// One persisted output order for DTOs and bindings. Provider outputs are stored
// at studio/{workflow}/{run}/{numeric index}.{extension}; SQL row order is not
// an output contract. Legacy/single-output keys use creation time then id.
type OutputAsset = {
  id: string;
  runId: string | null;
  workflowId: string | null;
  objectKey: string;
  createdAt: Date | string;
};

function outputIndex(a: OutputAsset): number | null {
  if (!a.workflowId || !a.runId) return null;
  const prefix = `studio/${a.workflowId}/${a.runId}/`;
  if (!a.objectKey.startsWith(prefix)) return null;
  const match = /^(0|[1-9][0-9]*)\.[a-z0-9]+$/.exec(a.objectKey.slice(prefix.length));
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) ? index : null;
}

export function orderedOutputAssets<T extends OutputAsset>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const run = (a.runId ?? "").localeCompare(b.runId ?? "");
    if (run) return run;
    const ai = outputIndex(a),
      bi = outputIndex(b);
    if (ai !== null || bi !== null) {
      if (ai === null) return 1;
      if (bi === null) return -1;
      if (ai !== bi) return ai - bi;
    }

    const at = new Date(a.createdAt).getTime(),
      bt = new Date(b.createdAt).getTime();
    return (Number.isFinite(at) ? at : 0) - (Number.isFinite(bt) ? bt : 0) || a.id.localeCompare(b.id);
  });
}

// A surviving indexed sibling proves this is a canonical provider run. Missing
// index zero is unavailable, not permission to promote output one after a sweep.
export function canonicalPrimaryMissing<T extends OutputAsset>(rows: readonly T[]): boolean {
  const indices = rows.map(outputIndex).filter((i): i is number => i !== null);
  return indices.length > 0 && !indices.includes(0);
}

export function primaryOutputAssetsByRun<T extends OutputAsset>(rows: readonly T[]): Map<string, T> {
  const primary = new Map<string, T>();
  const grouped = new Map<string, T[]>();
  for (const asset of rows) if (asset.runId) grouped.set(asset.runId, [...(grouped.get(asset.runId) ?? []), asset]);
  for (const asset of orderedOutputAssets(rows)) {
    if (asset.runId && canonicalPrimaryMissing(grouped.get(asset.runId) ?? [])) continue;
    if (asset.runId && !primary.has(asset.runId)) primary.set(asset.runId, asset);
  }

  return primary;
}

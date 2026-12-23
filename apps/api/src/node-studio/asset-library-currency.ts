import { libraryAcquisitionScope } from "./asset-provenance-query.js";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../db/node-studio-schema.js";

// User-settled (2026-11-08): saved generated files stay reusable until expiry
// irrespective of the current node/output - including when the producing node is
// absent from the current graph (runCurrentForNode missing-producer path) and
// when a newer output superseded the run (sig-hash mismatch). Ownership,
// provenance (asset/run/workflow chain), active workflow, succeeded run and
// expiry still gate reuse. No purchaser/admin bypass.
export async function currentLibraryGeneratedAssets(userId: string, assetIds: string[]): Promise<Set<string>> {
  const current = new Set<string>();
  if (!assetIds.length) return current;
  const rows = await db
    .select({
      assetId: studioAssets.id,
      stale: studioAssets.stale,
      expiresAt: studioAssets.expiresAt,
      workflowId: studioAssets.workflowId,
      runWorkflowId: studioNodeRuns.workflowId,
      workflowOwner: studioWorkflows.ownerId,
      workflowStatus: studioWorkflows.status,
      graph: studioWorkflows.graph,
      runOwner: studioNodeRuns.userId,
      runStatus: studioNodeRuns.status,
      nodeId: studioNodeRuns.nodeId,
      nodeType: studioNodeRuns.nodeType,
      nodeSigHash: studioNodeRuns.nodeSigHash,
      outputInvalidated: studioNodeRuns.outputInvalidated,
    })
    .from(studioAssets)
    .innerJoin(studioNodeRuns, eq(studioNodeRuns.id, studioAssets.runId))
    .innerJoin(studioWorkflows, eq(studioWorkflows.id, studioNodeRuns.workflowId))
    .where(and(libraryAcquisitionScope(true), eq(studioAssets.userId, userId), inArray(studioAssets.id, assetIds)));
  for (const row of rows) {
    if (
      row.stale ||
      (row.expiresAt && row.expiresAt.getTime() <= Date.now()) ||
      row.runStatus !== "succeeded" ||
      row.workflowStatus !== "active" ||
      row.workflowOwner !== userId ||
      row.runOwner !== userId ||
      row.workflowId !== row.runWorkflowId
    )
      continue;
    current.add(row.assetId);
  }

  return current;
}

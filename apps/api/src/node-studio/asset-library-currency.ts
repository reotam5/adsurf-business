import { libraryAcquisitionScope } from './asset-provenance-query.js';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { studioAssets, studioNodeRuns, studioWorkflows } from '../db/node-studio-schema.js';
import { runCurrentForNode } from './output-currency.js';
import type { StudioGraph } from './types.js';

// A single statement reads graph + persisted durable invalidation for this page.
// Owner scope applies to asset AND run AND workflow. No purchaser/admin bypass.
export async function currentLibraryGeneratedAssets(userId: string, assetIds: string[]): Promise<Set<string>> {
  const current = new Set<string>();
  if (!assetIds.length) return current;
  const rows = await db.select({ assetId: studioAssets.id, stale: studioAssets.stale, expiresAt: studioAssets.expiresAt,
    workflowId: studioAssets.workflowId, runWorkflowId: studioNodeRuns.workflowId, workflowOwner: studioWorkflows.ownerId,
    workflowStatus: studioWorkflows.status, graph: studioWorkflows.graph,
    runOwner: studioNodeRuns.userId, runStatus: studioNodeRuns.status, nodeId: studioNodeRuns.nodeId,
    nodeType: studioNodeRuns.nodeType, nodeSigHash: studioNodeRuns.nodeSigHash, outputInvalidated: studioNodeRuns.outputInvalidated,
  }).from(studioAssets).innerJoin(studioNodeRuns, eq(studioNodeRuns.id, studioAssets.runId)).innerJoin(studioWorkflows, eq(studioWorkflows.id, studioNodeRuns.workflowId)).where(and(libraryAcquisitionScope(true),eq(studioAssets.userId, userId), inArray(studioAssets.id, assetIds)));
  for (const row of rows) {
    if (row.stale || (row.expiresAt && row.expiresAt.getTime() <= Date.now()) || row.runStatus !== 'succeeded' || row.workflowStatus !== 'active' || row.workflowOwner !== userId || row.runOwner !== userId || row.workflowId !== row.runWorkflowId) continue;
    const graph = row.graph as StudioGraph | null;
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) continue;
    try {
      if (runCurrentForNode(graph, graph.nodes.find(n => n.id === row.nodeId), row)) current.add(row.assetId);
    } catch { /* Corrupt historical graph cannot establish currency. */ }
  }
  return current;
}

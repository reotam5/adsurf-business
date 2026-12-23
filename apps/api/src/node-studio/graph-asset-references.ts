import { and, eq, inArray, sql } from "drizzle-orm";
import {
  studioAssets,
  studioMarketplacePublications,
  studioNodeRuns,
  studioVedHistoryHolds,
  studioVideoEditProjects,
  studioWorkflows,
} from "../db/node-studio-schema.js";
import { guardOwnedAssetReferences, type ReferenceAsset } from "./asset-reference-guard.js";
import { StudioError, type StudioGraph } from "./types.js";
import { inspectStoredCapabilityInputs } from "./capability-inputs.js";
import { vedDocumentAssetIds } from "./ved-document-refs.js"; // neutral module: app/video-edit.ts imports graph-asset-references, so the extractor must not live there (import cycle)
// VED durable reference model: studio_video_edit_projects rows hold the
// video-edit documents; every inventory scanner unions these refs with
// graphAssetIds so lifetime/delete/copy/publication/media-ACL all see them.
// Inventory only counts rows whose node is an ACTIVE video_edit node in the
// workflow's current graph: a deleted/re-kinded node's stale rows must not
// pin assets (HIS v5 review point 8).
async function activeVideoEditNodeIds(q: any, workflowIds: string[]): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  if (!workflowIds.length) return map;
  const rows = await q
    .select({ id: studioWorkflows.id, graph: studioWorkflows.graph })
    .from(studioWorkflows)
    .where(and(inArray(studioWorkflows.id, workflowIds), eq(studioWorkflows.status, "active"))); // ACTIVE = status predicate too (HIS v6 blocker 7)
  for (const r of rows) {
    const set = new Set<string>();
    for (const n of (r.graph as any)?.nodes ?? [])
      if (n?.data?.kind === "video_edit" && typeof n.id === "string") set.add(n.id);
    map.set(r.id, set);
  }

  return map;
}

export async function vedWorkflowAssetIds(q: any, workflowId: string): Promise<string[]> {
  const rows = await q
    .select({ nodeId: studioVideoEditProjects.nodeId, document: studioVideoEditProjects.document })
    .from(studioVideoEditProjects)
    .where(eq(studioVideoEditProjects.workflowId, workflowId));
  const active = await activeVideoEditNodeIds(q, [workflowId]);
  const ids = new Set<string>();
  for (const r of rows) {
    if (!active.get(workflowId)?.has(r.nodeId)) continue;
    for (const id of vedDocumentAssetIds(r.document as any)) ids.add(id);
  }

  return [...ids];
}

// Non-owner/media-ACL path: refs come from the IMMUTABLE publication
// snapshot (studio_marketplace_publications.video_edits), never the seller's
// live rows (main 3:58 correction; HIS v5 review point 7).
// Immutable-snapshot VED refs, parsed from the ALREADY-AUTHORIZED publication
// row's videoEdits (HIS v7 blocker 4): callers pass the verified
// listing+workflow pair's snapshot directly - this helper never re-reads the
// listing by workflow id, so a concurrent republish cannot mix an authorized
// old graph with new VED refs.
export function vedSnapshotAssetIds(videoEdits: unknown): string[] {
  const docs = Array.isArray(videoEdits) ? (videoEdits as { document: unknown }[]) : [];
  const ids = new Set<string>();
  for (const d of docs) for (const id of vedDocumentAssetIds(d?.document as any)) ids.add(id);
  return [...ids];
}

export async function vedOwnerAssetIdsByWorkflow(q: any, ownerId: string): Promise<Map<string, Set<string>>> {
  const rows = await q
    .select({
      workflowId: studioVideoEditProjects.workflowId,
      nodeId: studioVideoEditProjects.nodeId,
      document: studioVideoEditProjects.document,
    })
    .from(studioVideoEditProjects)
    .where(eq(studioVideoEditProjects.ownerId, ownerId));
  const active = await activeVideoEditNodeIds(q, [...new Set<string>(rows.map((r: any) => r.workflowId as string))]);
  const map = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!active.get(r.workflowId)?.has(r.nodeId)) continue;
    const set = map.get(r.workflowId) ?? new Set<string>();
    for (const id of vedDocumentAssetIds(r.document as any)) set.add(id);
    if (set.size) map.set(r.workflowId, set);
  }

  // Issue #5 history retention: retained undo/redo records hold media asset
  // ids (studio_ved_history_holds) so undo/redo targets stay alive after the
  // CURRENT document drops them. Union those holds for ACTIVE video_edit
  // nodes, same as document refs above; asset delete routes, the app/assets
  // delete path and value-storage eviction all funnel through this scan.
  const holdRows = await q
    .select({
      workflowId: studioVideoEditProjects.workflowId,
      nodeId: studioVideoEditProjects.nodeId,
      refId: studioVedHistoryHolds.refId,
    })
    .from(studioVedHistoryHolds)
    .innerJoin(studioVideoEditProjects, eq(studioVedHistoryHolds.projectId, studioVideoEditProjects.id))
    .where(and(eq(studioVideoEditProjects.ownerId, ownerId), eq(studioVedHistoryHolds.kind, "asset")));
  for (const r of holdRows) {
    if (!active.get(r.workflowId)?.has(r.nodeId)) continue;
    const set = map.get(r.workflowId) ?? new Set<string>();
    set.add(r.refId);
    map.set(r.workflowId, set);
  }

  return map;
}

const unavailable = () => new StudioError(400, "bad_reference", "参照アセットが利用できません。");

export function graphAssetIds(graph: StudioGraph): string[] {
  return [
    ...new Set(
      graph.nodes.flatMap((n) => {
        const ids: string[] = typeof n.data.assetId === "string" && n.data.assetId ? [n.data.assetId] : [];
        const vs = (n.data as { assetVersionIds?: unknown }).assetVersionIds;
        if (Array.isArray(vs)) for (const v of vs) if (typeof v === "string" && v) ids.push(v);
        const inputs = (n.data.parameters ?? {}).capabilityInputs;
        if (inputs !== undefined) {
          try {
            ids.push(...inspectStoredCapabilityInputs(inputs).assetIds);
          } catch {
            throw unavailable();
          }
        }

        return ids;
      }),
    ),
  ];
}

// Caller owns transaction lifetime. Lock user first, then all discovered source
// and target workflow UUIDs in order. Discovery is rechecked under these locks.
export async function lockGraphAssetReferences(
  tx: any,
  userId: string,
  targetId: string | null,
  ids: string[],
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
  if (ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))
    throw unavailable();
  const discover = async () =>
    ids.length
      ? await tx
          .select({
            id: studioAssets.id,
            source: studioAssets.source,
            workflowId: studioAssets.workflowId,
            runId: studioAssets.runId,
          })
          .from(studioAssets)
          .where(and(eq(studioAssets.userId, userId), inArray(studioAssets.id, ids)))
      : [];
  const before = await discover();
  const locks = [
    ...new Set<string>([
      ...(targetId ? [targetId] : []),
      ...before.filter((a: any) => a.source === "generated" && a.workflowId).map((a: any) => a.workflowId),
    ]),
  ].sort();
  for (const id of locks) await tx.execute(sql`SELECT id FROM studio_workflows WHERE id=${id} FOR UPDATE`);
  const after = await discover();
  const identity = (rows: any[]) =>
    JSON.stringify(
      rows.map((a) => [a.id, a.source, a.workflowId, a.runId]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  if (identity(before) !== identity(after))
    throw new StudioError(409, "reference_changed", "参照が更新されました。再読み込みしてください。");
}

export async function guardGraphAssetReferences(
  tx: any,
  userId: string,
  graph: StudioGraph,
  oldGraph: StudioGraph | null,
): Promise<void> {
  const ids = graphAssetIds(graph);
  if (!ids.length) return;
  const rows: ReferenceAsset[] = await tx
    .select()
    .from(studioAssets)
    .where(inArray(studioAssets.id, ids))
    .orderBy(studioAssets.id)
    .for("share");
  if (ids.some((id) => !rows.some((a) => a.id === id && a.userId === userId))) throw unavailable();
  const oldById = new Map((oldGraph?.nodes ?? []).map((n) => [n.id, n.data.assetId]));
  const previousIds = new Set(oldGraph ? graphAssetIds(oldGraph) : []);
  const changed = [
    ...new Set([
      ...graph.nodes.filter((n) => n.data.assetId && oldById.get(n.id) !== n.data.assetId).map((n) => n.data.assetId!),
      ...ids.filter((id) => !previousIds.has(id)),
    ]),
  ];
  await guardOwnedAssetReferences(userId, changed, {
    loadAssets: async (wanted) => rows.filter((a) => wanted.includes(a.id)),
    generatedCurrent: (assets) => currentGeneratedReferences(tx, userId, assets),
  });
}

export async function currentGeneratedReferences(
  tx: any,
  userId: string,
  assets: ReferenceAsset[],
  authorizedTargetId?: string,
  allowSuspendedTarget = false,
): Promise<Set<string>> {
  const ids = assets.map((a) => a.id);
  const current = new Set<string>();
  if (!ids.length) return current;
  const rows = await tx
    .select({ asset: studioAssets, run: studioNodeRuns, workflow: studioWorkflows })
    .from(studioAssets)
    .innerJoin(studioNodeRuns, eq(studioNodeRuns.id, studioAssets.runId))
    .innerJoin(studioWorkflows, eq(studioWorkflows.id, studioNodeRuns.workflowId))
    .where(inArray(studioAssets.id, ids));
  // outputInvalidated intentionally NOT checked here: the column has no writers
  // (revocation acts at asset level via stale+expiresAt, and the expiry leg above
  // keeps that enforced), so a blanket block on it would only strand ordinary
  // historical files. Ownership/provenance/active-wf/succeeded/expiry still gate.
  for (const { asset, run, workflow } of rows) {
    if (
      asset.stale ||
      asset.userId !== userId ||
      run.userId !== userId ||
      (workflow.ownerId !== userId && workflow.id !== authorizedTargetId) ||
      (workflow.status !== "active" && !(allowSuspendedTarget && workflow.id === authorizedTargetId)) ||
      asset.workflowId !== workflow.id ||
      run.status !== "succeeded" ||
      (asset.expiresAt && asset.expiresAt.getTime() <= Date.now())
    )
      continue;
    current.add(asset.id);
  }

  return current;
}

// Validate the exact bytes identity resolved BEFORE async billing/signing. The
// caller's existing ACL remains responsible for which owner IDs are permitted.
export async function guardAdmissionAssets(
  tx: any,
  userId: string,
  targetId: string,
  expected: readonly (typeof studioAssets.$inferSelect)[],
  allowSuspendedTarget = false,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
  const locks = [
    ...new Set([
      targetId,
      ...expected.filter((a) => a.source === "generated" && a.workflowId).map((a) => a.workflowId!),
    ]),
  ].sort();
  for (const id of locks) await tx.execute(sql`SELECT id FROM studio_workflows WHERE id=${id} FOR UPDATE`);
  if (!expected.length) return;
  const unique = [...new Map(expected.map((a) => [a.id, a])).values()];
  const current: (typeof studioAssets.$inferSelect)[] = await tx
    .select()
    .from(studioAssets)
    .where(
      inArray(
        studioAssets.id,
        unique.map((a) => a.id),
      ),
    )
    .orderBy(studioAssets.id)
    .for("share");
  for (const prior of unique) {
    const now = current.find((a) => a.id === prior.id);
    if (
      !now ||
      now.userId !== prior.userId ||
      now.objectKey !== prior.objectKey ||
      now.runId !== prior.runId ||
      now.workflowId !== prior.workflowId ||
      now.source !== prior.source ||
      now.contentSha256 !== prior.contentSha256 ||
      now.sizeBytes !== prior.sizeBytes ||
      JSON.stringify(now.mediaMetadata) !== JSON.stringify(prior.mediaMetadata)
    )
      throw unavailable();
  }

  for (const owner of new Set(current.map((a) => a.userId))) {
    const rows = current.filter((a) => a.userId === owner);
    await guardOwnedAssetReferences(
      owner,
      rows.map((a) => a.id),
      {
        loadAssets: async () => rows,
        generatedCurrent: (assets) => currentGeneratedReferences(tx, owner, assets, targetId, allowSuspendedTarget),
      },
    );
  }
}

// Bounded rewrite mirroring inspectStoredCapabilityInputs' walk (HIS v9 host
// remainder): workflow copies remap every {$asset: id} reference through the
// copy's asset map - copier-owned ids pass through as identity entries, and a
// reference missing from the map fails closed (the copy inventory already
// covers every id, so a miss means drift). Returns the rewritten structure,
// or undefined when nothing changed. $result refs pass through untouched
// (canonical copy semantics: they resolve as "unresolved" for the copier).
export function rewriteCapabilityAssetIds(input: unknown, assetIdMap: Map<string, string>): unknown {
  let changed = false;
  let nodes = 0;
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  function visit(value: unknown, depth: number): unknown {
    if (++nodes > 5000 || depth > 16) throw new Error("Structured input is too large/deep");
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    if (!plain(value)) return value;
    if (Object.hasOwn(value, "$asset")) {
      const id = value.$asset as string;
      const mapped = assetIdMap.get(id);
      if (!mapped) throw unavailable(); // fail closed: inventory/coverage drift
      if (mapped !== id) changed = true;
      return { $asset: mapped };
    }

    if (Object.hasOwn(value, "$result")) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = visit(v, depth + 1);
    return out;
  }

  if (input === undefined) return undefined;
  const rewritten = visit(input, 0);
  return changed ? rewritten : undefined;
}

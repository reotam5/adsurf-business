import { publicModelData } from "../public-provider-view.js";
import { fenceVedAccountMutation } from "../ved-account-deletion-fence.js";
// Shared workflow application functions - the SAME logic both interfaces call.
// Bodies MOVED verbatim from registerNodeStudioRoutes in the CURRENT regular
// routes.ts (SHA ff106c4d, regular-1558 tree). The only mechanical changes:
// (req, reply) -> (user/session/ip/log + typed input params); the body cast
// line becomes the typed parameter; reply.code(201).send(x) -> returned
// { status: 201, body: x }; billing -> deps.billing; saleCap() ->
// saleCapOf(deps); req.log -> optional AppLogger (log?.). No behavior,
// ordering, locking or message changes. StudioError propagates unchanged.
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { db } from "../../db/index.js";
import {
  studioAssets,
  studioMarketplacePublications,
  studioNodeRuns,
  studioReports,
  studioVideoEditProjects,
  studioWorkflows,
  studioWorkflowViews,
  studioVedFontContents,
  studioVedFontPublicationPins,
  studioVedRenderJobs,
} from "../../db/node-studio-schema.js";
import {
  accessError,
  accessFor,
  canRun,
  canView,
  ensureShareId,
  isAdminUser,
  loadWorkflow,
  requireNotSuspended,
  toWorkflowFull,
  toWorkflowRestricted,
  workflowRequiresPurchase,
  type SessionUser,
  type WorkflowRow,
} from "../access.js";
import { publicationFingerprint, publishedWorkflow } from "../marketplace-publications.js";
import {
  graphAssetIds,
  guardAdmissionAssets,
  guardGraphAssetReferences,
  lockGraphAssetReferences,
  currentGeneratedReferences,
  rewriteCapabilityAssetIds,
  vedWorkflowAssetIds,
} from "../graph-asset-references.js";
import { guardOwnedAssetReferences } from "../asset-reference-guard.js"; // canonical module (3162)
import { cloneVideoEditDocumentsForCopy, validateDocument } from "./video-edit.js";
import { isCompleteFontNoticeArtifact, normalizeCandidateFontNotices } from "./ved-fonts.js";
import { vedDocumentAssetIds, type VedNodeDocument } from "../ved-document-refs.js";
import { pruneForeignAssetVersionIds, validateAssetVersionIds } from "../annotation-routes.js";
import { lockWorkflowForOutput, withStorageQuota } from "../execution.js";
import { validateGraph } from "../graph.js";
import { refreshAdminState } from "../admin-state.js";
import { requireCreatableNodes, studioCatalog, studioModel } from "../catalog.js";
import { applyOperations } from "../graph-operations.js";
import { copyObject, deleteObject, putBytes, signedGetUrl, studioStorage } from "../storage.js";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { workflowCopyAcquisition } from "../asset-provenance.js";
import { assetMediaMetadata } from "../media-metadata.js";
import { StudioError, type StudioGraph, type WorkflowFull, type WorkflowRestricted } from "../types.js";
import type { StudioAppDeps } from "./deps.js";
import { requireAppSubscription } from "../subscription-access.js";
import { planValueEnabled } from "../../node-billing/plan-value.js";
import { uploadPolicyProjection } from "../media-formats.js";
import type { AppLogger } from "./context.js";

// Simple in-memory fixed-window rate limits (per instance) for public surfaces.
// Module-level so HTTP and MCP share the same counters. MOVED verbatim from
// routes.ts (the route module keeps no copy; there is one limiter instance).
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }

    hits.set(key, [...recent, now]);
    return true;
  };
}

const reportLimit = rateLimiter(10, 60 * 60 * 1000); // 10 reports/hour/IP

export const saleCapOf = (deps: StudioAppDeps) =>
  deps.saleCapability?.() ?? { enabled: false, note: "購入機能はまだ接続されていません。" };

// GET /api/studio/workflows
export async function listWorkflows(user: SessionUser, deps: StudioAppDeps): Promise<{ workflows: WorkflowFull[] }> {
  await requireAppSubscription(deps.billing, user.id);
  const rows = await db
    .select()
    .from(studioWorkflows)
    .where(eq(studioWorkflows.ownerId, user.id))
    .orderBy(desc(studioWorkflows.updatedAt))
    .limit(100);
  const result = await Promise.all(
    rows.map(async (r) => {
      if (r.entitlementWorkflowId && !(await deps.billing.hasWorkflowPurchase(user.id, r.entitlementWorkflowId)))
        return null;
      const dto = toWorkflowFull(r, saleCapOf(deps));
      if (!r.copiedFromId) return dto;
      const source = await loadWorkflow(r.copiedFromId);
      const publication = source ? await publishedWorkflow(source) : null;
      const allowed = publication ? canRun(await accessFor(user, publication, deps.billing)) : false;
      return {
        ...dto,
        sourcePublication:
          allowed && publication
            ? {
                workflowId: publication.id,
                listingId: publication.marketplaceListingId,
                hasUpdate: r.importedFingerprint !== publication.marketplaceFingerprint,
              }
            : null,
      };
    }),
  );
  return { workflows: result.filter((w: unknown): w is WorkflowFull => !!w) };
}

// POST /api/studio/workflows
export async function createWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  body: { name?: unknown; graph?: unknown },
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  const name =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : "無題のワークフロー";
  const graph = body.graph !== undefined ? validateGraph(body.graph) : { nodes: [], edges: [] };
  await refreshAdminState();
  requireCreatableNodes(graph);
  const [row] = await db.transaction(async (tx) => {
    await lockGraphAssetReferences(tx, user.id, null, graphAssetIds(graph));
    await pruneForeignAssetVersionIds(tx, user.id, graph.nodes);
    await guardGraphAssetReferences(tx, user.id, graph, null);
    return tx.insert(studioWorkflows).values({ ownerId: user.id, name, graph }).returning();
  });
  return { workflow: toWorkflowFull(row, saleCapOf(deps)) };
}

// GET /api/studio/workflows/:id
export async function getWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
): Promise<{
  workflow: WorkflowFull & { usageReward?: boolean };
  uploadAssets: Record<
    string,
    {
      id: string;
      kind: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
      mediaMetadata?: unknown;
      url?: string;
    }
  >;
}> {
  await requireAppSubscription(deps.billing, user.id);
  let workflow = await loadWorkflow(id);
  if (workflow && workflow.ownerId !== user.id && !isAdminUser(user)) workflow = await publishedWorkflow(workflow);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await accessFor(user, workflow, deps.billing);
  if (!canView(access)) throw accessError(access); // owner_suspended may view, not run/copy
  if (workflow.ownerId === user.id) workflow.shareId = await ensureShareId(workflow); // owner link gets the short alias
  // Upload-node asset metadata (capability contract v1): upload nodes
  // have no run, so the UI cannot resolve their output kind/url from run
  // DTOs after a reload. Server-side, ACL-scoped resolution only - the
  // SAME rule execution uses (caller's own asset, or the workflow
  // owner's graph-referenced asset), never a client-supplied kind, never
  // a broad asset listing. Signed url only for run-capable viewers:
  // graph-level viewers get kind/mime/size but not the content.
  const graphNodes = (workflow.graph as StudioGraph).nodes ?? [];
  const graphUploadRefs = new Set<string>(
    graphNodes
      .filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string")
      .map((n) => n.data.assetId as string),
  );
  // ANN: upload-node version assets resolve through the same uploadAssets
  // map so version strips survive reload (and shared viewers) too.
  for (const n of graphNodes) {
    const vs = (n.data as { assetVersionIds?: unknown } | undefined)?.assetVersionIds;
    if (Array.isArray(vs)) for (const v of vs) if (typeof v === "string" && v) graphUploadRefs.add(v);
  }

  const uploadAssets: Record<
    string,
    {
      id: string;
      kind: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
      mediaMetadata?: unknown;
      url?: string;
    }
  > = {};
  if (graphUploadRefs.size) {
    const rows = await db
      .select()
      .from(studioAssets)
      .where(inArray(studioAssets.id, [...graphUploadRefs]));
    const currentByOwner = new Map<string, Set<string>>();
    for (const owner of new Set(rows.filter((a) => a.source === "generated").map((a) => a.userId)))
      currentByOwner.set(
        owner,
        await currentGeneratedReferences(
          db,
          owner,
          rows.filter((a) => a.userId === owner && a.source === "generated"),
          workflow.id,
          isAdminUser(user),
        ),
      );
    for (const a of rows) {
      if (
        a.stale ||
        (a.expiresAt && a.expiresAt.getTime() <= Date.now()) ||
        (a.source === "generated" && !currentByOwner.get(a.userId)?.has(a.id))
      )
        continue;
      if (a.userId !== user.id && !(a.userId === workflow.ownerId && graphUploadRefs.has(a.id))) continue;
      uploadAssets[a.id] = {
        id: a.id,
        kind: a.kind,
        name: a.fileName,
        mimeType: a.contentType,
        sizeBytes: a.sizeBytes,
        mediaMetadata: assetMediaMetadata(a),
        ...(canRun(access)
          ? {
              url: await signedGetUrl(a.objectKey, 3600),
              mediaUrl: `/api/studio/media/${a.objectKey}?workflow=${workflow.id}`,
            }
          : {}),
      };
    }
  }

  // usageReward is internal creator policy: exposed to the owner (and admins) only,
  // never through toWorkflowFull (which purchasers and grantees also receive).
  const ownerFields =
    workflow.ownerId === user.id || isAdminUser(user) ? { usageReward: workflow.usageReward ?? false } : {};
  return { workflow: { ...toWorkflowFull(workflow, saleCapOf(deps)), ...ownerFields }, uploadAssets };
}

// PUT /api/studio/workflows/:id
export async function saveWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  body: { name?: unknown; graph?: unknown; expectedVersion?: unknown },
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
  await requireNotSuspended(user.id);
  if (
    workflow.entitlementWorkflowId &&
    !(await deps.billing.hasWorkflowPurchase(user.id, workflow.entitlementWorkflowId))
  )
    throw accessError("none");
  if (workflow.status !== "active")
    throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  if (!Number.isInteger(body.expectedVersion))
    throw new StudioError(400, "invalid_request", "expectedVersion が必要です。");
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 200) || workflow.name : workflow.name;
  const graph = body.graph !== undefined ? validateGraph(body.graph) : (workflow.graph as StudioGraph);
  // User-ruled semantics (2026-11-08): editing a node does NOT invalidate
  // existing outputs. Previous outputs stay usable downstream until a newer
  // run of the same node supersedes them (latest-succeeded selection).
  // output_invalidated / asset.stale remain for license revocation and
  // safety paths only, never for edits. Outputs are kept non-destructively.
  // Atomic optimistic concurrency: the version guard is inside the UPDATE.
  const updated = await db.transaction(async (tx) => {
    if (workflow.entitlementWorkflowId) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id + ":" + workflow.entitlementWorkflowId},0))`,
      );
      if (!(await deps.billing.hasWorkflowPurchase(user.id, workflow.entitlementWorkflowId))) throw accessError("none");
    }

    await lockGraphAssetReferences(tx, user.id, workflow.id, graphAssetIds(graph));
    await validateAssetVersionIds(tx, user.id, workflow.id, graph.nodes);
    const oldGraph = await lockWorkflowForOutput(tx, workflow.id);
    await refreshAdminState(tx);
    requireCreatableNodes(graph, oldGraph ?? undefined);
    await guardGraphAssetReferences(tx, user.id, graph, oldGraph);
    // VED output-selection fence (HIS v16 mutation-contract reconciliation):
    // the canonical expectedVersion guard observes only WORKFLOW state; a
    // VED document save bumps studio_video_edit_projects.version on an
    // INDEPENDENT line, so a render enqueued at document version V can
    // otherwise commit its output selection after the document moved to
    // V+n. Inside THIS transaction (the owning selection commit), any
    // video_edit node whose selected run changed must still name a render
    // job whose queue-time document version equals the CURRENT version -
    // unless the node data carries an explicit run-bound historical claim
    // (vedHistoricalSelection === selectedRunId), the documented contract
    // for deliberate history selection. Undo/history restores of a snapshot
    // carrying that marker re-assert exactly the same documented claim.
    {
      const oldNodes = new Map((oldGraph?.nodes ?? []).map((n: any) => [n.id, n]));
      for (const node of graph.nodes ?? []) {
        if ((node.data as { kind?: string } | undefined)?.kind !== "video_edit") continue;
        const prev = oldNodes.get(node.id) as { data?: Record<string, unknown> } | undefined;
        const prevSel = (prev?.data as { selectedRunId?: unknown } | undefined)?.selectedRunId ?? null;
        const nextSel = (node.data as { selectedRunId?: unknown } | undefined)?.selectedRunId ?? null;
        if (prevSel === nextSel || typeof nextSel !== "string" || !nextSel) continue;
        const job = (
          await tx
            .select({ projectVersion: studioVedRenderJobs.projectVersion })
            .from(studioVedRenderJobs)
            .where(
              and(
                eq(studioVedRenderJobs.workflowId, workflow.id),
                eq(studioVedRenderJobs.nodeId, node.id),
                eq(studioVedRenderJobs.outputRunId, nextSel),
              ),
            )
            .limit(1)
        )[0];
        if (!job) continue; // not a VED render-job run: canonical rules own it
        const vedRow = (
          await tx
            .select({ version: studioVideoEditProjects.version })
            .from(studioVideoEditProjects)
            .where(
              and(eq(studioVideoEditProjects.workflowId, workflow.id), eq(studioVideoEditProjects.nodeId, node.id)),
            )
            .for("update")
            .limit(1)
        )[0];
        const currentVedVersion = vedRow?.version ?? 0;
        const historical =
          (node.data as { vedHistoricalSelection?: unknown } | undefined)?.vedHistoricalSelection === nextSel;
        if (!historical && currentVedVersion !== job.projectVersion) {
          throw new StudioError(
            409,
            "ved_output_stale",
            "編集が進んだため、このレンダリング結果は出力に自動選択されませんでした。履歴から明示的に選択してください。",
          );
        }
      }
    }
    const rows = await tx
      .update(studioWorkflows)
      .set({ name, graph, version: workflow.version + 1, updatedAt: new Date() })
      .where(and(eq(studioWorkflows.id, workflow.id), eq(studioWorkflows.version, Number(body.expectedVersion))))
      .returning();
    if (!rows.length)
      throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
    return rows;
  });
  return { workflow: toWorkflowFull(updated[0], saleCapOf(deps)) };
}

// PATCH /api/studio/workflows/:id (dashboard rename)
export async function renameWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  body: { name?: unknown },
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
  await requireNotSuspended(user.id);
  if (workflow.status !== "active")
    throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 200) : "";
  if (!name) throw new StudioError(400, "invalid_request", "名前を入力してください。");
  const updated = await db
    .update(studioWorkflows)
    .set({ name, version: workflow.version + 1, updatedAt: new Date() })
    .where(eq(studioWorkflows.id, workflow.id))
    .returning();
  return { workflow: toWorkflowFull(updated[0], saleCapOf(deps)) };
}

// DELETE /api/studio/workflows/:id
export async function deleteWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  log?: AppLogger,
): Promise<{ ok: true }> {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ削除できます。");
  await requireNotSuspended(user.id);
  // Atomic delete under the fence (HIS v6 blocker 7 + v7 blocker 2): the
  // reference inventory, active-run check and deletable set are computed
  // INSIDE the tx behind the per-user advisory fence - a concurrent editor
  // save on ANY of the owner's workflows takes the same advisory lock, so
  // nothing can add a durable VED/graph ref between inventory and delete.
  const deletable = await db.transaction(async (tx: any) => {
    await lockGraphAssetReferences(tx, user.id, workflow.id, []);
    const activeRuns = await tx
      .select({
        id: studioNodeRuns.id,
        blocked: studioNodeRuns.reconcileBlocked,
        reason: studioNodeRuns.reconcileReason,
        status: studioNodeRuns.status,
      })
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.workflowId, workflow.id),
          inArray(studioNodeRuns.status, ["queued", "running", "recovery_required"]),
        ),
      );
    if (
      activeRuns.some(
        (r: any) =>
          r.status === "recovery_required" ||
          (r.blocked &&
            (r.reason?.startsWith("llm_finalization_blocked:") || r.reason?.startsWith("llm_outcome_unknown:"))),
      )
    )
      throw new StudioError(
        409,
        "workflow_running",
        "実行結果と料金の確認が必要なため削除できません。確認が終わるまで結果と記録を保持しています。",
      );
    if (activeRuns.length)
      throw new StudioError(
        409,
        "workflow_running",
        "実行中のワークフローは削除できません。完了してから削除してください。",
      );
    // R2 bytes: this workflow's asset objects are removed with it, except any
    // still referenced by another of the owner's workflow graphs (asset reuse)
    // or VED documents.
    const assets = await tx
      .select({ id: studioAssets.id, objectKey: studioAssets.objectKey })
      .from(studioAssets)
      .where(eq(studioAssets.workflowId, workflow.id));
    const others = await tx
      .select({ id: studioWorkflows.id, graph: studioWorkflows.graph })
      .from(studioWorkflows)
      .where(and(eq(studioWorkflows.ownerId, user.id), ne(studioWorkflows.id, workflow.id)));
    const referenced = new Set<string>();
    for (const o of others) for (const id of graphAssetIds(o.graph as StudioGraph)) referenced.add(id);
    for (const o of others) for (const vid of await vedWorkflowAssetIds(tx, o.id)) referenced.add(vid); // VED documents in other workflows may reference this workflow's assets
    // Cross-workflow references BLOCK the delete (HIS v8 blocker 6): the
    // studioAssets.workflowId ON DELETE CASCADE would remove asset ROWS the
    // referencing workflow's graph/VED docs still need, and
    // currentGeneratedReferences depends on the run+source workflow rows the
    // same cascade removes. Fail closed under the fence instead of breaking
    // provenance; retention/re-homing is a design decision, flagged in the
    // packet, never guessed here.
    const blocked = assets.filter((a: any) => referenced.has(a.id));
    if (blocked.length)
      throw new StudioError(
        409,
        "assets_in_use",
        "このワークフローの素材は他のワークフローから参照されているため削除できません。参照元を先に変更してください。",
      );
    await tx.delete(studioVideoEditProjects).where(eq(studioVideoEditProjects.workflowId, workflow.id)); // VED project rows belong to this workflow
    await tx.delete(studioWorkflows).where(eq(studioWorkflows.id, workflow.id));
    return assets.filter((a: any) => !referenced.has(a.id));
  });
  for (const a of deletable) {
    try {
      await deleteObject(a.objectKey);
    } catch {
      log?.error({ key: a.objectKey }, "workflow delete: asset bytes retained");
    }
  }

  return { ok: true };
}

// POST /api/studio/workflows/:id/copy
export async function copyWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  log?: AppLogger,
  opts?: { reuseExisting?: boolean },
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  let workflow = await loadWorkflow(id);
  if (workflow && workflow.ownerId !== user.id) workflow = await publishedWorkflow(workflow);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await accessFor(user, workflow, deps.billing);
  if (!canRun(access)) throw accessError(access); // paid: purchase first; copies carry no royalty (PRD 5.2); suspended workflows cannot be copied (accessFor)
  // CVS #83 (tester): the shared-link auto-copy is idempotent. With
  // reuseExisting a reload or double-fire mid-copy returns the copy that is
  // already there instead of making a second one. Opt-in only: editor
  // duplicate flows intentionally create additional copies. The pre-check is
  // a fast path; the in-transaction recheck under a per-(user, source)
  // advisory lock closes the race.
  class CopyReused extends Error {
    constructor(public copyId: string) {
      super("copy_reused");
    }
  }

  const findExistingCopyId = async (tx?: any): Promise<string | null> => {
    const q = sql`SELECT id FROM studio_workflows WHERE owner_id=${user.id} AND copied_from_id=${id}::uuid AND status='active' ORDER BY created_at LIMIT 1`;
    const rows: any[] = tx ? await tx.execute(q) : await db.execute(q);
    return rows[0] ? String(rows[0].id) : null;
  };
  if (opts?.reuseExisting) {
    const existingId = await findExistingCopyId();
    if (existingId) {
      const existing = await loadWorkflow(existingId);
      if (existing) return { workflow: toWorkflowFull(existing as never, saleCapOf(deps)) };
    }
  }

  // Remap referenced upload assets: a copy must not keep the creator's
  // asset ids (the copier could never run those references). Each
  // referenced asset the copier does not own is byte-copied to a new
  // object + row owned by the copier; missing assets are dropped.
  const sourceGraph = (workflow.graph as StudioGraph) ?? { nodes: [], edges: [] };
  const isOwnerCopy = workflow.ownerId === user.id;
  // VED documents: owner copies clone the seller's live rows (read in-tx
  // under FOR UPDATE); marketplace copies MUST read the immutable publication
  // snapshot, never the seller's current rows (HIS v5 review). The snapshot
  // is immutable, so the pre-tx read is authoritative for marketplace copies.
  const vedSnapshotDocs: VedNodeDocument[] = !isOwnerCopy
    ? ((workflow as { videoEdits?: VedNodeDocument[] | null }).videoEdits ?? [])
    : [];
  // NOTE: the license id is computed per attempt from est.wf inside the
  // retry loop below (HIS v9) - the pre-loop row can be a stale publication.
  // Stable estimate + in-tx recheck + bounded retry (HIS v7 blocker 3). For a
  // NON-OWNER copy the source graph/name/VED docs come SOLELY from the
  // authorized immutable publication (HIS v8 blocker 1): the live seller row
  // is locked in-tx only to recheck that the authorized listing+fingerprint
  // are still current - its graph is never cloned.
  class CopyEstimateRetry extends Error {}

  const VED_COPY_FONT_MAX_BYTES = 16 * 1024 * 1024; // = VED_MAX_FONT_BYTES (ved-render-bounds.ts); twin kept by review, this module cannot import the page bundle
  // Bounded read of a stored object's actual bytes (HIS v15: cross-owner
  // font clones re-hash the real bytes against the document pin before
  // storing - row metadata alone is not evidence).
  const readStoredBytes = async (objectKey: string, maxBytes: number): Promise<Buffer> => {
    const st = studioStorage();
    if (!st) throw new StudioError(503, "storage_unavailable", "ストレージが利用できません。");
    const out = await st.s3.send(new GetObjectCommand({ Bucket: st.bucket, Key: objectKey }));
    if (!out.Body) throw new StudioError(502, "storage_read_failed", "保存データを読み取れませんでした。");
    const chunks: Buffer[] = [];
    let seen = 0;
    for await (const chunk of out.Body as NodeJS.ReadableStream) {
      seen += (chunk as Buffer).byteLength;
      if (seen > maxBytes) throw new StudioError(502, "storage_read_failed", "保存データが上限を超えています。");
      chunks.push(chunk as Buffer);
    }

    return Buffer.concat(chunks, seen);
  };
  const estimateCopy = async () => {
    let wf = await loadWorkflow(id);
    if (!wf) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
    if (wf.ownerId !== user.id) {
      wf = await publishedWorkflow(wf);
      if (!wf) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
    }

    const vedPreRead: VedNodeDocument[] =
      wf.ownerId === user.id
        ? await db
            .select({
              nodeId: studioVideoEditProjects.nodeId,
              document: studioVideoEditProjects.document,
              editRevision: studioVideoEditProjects.editRevision,
            })
            .from(studioVideoEditProjects)
            .where(eq(studioVideoEditProjects.workflowId, wf.id))
        : ((wf as { videoEdits?: VedNodeDocument[] | null }).videoEdits ?? []);
    const graphRefs = graphAssetIds((wf.graph as StudioGraph) ?? { nodes: [], edges: [] }); // HIS v9: the full house inventory - node assetIds, version strips and capabilityInputs, not only node.data.assetId
    const vedRefs = [
      ...new Set(vedPreRead.flatMap((d) => vedDocumentAssetIds(d.document as { mediaAssets?: unknown }))),
    ];
    const refs = [...new Set([...graphRefs, ...vedRefs])];
    const found = refs.length ? await db.select().from(studioAssets).where(inArray(studioAssets.id, refs)) : [];
    const toClone = found.filter((a) => a.userId !== user.id);
    // Owned-font pins (HIS arch B copy ruling): every contentId the copied
    // documents pin, with the pinned digest, so cross-owner copies clone the
    // EXACT pinned bytes into copier ownership - never an upstream
    // re-acquisition, never a seller-private render-time read.
    const fontPins = new Map<string, string>(); // contentId -> pinned sha256
    for (const d of vedPreRead) {
      const fonts =
        (d.document as { fonts?: Array<{ assets?: Array<{ contentId?: string; sha256?: string }> }> })?.fonts ?? [];
      for (const f of fonts)
        for (const a of f.assets ?? []) {
          if (a?.contentId && a?.sha256) fontPins.set(a.contentId, a.sha256);
        }
    }

    const fontFound = fontPins.size
      ? await db
          .select()
          .from(studioVedFontContents)
          .where(inArray(studioVedFontContents.id, [...fontPins.keys()]))
      : [];
    const fontsToClone = fontFound.filter((c) => c.userId !== user.id && c.state === "active");
    return {
      wf,
      graphRefs,
      vedRefs,
      refs,
      found,
      toClone,
      fontPins,
      fontFound,
      fontsToClone,
      bytes: toClone.reduce((n, a) => n + a.sizeBytes, 0) + fontsToClone.reduce((n, c) => n + c.sizeBytes, 0),
    };
  };
  let row: WorkflowRow | null = null;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    const est = await estimateCopy();
    // Authoritative for THIS attempt: owner copies recheck est.wf against the
    // locked row by version; marketplace copies by listing+fingerprint. All
    // license/import metadata comes from it, never the pre-loop row.
    const licenseId =
      est.wf.entitlementWorkflowId ?? (!isOwnerCopy && workflowRequiresPurchase(est.wf) ? est.wf.id : null);
    const { found, toClone, fontPins, fontsToClone } = est;
    const byId = new Map(found.map((a) => [a.id, a]));
    const missing = est.refs.filter((r) => !byId.has(r));
    if (missing.length)
      throw new StudioError(
        400,
        "copy_refs_unavailable",
        `参照アセットが${missing.length}件見つからないためコピーできません。`,
      );
    // Only assets owned by the SOURCE workflow owner (or already the copier)
    // may be cloned - save-time validation guarantees graph refs are
    // owner-authorized; re-checked here and again in-tx under the fence.
    for (const a of found) {
      if (a.userId !== user.id && a.userId !== workflow.ownerId)
        throw new StudioError(403, "forbidden", "コピー元のアセット参照が不正です。");
    }

    // Font pins must resolve to ACTIVE content owned by the source owner or
    // the copier, and the row's server-computed digest must equal the
    // document pin - a drifted/missing pin aborts the copy truthfully.
    for (const [cid, pinSha] of fontPins) {
      const c = est.fontFound.find((r) => r.id === cid);
      if (!c || c.state !== "active")
        throw new StudioError(400, "copy_refs_unavailable", "参照フォントが見つからないためコピーできません。");
      if (c.sha256 !== pinSha)
        throw new StudioError(409, "font_pin_mismatch", "フォントのピンと所有コンテンツが一致しません。");
      if (c.userId !== user.id && c.userId !== workflow.ownerId)
        throw new StudioError(403, "forbidden", "コピー元のフォント参照が不正です。");
    }

    // Same-owner graph copies need no new bytes, lifetime extension or upload
    // policy. Cross-owner copies remain gated: they create retained objects.
    if ((toClone.length || fontsToClone.length) && process.env.STUDIO_ASSET_WRITES_ENABLED !== "1")
      throw new StudioError(503, "asset_writes_disabled", "素材の保存・コピーは現在確認中です。");
    const copyPlan = toClone.length || fontsToClone.length ? await deps.billing.getPlanState(user.id) : null;
    const copyExpiresAt = copyPlan?.planKey ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const assetIdMap = new Map<string, string>(); // original asset id -> copier-owned clone id (graph + VED remap)
    const fontContentIdMap = new Map<string, string>(); // source font content id -> copier-owned content id (clone or copier dedup)
    const createdCopyObjects: string[] = []; // rollback manifest, THIS attempt (HIS v8 blocker 4)
    const duplicateCopyObjects: string[] = []; // winner-reuse duplicates: deleted post-commit (HIS v16 group 4)
    let copyCallbackRejected = false;
    const copyInTransaction = async (tx: any) => {
      // CVS #83: idempotent shared-link auto-copy - serialize concurrent
      // copies of the SAME source by the SAME user, then recheck inside the
      // lock; the loser reuses the winner's committed row. Same-source
      // concurrent copies always take the same quota path, so lock ordering
      // against the fences below stays consistent.
      if (opts?.reuseExisting) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id + ":shared-copy:" + est.wf.id},0))`,
        );
        const existingId = await findExistingCopyId(tx);
        if (existingId) throw new CopyReused(existingId);
      }

      // For quota copies these locks were already taken by beforeUserLock.
      // For no-quota copies this is the outermost admission boundary.
      await fenceVedAccountMutation(tx, user.id);
      // License fence FIRST (restored v7 behavior): the entitlement advisory
      // serializes this copy against revocation (HIS v8 blocker 3).
      if (licenseId) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id + ":" + licenseId},0))`);
        if (!(await deps.billing.hasWorkflowPurchase(user.id, licenseId))) throw accessError("none");
      }

      // Asset fence in house order (user advisory, then sorted workflow
      // locks). Owner copies: the copier-scoped fence discovers every ref
      // (all owner-scoped). Cross-owner copies: the admission guard covers
      // the source + generated source workflows with a FOR SHARE identity
      // re-read and per-owner guard - a copier-scoped discovery would lock
      // nothing of the seller's (HIS v8 blocker 3).
      if (isOwnerCopy) {
        await lockGraphAssetReferences(tx, user.id, est.wf.id, est.refs);
      } else {
        await guardAdmissionAssets(tx, user.id, est.wf.id, found, isAdminUser(user));
      }

      // Locked LIVE row: for owner copies the authoritative graph; for
      // marketplace copies ONLY a recheck that the authorized publication is
      // still the current one (never a clone source).
      const [locked] = await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id, est.wf.id)).for("update");
      if (!locked) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      let sourceGraph: StudioGraph;
      let sourceName: string;
      let vedSourceDocs: VedNodeDocument[];
      if (isOwnerCopy) {
        sourceGraph = (locked.graph as StudioGraph) ?? { nodes: [], edges: [] };
        sourceName = locked.name;
        vedSourceDocs = await tx
          .select({ nodeId: studioVideoEditProjects.nodeId, document: studioVideoEditProjects.document })
          .from(studioVideoEditProjects)
          .where(eq(studioVideoEditProjects.workflowId, est.wf.id))
          .for("update"); // locked: a concurrent VED edit cannot race the clone
      } else {
        if (
          locked.visibility !== "public" ||
          locked.status !== "active" ||
          locked.marketplaceListingId !== est.wf.marketplaceListingId ||
          locked.marketplaceFingerprint !== est.wf.marketplaceFingerprint
        ) {
          throw new CopyEstimateRetry(); // the authorized publication changed: re-estimate from the new view
        }

        sourceGraph = (est.wf.graph as StudioGraph) ?? { nodes: [], edges: [] }; // IMMUTABLE publication graph
        sourceName = est.wf.name;
        vedSourceDocs = (est.wf as { videoEdits?: VedNodeDocument[] | null }).videoEdits ?? []; // IMMUTABLE publication VED docs
      }

      const authGraphRefs = graphAssetIds(sourceGraph); // same full inventory as the estimate (drift recheck below compares them)
      const authVedRefs = [
        ...new Set(vedSourceDocs.flatMap((d) => vedDocumentAssetIds(d.document as { mediaAssets?: unknown }))),
      ];
      const authRefs: string[] = [...new Set([...authGraphRefs, ...authVedRefs])];
      const authFound = authRefs.length
        ? await tx.select().from(studioAssets).where(inArray(studioAssets.id, authRefs))
        : [];
      const authById = new Map<string, typeof studioAssets.$inferSelect>(authFound.map((a: any) => [a.id, a]));
      const authToClone = authFound.filter((a: any) => a.userId !== user.id);
      // Authoritative FONT inventory under the SAME fence (HIS v15 final
      // blocker): pins re-collected from the LOCKED source docs (owner copy:
      // re-read live project rows in-tx; marketplace: the immutable snapshot
      // already fenced by listing+fingerprint above), rows re-read FOR SHARE,
      // bytes folded into the drift predicate - media-only arithmetic made
      // every font-bearing cross-owner copy fail deterministically.
      let authVedDocs = vedSourceDocs;
      if (isOwnerCopy) {
        authVedDocs = await tx
          .select({
            nodeId: studioVideoEditProjects.nodeId,
            document: studioVideoEditProjects.document,
            editRevision: studioVideoEditProjects.editRevision,
          })
          .from(studioVideoEditProjects)
          .where(eq(studioVideoEditProjects.workflowId, est.wf.id));
      }

      const authFontPins = new Map<string, string>();
      for (const d of authVedDocs) {
        const fonts =
          (d.document as { fonts?: Array<{ assets?: Array<{ contentId?: string; sha256?: string }> }> })?.fonts ?? [];
        for (const f of fonts)
          for (const a of f.assets ?? []) {
            if (a?.contentId && a?.sha256) authFontPins.set(a.contentId, a.sha256);
          }
      }

      const authFontRows = authFontPins.size
        ? await tx
            .select()
            .from(studioVedFontContents)
            .where(inArray(studioVedFontContents.id, [...authFontPins.keys()]))
            .for("share")
        : [];
      const authFontById = new Map<string, typeof studioVedFontContents.$inferSelect>(
        authFontRows.map((c: any) => [c.id, c]),
      );
      const authFontsToClone = authFontRows.filter((c: any) => c.userId !== user.id && c.state === "active");
      const authFontBytes = authFontsToClone.reduce((n: number, c: any) => n + c.sizeBytes, 0);
      const authBytes = authToClone.reduce((n: number, a: any) => n + a.sizeBytes, 0) + authFontBytes;
      // Recheck: the estimate this attempt's quota admission used must equal
      // the authoritative inventory under the fence - media AND fonts.
      const estRefSet = new Set(est.refs);
      const estFontSet = new Set(est.fontPins.keys());
      const drift =
        authRefs.length !== est.refs.length ||
        authRefs.some((r) => !estRefSet.has(r)) ||
        authBytes !== est.bytes ||
        authRefs.some((r) => !authById.has(r)) ||
        authFontPins.size !== est.fontPins.size ||
        [...authFontPins.keys()].some((k) => !estFontSet.has(k) || est.fontPins.get(k) !== authFontPins.get(k)) ||
        [...authFontPins.entries()].some(([cid, pin]) => {
          const c = authFontById.get(cid);
          return (
            !c || c.state !== "active" || c.sha256 !== pin || (c.userId !== user.id && c.userId !== locked.ownerId)
          );
        }) ||
        (isOwnerCopy && locked.version !== est.wf.version);
      if (drift) throw new CopyEstimateRetry();
      // Full owned-reference guard over the COMPLETE inventory incl. VED-only
      // refs (HIS v6 blocker 4 + v7 blocker 3). Cross-owner copies already ran
      // the admission guard above; owner copies run it here.
      if (isOwnerCopy) {
        for (const owner of new Set<string>(authFound.map((a: any) => a.userId as string))) {
          const ownerRows = authFound.filter((a: any) => a.userId === owner);
          await guardOwnedAssetReferences(
            owner,
            ownerRows.map((a: any) => a.id),
            {
              loadAssets: async () => ownerRows,
              generatedCurrent: (gen: Parameters<typeof currentGeneratedReferences>[2]) =>
                currentGeneratedReferences(tx, owner, gen, est.wf.id, isAdminUser(user)),
            },
          );
        }
      }

      for (const a of authFound as any[]) {
        if (a.entitlementWorkflowId && !(await deps.billing.hasWorkflowPurchase(user.id, a.entitlementWorkflowId)))
          throw accessError("none");
      }

      const graph: StudioGraph = JSON.parse(JSON.stringify(sourceGraph));
      if (
        graph.nodes.some(
          (n) =>
            n.data?.assetId !== undefined &&
            n.data.assetId !== "" &&
            (typeof n.data.assetId !== "string" || !authById.has(n.data.assetId)),
        )
      )
        throw new StudioError(400, "copy_refs_unavailable", "参照アセットを確認できないためコピーできません。");
      const cloneAsset = async (tx: any, refId: string): Promise<string> => {
        const cached = assetIdMap.get(refId);
        if (cached) return cached; // dedup: one byte copy per source asset per copy (HIS v8 blocker 4)
        const asset = authById.get(refId)!;
        if (asset.userId === user.id) {
          assetIdMap.set(refId, refId);
          return refId;
        } // identity entry: copier-owned refs pass through (HIS v6 blocker 3)

        const ext = asset.objectKey.split(".").pop() ?? "bin";
        const newKey = `studio-uploads/${user.id}/${randomUUID()}.${ext}`;
        if (process.env.STUDIO_ASSET_WRITES_ENABLED !== "1")
          throw new StudioError(503, "asset_writes_disabled", "素材の保存・コピーは現在確認中です。");
        await copyObject(asset.objectKey, newKey);
        createdCopyObjects.push(newKey);
        const [copied] = await tx
          .insert(studioAssets)
          .values({
            workflowId: null,
            runId: null,
            userId: user.id,
            kind: asset.kind,
            source: "upload",
            ...workflowCopyAcquisition(asset.id, est.wf.id, new Date()),
            entitlementWorkflowId: licenseId,
            objectKey: newKey,
            fileName: asset.fileName,
            contentType: asset.contentType,
            sizeBytes: asset.sizeBytes,
            expiresAt: copyExpiresAt,
            contentSha256: asset.contentSha256,
            mediaMetadata: asset.mediaMetadata,
          })
          .returning();
        assetIdMap.set(refId, copied.id);
        return copied.id;
      };
      for (const node of graph.nodes) {
        let cloned = false;
        const refId = node.data?.assetId;
        if (refId) {
          const mapped = await cloneAsset(tx, refId);
          if (mapped !== refId) {
            node.data.assetId = mapped;
            cloned = true;
          }
        }

        // capabilityInputs $asset references remap through the same map
        // (HIS v9: they are part of the house ref inventory); $result refs
        // degrade to "unresolved" for the copier, matching canonical.
        const params = node.data?.parameters as { capabilityInputs?: unknown } | undefined;
        if (params?.capabilityInputs !== undefined) {
          const rewritten = rewriteCapabilityAssetIds(params.capabilityInputs, assetIdMap);
          if (rewritten !== undefined) params.capabilityInputs = rewritten;
        }

        if (cloned) delete (node.data as { assetVersionIds?: unknown }).assetVersionIds; // ANN: the clone starts a fresh version line
      }

      // VED-referenced assets not present in any graph node also need
      // copier-owned clones (same rules as graph refs).
      for (const refId of authVedRefs) {
        if (authById.has(refId)) await cloneAsset(tx, refId);
      }

      // Cross-owner font clones (HIS arch B copy ruling + v15 corrections):
      // clone the EXACT pinned bytes into copier ownership under the same
      // locks/quota/rollback semantics as media, from the AUTHORITATIVE
      // in-tx inventory. The source object's ACTUAL BYTES are re-read and
      // re-hashed against the document pin before storing. The destination
      // key is unique PER ATTEMPT, so rollback cleanup can never delete an
      // object another committed copy/acquire owns. Dedup conflict reuses
      // the winner row and marks only THIS attempt's object for cleanup.
      for (const src of authFontsToClone) {
        const pin = authFontPins.get(src.id)!;
        const bytes = await readStoredBytes(src.objectKey, VED_COPY_FONT_MAX_BYTES);
        if (createHash("sha256").update(bytes).digest("hex") !== pin) {
          throw new StudioError(409, "font_pin_mismatch", "フォントの実バイトがピンと一致しないためコピーできません。");
        }

        // Same-owner dedup: ACTIVE row reused directly. A TOMBSTONED row
        // (unique user+sha) is revived onto THIS attempt's object under the
        // same advisory fencing acquire uses (HIS v16 group 4) - previously
        // this fell through to the insert, conflicted, and 500'd.
        const ownAny = await tx
          .select({
            id: studioVedFontContents.id,
            state: studioVedFontContents.state,
            objectKey: studioVedFontContents.objectKey,
          })
          .from(studioVedFontContents)
          .where(and(eq(studioVedFontContents.userId, user.id), eq(studioVedFontContents.sha256, pin)))
          .limit(1);
        if (ownAny.length && ownAny[0].state === "active") {
          fontContentIdMap.set(src.id, ownAny[0].id);
          continue;
        }

        const newKey = `studio-ved-fonts/${user.id}/copies/${randomUUID()}.woff2`;
        await putBytes(newKey, bytes, "font/woff2");
        if (ownAny.length) {
          // Revive the tombstoned dedup row onto this attempt's object; the
          // old tombstoned key is reclaimed by the fenced reconciler.
          const revived = await tx
            .update(studioVedFontContents)
            .set({
              state: "active",
              objectKey: newKey,
              sizeBytes: bytes.length,
              expandedBytes: src.expandedBytes,
              sourceUrl: src.sourceUrl,
              license: src.license,
            })
            .where(and(eq(studioVedFontContents.id, ownAny[0].id), eq(studioVedFontContents.state, "tombstoned")))
            .returning({ id: studioVedFontContents.id });
          if (!revived.length)
            throw new StudioError(
              409,
              "version_conflict",
              "他の変更と競合しました。最新の内容を読み込み直してください。",
            );
          createdCopyObjects.push(newKey); // rollback manifest: ONLY this attempt's own object
          fontContentIdMap.set(src.id, revived[0].id);
          continue;
        }

        const inserted = await tx
          .insert(studioVedFontContents)
          .values({
            userId: user.id,
            sha256: pin,
            sizeBytes: bytes.length,
            expandedBytes: src.expandedBytes,
            container: src.container,
            objectKey: newKey,
            sourceUrl: src.sourceUrl,
            license: src.license,
            state: "active",
          })
          .onConflictDoNothing()
          .returning({ id: studioVedFontContents.id });
        if (inserted.length) {
          createdCopyObjects.push(newKey); // rollback manifest: ONLY this attempt's own object
          fontContentIdMap.set(src.id, inserted[0].id);
        } else {
          // Concurrent same-owner copy won the dedup race: reuse its row.
          // Our object is unreferenced - deleted post-commit on success
          // (duplicateCopyObjects), retained for the reconciler on unknown
          // outcome (HIS v16 group 4: it used to leak until the age sweep).
          const winner = await tx
            .select({ id: studioVedFontContents.id })
            .from(studioVedFontContents)
            .where(
              and(
                eq(studioVedFontContents.userId, user.id),
                eq(studioVedFontContents.sha256, pin),
                eq(studioVedFontContents.state, "active"),
              ),
            )
            .limit(1);
          if (!winner.length) throw new StudioError(500, "font_dedup", "フォントのコピーに失敗しました。");
          duplicateCopyObjects.push(newKey);
          fontContentIdMap.set(src.id, winner[0].id);
        }
      }

      const [inserted] = await tx
        .insert(studioWorkflows)
        .values({
          ownerId: user.id,
          name: `${sourceName} (コピー)`.slice(0, 200),
          graph,
          visibility: "private",
          priceCredits: 0,
          copiedFromId: est.wf.id,
          entitlementWorkflowId: licenseId,
          importedListingId: est.wf.marketplaceListingId ?? null,
          importedFingerprint: est.wf.marketplaceFingerprint ?? null, // attempt-authoritative publication identity (HIS v9)
        })
        .returning();
      const activeNodeIds = new Set((graph.nodes ?? []).filter((n) => n.data?.kind === "video_edit").map((n) => n.id));
      const vedDocsToClone = vedSourceDocs.filter((d) => activeNodeIds.has(d.nodeId));
      if (vedDocsToClone.length)
        await cloneVideoEditDocumentsForCopy(
          tx,
          user,
          inserted.id,
          vedDocsToClone,
          assetIdMap,
          activeNodeIds,
          fontContentIdMap,
        ); // remaps asset ids + metadata identity, validates each document
      return inserted;
    };
    const checkedCopy = async (tx: any) => {
      try {
        return await copyInTransaction(tx);
      } catch (error) {
        copyCallbackRejected = true;
        throw error;
      }
    };
    try {
      // Font-only cross-owner copies ALSO take the shared quota path (HIS
      // v16 group 4): est.bytes already includes the font clone bytes, and
      // the per-user advisory serialization is not optional for any branch
      // that stages font objects.
      row =
        est.toClone.length || est.fontsToClone.length
          ? await withStorageQuota(deps.billing, user.id, est.bytes, checkedCopy, {
              beforeUserLock: async (tx: any) => {
                await fenceVedAccountMutation(tx, user.id);
                if (licenseId)
                  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id + ":" + licenseId},0))`);
              },
            })
          : await db.transaction(checkedCopy);
      // Winner-reuse duplicates (below) are unreferenced after a successful
      // commit: delete them now, best-effort; the fenced orphan reconciler
      // is the durable backstop.
      for (const key of duplicateCopyObjects) {
        try {
          await deleteObject(key);
        } catch {
          /* reconciler sweep */
        }
      }
    } catch (error) {
      if (error instanceof CopyEstimateRetry) continue; // recheck precedes all byte copies; this attempt copied nothing
      if (error instanceof CopyReused) {
        // A concurrent auto-copy won; reuse its committed row. The callback
        // rejected, so this attempt committed nothing - clean its staged bytes.
        for (const key of [...createdCopyObjects, ...duplicateCopyObjects]) {
          try {
            await deleteObject(key);
          } catch {
            /* reconciler sweep */
          }
        }

        row = (await loadWorkflow(error.copyId)) as typeof row;
        break;
      }

      // Rollback manifest (HIS v8 blocker 4): a rejected callback means COMMIT
      // was never attempted -> clean this attempt's bytes. An error after the
      // callback returned has unknown commit outcome -> RETAIN and log, and
      // the per-attempt flag is never carried into another attempt.
      for (const key of [...createdCopyObjects, ...duplicateCopyObjects]) {
        // Duplicates are attempt-owned and unreferenced under EVERY outcome;
        // on a rejected callback they are cleaned here, on unknown outcome
        // they are still safe to delete (no committed row can name a
        // fresh-uuid key from a rolled-back transaction) - but retain them
        // with the manifest for conservative reconciliation parity.
        if (!copyCallbackRejected) {
          log?.error({ key }, "copy outcome unknown; bytes retained for reconciliation");
          continue;
        }

        try {
          await deleteObject(key);
        } catch {
          log?.error({ key }, "copy rollback cleanup unresolved; bytes retained");
        }
      }

      throw error;
    }
  }

  if (!row)
    throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
  return { workflow: toWorkflowFull(row, saleCapOf(deps)) };
}

// POST /api/studio/workflows/:id/publish
export async function publishWorkflow(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  body: {
    visibility?: unknown;
    priceCredits?: unknown;
    priceJpy?: unknown;
    displayName?: unknown;
    usageReward?: unknown;
  },
  log?: AppLogger,
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ公開設定できます。");
  await requireNotSuspended(user.id);
  if (
    workflow.entitlementWorkflowId &&
    !(await deps.billing.hasWorkflowPurchase(user.id, workflow.entitlementWorkflowId))
  )
    throw accessError("none");
  if (workflow.status === "suspended")
    throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
  if (workflow.entitlementWorkflowId)
    throw new StudioError(403, "import_publication_unavailable", "購入したワークフローの再公開は現在利用できません。");
  const visibility = body.visibility === "public" ? "public" : body.visibility === "private" ? "private" : null;
  if (!visibility) throw new StudioError(400, "invalid_request", "visibility は public または private です。");
  // SUB: sharing is never a priced sale. Reject stale clients trying to
  // sell instead of silently changing their intent. Optional rewards stay.
  // Mirrors the publish route gate (routes.ts workflow_sales_removed); workflow
  // sales are ended (money-stripe.ts workflowCheckoutCapability hard-false).
  if (
    (body.priceJpy !== undefined && body.priceJpy !== 0) ||
    (body.priceCredits !== undefined && body.priceCredits !== 0)
  )
    throw new StudioError(400, "workflow_sales_removed", "ワークフローの価格は設定できません。");
  const cashPriceUpdate = { priceCredits: 0 };
  const rawUsageReward = body.usageReward;
  if (rawUsageReward !== undefined && typeof rawUsageReward !== "boolean")
    throw new StudioError(400, "invalid_request", "usageReward は真偽値です。");
  const usageRewardUpdate = rawUsageReward === undefined ? {} : { usageReward: rawUsageReward };
  // Public attribution is ALWAYS the account name (user instruction 2026-11-07,
  // iMessage phonemsg-01M6VXN3SADCKPF2GR6HDZXHG5): the publish dialog no longer
  // collects an author name; any displayName field in the body is ignored.
  const accountName = (user.name ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .trim()
    .slice(0, 100);
  const displayNameUpdate = { creatorDisplayName: accountName ? accountName : null };
  // Atomic optimistic concurrency (same contract as the save route): the version
  // guard is inside the UPDATE, so a concurrent save cannot be overwritten by a
  // publish that loaded a stale version.
  // Stable estimate + in-tx recheck + bounded retry (HIS v7 blocker 1). The
  // estimate includes VED refs, so a VED-only generated publish takes the
  // quota path too; the tx re-derives the authoritative set UNDER the fence
  // and refuses to proceed on any drift instead of copying with a wrong
  // quota admission.
  class PublishEstimateRetry extends Error {}

  const estimatePublish = async () => {
    const wf = await loadWorkflow(id);
    if (!wf) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
    const vedRows =
      visibility === "public"
        ? await db
            .select({
              nodeId: studioVideoEditProjects.nodeId,
              document: studioVideoEditProjects.document,
              editRevision: studioVideoEditProjects.editRevision,
            })
            .from(studioVideoEditProjects)
            .where(eq(studioVideoEditProjects.workflowId, id))
        : [];
    // Same active-node filter as the in-tx authoritative path (HIS v8
    // blocker 5): estimate and recheck must measure the SAME inventory or the
    // drift check would loop on stale rows of deleted/re-kinded nodes.
    const estActiveNodeIds = new Set(
      ((wf.graph as StudioGraph)?.nodes ?? []).filter((n) => n.data?.kind === "video_edit").map((n) => n.id),
    );
    const activeVedRows = vedRows.filter((r) => estActiveNodeIds.has(r.nodeId));
    const refs = [
      ...graphAssetIds(wf.graph as StudioGraph),
      ...new Set(activeVedRows.flatMap((r) => vedDocumentAssetIds(r.document as { mediaAssets?: unknown }))),
    ];
    const assets =
      visibility === "public" && refs.length
        ? await db.select().from(studioAssets).where(inArray(studioAssets.id, refs))
        : [];
    const generated = assets.filter((a) => a.source === "generated");
    return { wf, refs, assets, generated, bytes: generated.reduce((n, a) => n + a.sizeBytes, 0) };
  };
  const createdPublicationObjects: string[] = [];
  let rows: WorkflowRow[] | null = null;
  for (let attempt = 0; attempt < 3 && !rows; attempt++) {
    // Per-attempt outcome tracking (HIS v8 blocker 5): a previous attempt's
    // rejected callback must NEVER authorize byte cleanup for a later
    // attempt's unknown commit outcome.
    let callbackRejected = false;
    createdPublicationObjects.length = 0;
    const est = await estimatePublish();
    const estRefSet = new Set(est.refs);
    const publishTransaction = async (tx: any) => {
      await fenceVedAccountMutation(tx, user.id);
      // House lock order (HIS v7 blocker 1): user advisory FIRST, then
      // workflow rows in ASCENDING id order - identical to saveWorkflow /
      // guardAdmissionAssets. Re-entrant when withStorageQuota already holds
      // the advisory lock this tx.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
      const workflowLocks = [
        ...new Set([est.wf.id, ...est.generated.map((a) => a.workflowId).filter((x): x is string => !!x)]),
      ].sort();
      for (const lockId of workflowLocks)
        await tx.execute(sql`SELECT id FROM studio_workflows WHERE id = ${lockId} FOR UPDATE`);
      // Locked re-read: the authoritative graph/version + VED rows.
      const [locked] = await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id, est.wf.id));
      if (!locked) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const draftVedRows =
        visibility === "public"
          ? await tx
              .select({
                nodeId: studioVideoEditProjects.nodeId,
                document: studioVideoEditProjects.document,
                editRevision: studioVideoEditProjects.editRevision,
              })
              .from(studioVideoEditProjects)
              .where(eq(studioVideoEditProjects.workflowId, est.wf.id))
              .for("update") // locked: a concurrent VED edit cannot race the snapshot
          : [];
      // Active-node filter (HIS v8 blocker 5): only documents whose node is
      // an ACTIVE video_edit node in the LOCKED graph enter the fingerprint/
      // snapshot - stale rows of deleted/re-kinded nodes never publish.
      const activeVedNodeIds = new Set(
        ((locked.graph as StudioGraph)?.nodes ?? [])
          .filter((n: any) => n.data?.kind === "video_edit")
          .map((n: any) => n.id),
      );
      const activeVedRows = draftVedRows.filter((r: any) => activeVedNodeIds.has(r.nodeId));
      // Strict structural validation over the LOCKED documents (HIS v9 host
      // remainder): the immutable publication snapshot never carries a
      // document the edit path would have rejected.
      for (const r of activeVedRows) validateDocument(r.document);
      const authRefs: string[] = [
        ...graphAssetIds(locked.graph as StudioGraph),
        ...new Set<string>(
          activeVedRows.flatMap((r: any) => vedDocumentAssetIds(r.document as { mediaAssets?: unknown })),
        ),
      ];
      const authAssets =
        visibility === "public" && authRefs.length
          ? await tx.select().from(studioAssets).where(inArray(studioAssets.id, authRefs))
          : [];
      // Missing refs fail closed in every mix (HIS v8 blocker 5), not only
      // when generated refs exist.
      if (visibility === "public" && new Set(authRefs).size !== authAssets.length) {
        throw new StudioError(400, "copy_refs_unavailable", "参照アセットを確認できないため公開できません。");
      }

      const authGenerated = authAssets.filter((a: any) => a.source === "generated");
      const authBytes = authGenerated.reduce((n: number, a: any) => n + a.sizeBytes, 0);
      // Recheck BEFORE any quota-carrying copy: version, ref set, generated
      // bytes and source-workflow set must equal the estimate this attempt's
      // quota admission used. Any drift retries with a fresh estimate.
      const estWorkflowLockSet = new Set(workflowLocks);
      const drift =
        locked.version !== est.wf.version ||
        authRefs.length !== est.refs.length ||
        authRefs.some((r) => !estRefSet.has(r)) ||
        authBytes !== est.bytes ||
        authGenerated.some((a: any) => a.workflowId && !estWorkflowLockSet.has(a.workflowId));
      if (drift) throw new PublishEstimateRetry();

      const vedRevisionHash = createHash("sha256")
        .update(JSON.stringify(activeVedRows.map((r: any) => [r.nodeId, r.editRevision]).sort()))
        .digest("hex");
      const publishState = {
        ...est.wf,
        ...cashPriceUpdate,
        ...(visibility === "public" ? { ...displayNameUpdate, ...usageRewardUpdate } : {}),
      };
      const fingerprint = publicationFingerprint(publishState, vedRevisionHash);
      let publication: { id: string } | undefined;
      const needsPublication =
        visibility === "public" && (est.wf.marketplaceFingerprint !== fingerprint || !est.wf.marketplaceListingId);
      if (needsPublication) {
        const snapshotGraph: StudioGraph = JSON.parse(JSON.stringify(locked.graph));
        const pinned = new Map<string, string>();
        // Admission guard over ALL refs (HIS v8 blocker 5): upload-only VED
        // refs get the same staleness/expiry/ownership/current-ACL validation
        // as generated refs; an empty set skips only the byte pinning below.
        if (authAssets.length) {
          await guardAdmissionAssets(tx, user.id, est.wf.id, authAssets, false);
        }

        if (authGenerated.length) {
          if (process.env.STUDIO_ASSET_WRITES_ENABLED !== "1")
            throw new StudioError(503, "asset_writes_disabled", "素材の保存・コピーは現在確認中です。");
          for (const asset of authGenerated) {
            if (asset.userId !== user.id || asset.entitlementWorkflowId)
              throw new StudioError(403, "forbidden", "公開元の素材を確認できません。");
            const key = `studio-publications/${user.id}/${randomUUID()}.${asset.objectKey.split(".").pop() ?? "bin"}`;
            createdPublicationObjects.push(key);
            await copyObject(asset.objectKey, key);
            const [copy] = await tx
              .insert(studioAssets)
              .values({
                userId: user.id,
                workflowId: null,
                runId: null,
                source: "upload",
                kind: asset.kind,
                ...workflowCopyAcquisition(asset.id, est.wf.id, new Date()),
                entitlementWorkflowId: asset.entitlementWorkflowId,
                objectKey: key,
                fileName: asset.fileName,
                contentType: asset.contentType,
                sizeBytes: asset.sizeBytes,
                contentSha256: asset.contentSha256,
                mediaMetadata: asset.mediaMetadata,
                expiresAt: asset.expiresAt,
              })
              .returning();
            pinned.set(asset.id, copy.id);
          }

          for (const node of snapshotGraph.nodes)
            if (node.data.assetId && pinned.has(node.data.assetId)) node.data.assetId = pinned.get(node.data.assetId)!;
        }

        // Immutable VED snapshot (HIS v5 review): the publication carries the
        // video-edit documents as of publish, with generated refs rewritten to
        // their pinned publication copies. Marketplace copies read THIS, never
        // the seller's live rows.
        const videoEdits: Array<{ nodeId: string; document: unknown }> = [];
        for (const r of activeVedRows as any[]) {
          const document = JSON.parse(JSON.stringify(r.document)) as { mediaAssets?: Array<{ assetId?: unknown }> };
          if (Array.isArray(document.mediaAssets))
            for (const ref of document.mediaAssets) {
              if (ref && typeof ref.assetId === "string" && pinned.has(ref.assetId))
                ref.assetId = pinned.get(ref.assetId)!;
            }
          // NEW-candidate notice normalization (HIS v21 remaining finding):
          // the publication snapshot is a NEW immutable artifact, so its
          // notices are rewritten from the authoritative seller-owned rows
          // and the exact normalized document is size-admitted BEFORE the
          // snapshot persists. A legacy/incomplete row fails the publish
          // closed (409) instead of snapshooting incomplete notices; already
          // published history is never rewritten.
          const normalized = await normalizeCandidateFontNotices(tx, user.id, document);
          validateDocument(normalized);
          videoEdits.push({ nodeId: r.nodeId, document: normalized });
        }

        [publication] = await tx
          .insert(studioMarketplacePublications)
          .values({
            workflowId: est.wf.id,
            publishedVersion: locked.version,
            publishedFingerprint: fingerprint,
            graph: snapshotGraph,
            name: locked.name,
            creatorDisplayName: publishState.creatorDisplayName,
            videoEdits,
          })
          .returning({ id: studioMarketplacePublications.id });
        if (!publication) throw new StudioError(500, "publish_failed", "公開に失敗しました。");
        // Authoritative font pins for the immutable snapshot (HIS v15: the
        // publication's declared content survives seller-side deletion via
        // these rows, not a substring scan). Every contentId the snapshot
        // names must still be an ACTIVE row owned by the publishing seller.
        {
          const pubFontIds = new Set<string>();
          for (const d of videoEdits ?? []) {
            const fonts = (d.document as { fonts?: Array<{ assets?: Array<{ contentId?: string }> }> })?.fonts ?? [];
            for (const f of fonts) for (const a of f.assets ?? []) if (a?.contentId) pubFontIds.add(a.contentId);
          }

          for (const cid of pubFontIds) {
            const row = (
              await tx
                .select({
                  userId: studioVedFontContents.userId,
                  state: studioVedFontContents.state,
                  sha256: studioVedFontContents.sha256,
                  license: studioVedFontContents.license,
                })
                .from(studioVedFontContents)
                .where(eq(studioVedFontContents.id, cid))
                .for("share")
                .limit(1)
            )[0];
            if (!row || row.state !== "active" || row.userId !== user.id) {
              throw new StudioError(409, "font_unavailable", "公開するフォントが利用できません。");
            }

            // Same complete-artifact gate as save (HIS v20 finding 4): an
            // immutable publication snapshot must not carry a legacy/
            // incomplete notice; re-acquire migrates the row truthfully
            // instead of rewriting the historical artifact silently.
            if (!isCompleteFontNoticeArtifact(row.license, row.sha256)) {
              throw new StudioError(
                409,
                "font_reacquire_required",
                "公開するフォントのライセンス情報が不完全です。エディターで開き直すと自動で移行されます。",
              );
            }

            await tx
              .insert(studioVedFontPublicationPins)
              .values({ publicationId: publication.id, contentId: cid })
              .onConflictDoNothing();
          }
        }
      }

      const updated = await tx
        .update(studioWorkflows)
        .set({
          ...(publication
            ? {
                marketplaceListingId: publication.id,
                marketplaceVersion: locked.version,
                marketplaceFingerprint: fingerprint,
              }
            : {}),
          // SUB: publishing or hiding never creates a priced workflow sale.
          visibility,
          ...cashPriceUpdate,
          ...(visibility === "public" ? { ...displayNameUpdate, ...usageRewardUpdate } : {}),
          publishedAt: visibility === "public" ? (est.wf.publishedAt ?? new Date()) : est.wf.publishedAt,
          version: locked.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(studioWorkflows.id, est.wf.id), eq(studioWorkflows.version, locked.version)))
        .returning();
      if (!updated.length)
        throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
      return updated;
    };
    const checkedPublish = async (tx: any) => {
      try {
        return await publishTransaction(tx);
      } catch (error) {
        callbackRejected = true;
        throw error;
      }
    };
    try {
      rows = est.generated.length
        ? await withStorageQuota(deps.billing, user.id, est.bytes, checkedPublish, {
            beforeUserLock: async (tx: any) => {
              await fenceVedAccountMutation(tx, user.id);
            },
          })
        : await db.transaction(checkedPublish);
    } catch (error) {
      if (error instanceof PublishEstimateRetry) continue; // no bytes copied yet: the recheck precedes all pinning
      // The callback rejecting means COMMIT was never attempted. Any error
      // after callback return has unknown commit outcome: retain bytes.
      for (const key of createdPublicationObjects) {
        if (!callbackRejected) {
          log?.error({ key }, "publication outcome unknown; bytes retained for reconciliation");
          continue;
        }

        try {
          await deleteObject(key);
        } catch {
          log?.error({ key }, "publication rollback cleanup unresolved; bytes retained");
        }
      }

      throw error;
    }
  }

  if (!rows)
    throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
  rows[0].shareId = await ensureShareId(rows[0]);
  return { workflow: toWorkflowFull(rows[0], saleCapOf(deps)) };
}

// GET /api/studio/marketplace
export async function browseMarketplace(
  _user: SessionUser | null,
  deps: StudioAppDeps,
): Promise<{ workflows: WorkflowRestricted[] }> {
  const rows = await db
    .select()
    .from(studioWorkflows)
    .where(and(eq(studioWorkflows.visibility, "public"), eq(studioWorkflows.status, "active")))
    .orderBy(desc(studioWorkflows.publishedAt))
    .limit(50);
  const published = await Promise.all(rows.map(publishedWorkflow));
  return {
    workflows: published
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => toWorkflowRestricted(r, saleCapOf(deps))),
  };
}

// GET /api/studio/shared/:id
export async function getSharedWorkflow(
  session: SessionUser | null,
  deps: StudioAppDeps,
  id: string,
  ip?: string,
  log?: AppLogger,
): Promise<{ workflow: WorkflowFull | WorkflowRestricted; access: string; canCopy: boolean }> {
  let workflow = await loadWorkflow(id);
  if (workflow && workflow.ownerId !== session?.id) workflow = await publishedWorkflow(workflow);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  const access = await accessFor(session, workflow, deps.billing);
  if (access === "none") throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== session?.id) {
    // ACC (user 2026-11-07): prospective aggregate view count. Fire-and-forget;
    // a counting failure never blocks the page, and viewer identity stays internal.
    void db
      .insert(studioWorkflowViews)
      .values({ workflowId: workflow.id, viewerId: session?.id ?? null, viewerIp: String(ip ?? "").slice(0, 100) })
      .catch((e: unknown) => log?.warn({ err: e }, "workflow view count write failed"));
  }

  if (canRun(access)) {
    return { workflow: toWorkflowFull(workflow, saleCapOf(deps)), access: "granted", canCopy: !!session };
  }

  return { workflow: toWorkflowRestricted(workflow, saleCapOf(deps)), access, canCopy: false };
}

// POST /api/studio/shared/:id/report
export async function reportWorkflow(
  session: SessionUser | null,
  _deps: StudioAppDeps,
  id: string,
  body: { reason?: unknown },
  ip?: string,
): Promise<{ status: 201; body: { report: { id: string; status: string } } }> {
  const workflow = await loadWorkflow(id);
  if (!workflow || workflow.visibility !== "public" || workflow.status !== "active")
    throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (!reportLimit(String(ip ?? "unknown")))
    throw new StudioError(429, "rate_limited", "通報の送信が多すぎます。しばらく待ってからお試しください。");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 2000)
    throw new StudioError(400, "invalid_request", "通報理由を2000文字以内で入力してください。");
  const [report] = await db
    .insert(studioReports)
    .values({
      workflowId: workflow.id,
      reporterUserId: session?.id ?? null,
      reporterIp: String(ip ?? "").slice(0, 100),
      reason,
    })
    .returning();
  return { status: 201, body: { report: { id: report.id, status: "received" } } };
}

// GET /api/studio/catalog - THE catalog application function: the HTTP route
// and the MCP get_catalog tool both call this, so plan-gated model projection
// and the upload policy can never diverge between surfaces.
export async function getCatalog(user: SessionUser | null, _deps?: StudioAppDeps) {
  await refreshAdminState();
  const catalog = studioCatalog();
  if (user && planValueEnabled(user.id)) {
    const plans = await db.execute(
      sql`SELECT plan_key FROM studio_billing_customers WHERE user_id=${user.id} AND plan_current_period_end>now()`,
    );
    if (plans[0]?.plan_key !== "plan_pro")
      catalog.models = catalog.models.map((m) =>
        m.maxPreview
          ? {
              ...m,
              executable: false,
              disabledReason: "このモデルにはMaxプランが必要です。",
              accessRestriction: "max_required",
            }
          : m,
      );
  }

  return { ...catalog, uploadPolicy: uploadPolicyProjection() };
}

// NEW-CAPABILITY (MCP-composed, no HTTP anchor). Read-side node inspection
// composed over the regular getWorkflow above plus the server catalog: same
// ACL and DTO source, added connection/model detail. No SOC contract deps.
export async function inspectWorkflowNode(user: SessionUser, deps: StudioAppDeps, id: string, nodeId: string) {
  await requireAppSubscription(deps.billing, user.id);
  const { workflow } = await getWorkflow(user, deps, id);
  const graph = workflow.graph as StudioGraph;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) throw new StudioError(404, "node_not_found", "ノードが見つかりません。");
  const endpointOf = (otherId: string) => {
    const n = graph.nodes.find((x) => x.id === otherId);
    return n
      ? { id: n.id, label: n.data.label, kind: n.data.kind, ...(n.data.modelId ? { modelId: n.data.modelId } : {}) }
      : { id: otherId };
  };
  const incoming = graph.edges.filter((e) => e.target === nodeId).map((e) => ({ edge: e, from: endpointOf(e.source) }));
  const outgoing = graph.edges.filter((e) => e.source === nodeId).map((e) => ({ edge: e, to: endpointOf(e.target) }));
  const model = node.data.modelId ? studioModel(node.data.modelId) : null;
  return {
    node,
    model: model
      ? publicModelData({
          id: model.id,
          label: model.label,
          kind: model.kind,
          parameters: model.parameters,
          capabilities: model.capabilities,
        })
      : null,
    incoming,
    outgoing,
  };
}

// NEW-CAPABILITY (MCP-composed, no HTTP anchor). The ops only COMPUTE a
// replacement graph from the current one; the actual write delegates to
// saveWorkflow above, so optimistic versioning (409), validateGraph, asset
// guards, entitlement/suspension checks and the edits-never-invalidate-
// outputs rule are inherited, not reimplemented.
export async function applyGraphOperations(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  body: { ops?: unknown; expectedVersion?: unknown },
): Promise<{ workflow: WorkflowFull }> {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
  const graph = applyOperations(workflow.graph as StudioGraph, body.ops as Parameters<typeof applyOperations>[1]);
  return saveWorkflow(user, deps, id, { graph, expectedVersion: body.expectedVersion });
}

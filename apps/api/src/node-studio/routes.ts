import{publicationFingerprint,publishedWorkflow}from"./marketplace-publications.js";
import { registerAssetReuseRoutes } from './asset-reuse-routes.js';
import { registerNodeHistoryRoutes } from "./history-routes.js";
// /api/studio routes for the node-studio revamp. Registered by the lead's
// staging entry: registerNodeStudioRoutes(app, { billing }).
// Contract: docs/node-studio/coordination.md. Access rules: access.ts.
// Money paths go through the injected BillingService only (node-billing owns
// ledger/purchases); this module never imports payment code.
import { graphAssetIds, lockGraphAssetReferences, guardGraphAssetReferences, guardAdmissionAssets, currentGeneratedReferences } from "./graph-asset-references.js";
import { registerAssetLibraryRoutes } from "./asset-library-routes.js";
import { registerAssetDeleteRoutes } from "./asset-delete-routes.js";
import { registerAssetMediaRoutes } from "./asset-media-route.js";
import { uploadAcquisition, workflowCopyAcquisition } from "./asset-provenance.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioMarketplacePublications, studioAssets, studioNodeRuns, studioReports, studioUserSuspensions, studioWorkflows, studioWorkflowViews } from "../db/node-studio-schema.js";
import { users } from "../db/schema.js";
import { workflowRequiresPurchase, accessError, accessFor, canRun, canView, getSessionUser, isAdminUser, loadWorkflow, lookupStudioWorkflow, requireAdmin, requireNotSuspended, requireUser, toWorkflowFull, toWorkflowRestricted, type SessionUser, type WorkflowRow, ensureShareId } from "./access.js";
import { unimplementedBilling, type BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioCatalog, studioModel } from "./catalog.js";
import { isOperationModel } from "./operations.js";
import { validateContainedComposeParameters, containedComposeConfigured, composeAdmissionBlocked, validateSeedanceQuoteInput, validateOperationQuoteInput, validateSunoQuoteInput, resolveVoiceQuotePrompt, resolveMentionQuote, quoteBindingHash, lockWorkflowForOutput, runCurrentForNode, startNodeRun, startStudioRunner, withStorageQuota } from "./execution.js";
import { findSavedPaymentMethod } from "../node-billing/recovery.js";
import { composeEnabled } from "./compose.js";
import { studioRunsEnabled } from "./providers/registry.js";
import { validateGraph } from "./graph.js";
import { copyObject, deleteObject, putBytes, signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody, type RunDto, type StudioGraph } from "./types.js";

import { assetMediaMetadata, inspectMediaBytes, type ContainedMediaProbe, type MediaKind } from "./media-metadata.js";
import { convertMediaBytes, type ContainedMediaConverter } from "./media-convert.js";
import { NORMALIZATION_TARGETS } from "./media-normalization.js";
export type NodeStudioDeps = { billing?: BillingService; mediaProbe?: ContainedMediaProbe; mediaConverter?: ContainedMediaConverter;
  // Cash checkout capability for sale DTOs (node-billing owns the policy/env facts; the
  // server adapter wires workflowCheckoutCapability). Absent = fail closed unavailable.
  saleCapability?: () => { enabled: boolean; note?: string | null } };
export { lookupStudioWorkflow }; // lead wires this into registerNodeBillingRoutes deps

function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof StudioError) return reply.code(error.statusCode).send(studioErrorBody(error));
  const e = error as any;
  if (e && typeof e.code === "string" && typeof e.statusCode === "number") {
    return reply.code(e.statusCode).send({ error: { code: e.code, message: String(e.message ?? "エラーが発生しました。") } });
  }
  throw error;
}

// Simple in-memory fixed-window rate limits (per instance) for public surfaces.
function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) { hits.set(key, recent); return false; }
    hits.set(key, [...recent, now]);
    return true;
  };
}
const reportLimit = rateLimiter(10, 60 * 60 * 1000);  // 10 reports/hour/IP
const uploadLimit = rateLimiter(30, 60 * 1000);       // 30 uploads/min/user

// Verify actual bytes, not just the declared mimetype (v2 security review).
function matchesMagicBytes(bytes: Buffer, mimeType: string): boolean {
  const b = bytes;
  const has = (sig: number[], offset = 0) => sig.every((v, i) => b.length > offset + i && b[offset + i] === v);
  switch (mimeType) {
    case "image/png": return has([0x89, 0x50, 0x4e, 0x47]);
    case "image/jpeg": return has([0xff, 0xd8, 0xff]);
    case "image/webp": return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x45, 0x42, 0x50], 8);
    case "image/gif": return has([0x47, 0x49, 0x46, 0x38]);
    // ISO-BMFF family (mp4/m4a/mov share the ftyp box); the contained probe
    // re-validates the actual streams, so the brand is not pinned here.
    case "video/mp4": case "video/quicktime": case "audio/mp4": case "audio/x-m4a": case "audio/m4a": return has([0x66, 0x74, 0x79, 0x70], 4);
    // EBML header covers Matroska and WebM (WebM is an EBML subset).
    case "video/x-matroska": case "video/webm": return has([0x1a, 0x45, 0xdf, 0xa3]);
    case "audio/mpeg": return has([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "audio/wav": case "audio/x-wav": case "audio/wave": return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x41, 0x56, 0x45], 8);
    case "audio/ogg": case "audio/oga": return has([0x4f, 0x67, 0x67, 0x53]);
    case "audio/aac": return has([0x41, 0x44, 0x49, 0x46]) || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0);
    // HEIF stills are ISO-BMFF too (ftyp); heic/heif/avif brands are separated
    // by the contained probe via libheif. FLAC has its own stream marker.
    case "image/heic": case "image/heif": case "image/avif": return has([0x66, 0x74, 0x79, 0x70], 4);
    case "audio/flac": case "audio/x-flac": return has([0x66, 0x4c, 0x61, 0x43]);
    default: return false;
  }
}
// Admitted upload types -> media kind. Only containers the contained probe
// (ffprobe worker) can actually parse are listed; it re-verifies bytes.
const UPLOAD_TYPES: Record<string, string> = {
  "image/png": "image", "image/jpeg": "image", "image/webp": "image", "image/gif": "image",
  "video/mp4": "video", "video/quicktime": "video", "video/x-matroska": "video", "video/webm": "video",
  "audio/mpeg": "audio", "audio/wav": "audio", "audio/x-wav": "audio", "audio/wave": "audio",
  "audio/ogg": "audio", "audio/oga": "audio", "audio/aac": "audio",
  "audio/mp4": "audio", "audio/x-m4a": "audio", "audio/m4a": "audio",
  // Containers no model slot consumes directly: admitted, stored as-is and
  // transcoded behind the scenes (media-normalization.ts).
  "image/heic": "image", "image/heif": "image", "image/avif": "image",
  "audio/flac": "audio", "audio/x-flac": "audio",
};
// m4a aliases share the mp4 container; wav/oga aliases share the canonical
// container types the provider input rules (execution.ts MEDIA_RULES) match.
const CANONICAL_UPLOAD_TYPE: Record<string, string> = { "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/oga": "audio/ogg", "audio/x-flac": "audio/flac" };
// Per-kind upload caps mirror the largest provider input limits (MEDIA_RULES:
// seedance frames 30MB, reference audio 15MB, reference video 200MB).
const UPLOAD_KIND_MAX_BYTES: Record<string, number> = { image: 30_000_000, audio: 15_000_000, video: 200_000_000 };
const UPLOAD_EXT: Record<string, string> = { "video/quicktime": "mov", "video/x-matroska": "mkv", "audio/mp4": "m4a" };

async function runDto(run: typeof studioNodeRuns.$inferSelect, retainedPreview=false): Promise<RunDto> {
  // Poll/start may hold a pre-save row; re-read durable invalidation so a
  // concurrent edit/revert cannot mask the monotonic invalidated flag.
  const [persisted] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, run.id)).limit(1);
  if (persisted) run = persisted;
  const workflow = await loadWorkflow(run.workflowId);
  const graph = workflow?.graph as StudioGraph | undefined;
  const current = !!graph && runCurrentForNode(graph, graph.nodes.find((n) => n.id === run.nodeId), run);
  let output: unknown = run.output ?? undefined;
  if (output && typeof output === "object") { // internal reconciliation markers never leak to the client
    const { composeSweepDone, composeSweepCheckedAt, composeHost, composePid, composeWorkDir, ...rest } = output as Record<string, unknown>;
    output = rest;
  }
  // Retained media requires a surviving, unexpired asset row. Never resurrect
  // swept media from legacy output JSON after its asset row was removed.
  if(retainedPreview&&output&&typeof output==="object"){const {assets,...rest}=output as Record<string,unknown>;output=rest;}
  const rows = await db.select().from(studioAssets).where(eq(studioAssets.runId, run.id));
  if (rows.length) {
    const assets = [];
    for (const a of rows) {
      if(retainedPreview&&a.expiresAt&&a.expiresAt.getTime()<=Date.now())continue;
      assets.push({ id: a.id, kind: a.kind, name: a.fileName, mimeType: a.contentType, sizeBytes: a.sizeBytes, mediaMetadata: assetMediaMetadata(a), stale: a.stale || !current, url: await signedGetUrl(a.objectKey, 3600), downloadUrl: await signedGetUrl(a.objectKey, 3600, `asset-${a.id.slice(0,8)}.${a.contentType === "video/mp4" ? "mp4" : a.contentType === "image/png" ? "png" : a.contentType === "image/jpeg" ? "jpg" : a.contentType === "image/webp" ? "webp" : a.contentType === "image/gif" ? "gif" : a.contentType === "audio/ogg" ? "ogg" : a.contentType === "audio/aac" ? "aac" : a.contentType === "audio/mp4" ? "m4a" : a.contentType === "audio/mpeg" ? "mp3" : a.contentType === "audio/wav" ? "wav" : "bin"}`), expiresAt: a.expiresAt?.toISOString() ?? null });
    }
    output = { ...(typeof output === "object" && output ? output as object : {}), assets };
  }
  return {
    id: run.id, workflowId: run.workflowId, nodeId: run.nodeId, status: run.status as RunDto["status"],
    stale: !current, output, error: run.errorMessage ?? undefined, creditsCharged: run.creditsCharged,
    createdAt: run.createdAt.toISOString(), modelId: run.modelId, usagePending: run.usagePending, kieCreditsProvenance: run.kieCreditsProvenance ?? null,
    billingStatus: run.billingStatus, storageBlocked: run.storageBlocked, composePaused: run.composePaused,
  };
}

async function requireRunAccess(user: SessionUser, workflow: WorkflowRow, billing: BillingService) {
  if(workflow.ownerId!==user.id&&!isAdminUser(user))throw new StudioError(403,"import_required","公開版をコピーしてから実行してください。");
  const access = await accessFor(user, workflow, billing);
  if (!canRun(access)) throw accessError(access);
  return access;
}

export function registerNodeStudioRoutes(app: FastifyInstance, deps: NodeStudioDeps = {}) {
  const billing = deps.billing ?? unimplementedBilling;
  registerAssetLibraryRoutes(app);
  registerAssetDeleteRoutes(app);
  registerAssetReuseRoutes(app, billing);
  registerAssetMediaRoutes(app, billing);
  registerNodeHistoryRoutes(app);
  const saleCap = () => deps.saleCapability?.() ?? { enabled: false, note: "購入機能はまだ接続されていません。" };
  startStudioRunner({ billing, mediaProbe: deps.mediaProbe });

  // Catalog: server-authoritative models/node types. Public metadata only.
  app.get("/api/studio/catalog", async () => studioCatalog());

  app.get("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const rows = await db.select().from(studioWorkflows).where(eq(studioWorkflows.ownerId, user.id)).orderBy(desc(studioWorkflows.updatedAt)).limit(100);
      const result=await Promise.all(rows.map(async r=>{
        if(r.entitlementWorkflowId&&!(await billing.hasWorkflowPurchase(user.id,r.entitlementWorkflowId)))return null;
        const dto=toWorkflowFull(r,saleCap());
        if(!r.copiedFromId)return dto;
        const source=await loadWorkflow(r.copiedFromId);const publication=source?await publishedWorkflow(source):null;
        const allowed=publication?canRun(await accessFor(user,publication,billing)):false;
        return{...dto,sourcePublication:allowed&&publication?{workflowId:publication.id,listingId:publication.marketplaceListingId,hasUpdate:r.importedFingerprint!==publication.marketplaceFingerprint}:null};
      }));return { workflows: result.filter(Boolean) };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      const body = (req.body ?? {}) as { name?: unknown; graph?: unknown };
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : "無題のワークフロー";
      const graph = body.graph !== undefined ? validateGraph(body.graph) : { nodes: [], edges: [] };
      const [row] = await db.transaction(async tx=>{
        await lockGraphAssetReferences(tx,user.id,null,graphAssetIds(graph));
        await guardGraphAssetReferences(tx,user.id,graph,null);
        return tx.insert(studioWorkflows).values({ ownerId: user.id, name, graph }).returning();
      });
      return { workflow: toWorkflowFull(row, saleCap()) };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      let workflow = await loadWorkflow(req.params.id);
      if(workflow&&workflow.ownerId!==user.id&&!isAdminUser(user))workflow=await publishedWorkflow(workflow);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(user, workflow, billing);
      if (!canView(access)) throw accessError(access); // owner_suspended may view, not run/copy
      if (workflow.ownerId === user.id) workflow.shareId = await ensureShareId(workflow); // owner link gets the short alias
      // Upload-node asset metadata (capability contract v1): upload nodes
      // have no run, so the UI cannot resolve their output kind/url from run
      // DTOs after a reload. Server-side, ACL-scoped resolution only - the
      // SAME rule execution uses (caller's own asset, or the workflow
      // owner's graph-referenced asset), never a client-supplied kind, never
      // a broad asset listing. Signed url only for run-capable viewers:
      // graph-level viewers get kind/mime/size but not the content.
      const graphNodes = ((workflow.graph as StudioGraph).nodes ?? []);
      const graphUploadRefs = new Set<string>(
        graphNodes.filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string").map((n) => n.data.assetId as string),
      );
      const uploadAssets: Record<string, { id: string; kind: string; name: string; mimeType: string; sizeBytes: number; mediaMetadata?: unknown; url?: string }> = {};
      if (graphUploadRefs.size) {
        const rows = await db.select().from(studioAssets).where(inArray(studioAssets.id, [...graphUploadRefs]));
        const currentByOwner=new Map<string,Set<string>>();
        for(const owner of new Set(rows.filter(a=>a.source==="generated").map(a=>a.userId)))currentByOwner.set(owner,await currentGeneratedReferences(db,owner,rows.filter(a=>a.userId===owner&&a.source==="generated"),workflow.id,isAdminUser(user)));
        for (const a of rows) {
          if (a.stale || (a.expiresAt&&a.expiresAt.getTime()<=Date.now()) || (a.source==="generated"&&!currentByOwner.get(a.userId)?.has(a.id))) continue;
          if (a.userId !== user.id && !(a.userId === workflow.ownerId && graphUploadRefs.has(a.id))) continue;
          uploadAssets[a.id] = {
            id: a.id, kind: a.kind, name: a.fileName, mimeType: a.contentType, sizeBytes: a.sizeBytes, mediaMetadata: assetMediaMetadata(a),
            ...(canRun(access) ? { url: await signedGetUrl(a.objectKey, 3600) } : {}),
          };
        }
      }
      // usageReward is internal creator policy: exposed to the owner (and admins) only,
      // never through toWorkflowFull (which purchasers and grantees also receive).
      const ownerFields = workflow.ownerId === user.id || isAdminUser(user) ? { usageReward: workflow.usageReward ?? false } : {};
      return { workflow: { ...toWorkflowFull(workflow, saleCap()), ...ownerFields }, uploadAssets };
    } catch (e) { return handleError(reply, e); }
  });

  app.put("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
      await requireNotSuspended(user.id);
      if(workflow.entitlementWorkflowId&&!(await billing.hasWorkflowPurchase(user.id,workflow.entitlementWorkflowId)))throw accessError("none");
      if (workflow.status !== "active") throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      const body = (req.body ?? {}) as { name?: unknown; graph?: unknown; expectedVersion?: unknown };
      if (!Number.isInteger(body.expectedVersion)) throw new StudioError(400, "invalid_request", "expectedVersion が必要です。");
      const name = body.name !== undefined ? String(body.name).trim().slice(0, 200) || workflow.name : workflow.name;
      const graph = body.graph !== undefined ? validateGraph(body.graph) : (workflow.graph as StudioGraph);
      // User-ruled semantics (2026-11-08): editing a node does NOT invalidate
      // existing outputs. Previous outputs stay usable downstream until a newer
      // run of the same node supersedes them (latest-succeeded selection).
      // output_invalidated / asset.stale remain for license revocation and
      // safety paths only, never for edits. Outputs are kept non-destructively.
      // Atomic optimistic concurrency: the version guard is inside the UPDATE.
      const updated = await db.transaction(async (tx) => {
        if(workflow.entitlementWorkflowId){await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id+":"+workflow.entitlementWorkflowId},0))`);if(!(await billing.hasWorkflowPurchase(user.id,workflow.entitlementWorkflowId)))throw accessError("none");}
        await lockGraphAssetReferences(tx,user.id,workflow.id,graphAssetIds(graph));
        const oldGraph = await lockWorkflowForOutput(tx, workflow.id);
        await guardGraphAssetReferences(tx,user.id,graph,oldGraph);
        const rows = await tx.update(studioWorkflows)
          .set({ name, graph, version: workflow.version + 1, updatedAt: new Date() })
          .where(and(eq(studioWorkflows.id, workflow.id), eq(studioWorkflows.version, Number(body.expectedVersion))))
          .returning();
        if (!rows.length) throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
        return rows;
      });
      return { workflow: toWorkflowFull(updated[0], saleCap()) };
    } catch (e) { return handleError(reply, e); }
  });

  // Card actions (user 2026-11-07): lightweight rename + delete for the
  // dashboard "..." menu. Rename bumps version like any document change so an
  // open editor save conflicts instead of silently restoring the old name.
  app.patch("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
      await requireNotSuspended(user.id);
      if (workflow.status !== "active") throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      const body = (req.body ?? {}) as { name?: unknown };
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 200) : "";
      if (!name) throw new StudioError(400, "invalid_request", "名前を入力してください。");
      const updated = await db.update(studioWorkflows)
        .set({ name, version: workflow.version + 1, updatedAt: new Date() })
        .where(eq(studioWorkflows.id, workflow.id))
        .returning();
      return { workflow: toWorkflowFull(updated[0], saleCap()) };
    } catch (e) { return handleError(reply, e); }
  });

  app.delete("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ削除できます。");
      await requireNotSuspended(user.id);
      const activeRuns = await db.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.workflowId, workflow.id), inArray(studioNodeRuns.status, ["queued", "running"]))).limit(1);
      if (activeRuns.length) throw new StudioError(409, "workflow_running", "実行中のワークフローは削除できません。完了してから削除してください。");
      // R2 bytes: this workflow's asset objects are removed with it, except any
      // still referenced by another of the owner's workflow graphs (asset reuse).
      const assets = await db.select({ id: studioAssets.id, objectKey: studioAssets.objectKey }).from(studioAssets).where(eq(studioAssets.workflowId, workflow.id));
      const others = await db.select({ graph: studioWorkflows.graph }).from(studioWorkflows)
        .where(and(eq(studioWorkflows.ownerId, user.id), ne(studioWorkflows.id, workflow.id)));
      const referenced = new Set<string>();
      for (const o of others) for (const id of graphAssetIds(o.graph as StudioGraph)) referenced.add(id);
      const deletable = assets.filter((a) => !referenced.has(a.id));
      await db.delete(studioWorkflows).where(eq(studioWorkflows.id, workflow.id));
      for (const a of deletable) { try { await deleteObject(a.objectKey); } catch { req.log.error({ key: a.objectKey }, "workflow delete: asset bytes retained"); } }
      return { ok: true };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows/:id/copy", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      let workflow = await loadWorkflow(req.params.id);
      if(workflow&&workflow.ownerId!==user.id)workflow=await publishedWorkflow(workflow);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(user, workflow, billing);
      if (!canRun(access)) throw accessError(access); // paid: purchase first; copies carry no royalty (PRD 5.2); suspended workflows cannot be copied (accessFor)
      // Remap referenced upload assets: a copy must not keep the creator's
      // asset ids (the copier could never run those references). Each
      // referenced asset the copier does not own is byte-copied to a new
      // object + row owned by the copier; missing assets are dropped.
      const sourceGraph = (workflow.graph as StudioGraph) ?? { nodes: [], edges: [] };
      const graph: StudioGraph = JSON.parse(JSON.stringify(sourceGraph));
      // Classify every node, not its visible kind. Even malformed/non-UUID refs
      // are storage-bearing and must not slip through the disabled-storage lane.
      // Missing references fail the copy explicitly - never a silent paid-content loss.
      const refs = graph.nodes.map((n) => n.data?.assetId).filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v));
      const found = refs.length ? await db.select().from(studioAssets).where(inArray(studioAssets.id, [...new Set(refs)])) : [];
      const byId = new Map(found.map((a) => [a.id, a]));
      const missing = [...new Set(refs)].filter((r) => !byId.has(r));
      if (missing.length) throw new StudioError(400, "copy_refs_unavailable", `参照アセットが${missing.length}件見つからないためコピーできません。`);
      // Only assets owned by the SOURCE workflow owner (or already the copier)
      // may be cloned - save-time validation guarantees graph refs are
      // owner-authorized; re-checked here.
      for (const a of found) {
        if (a.userId !== user.id && a.userId !== workflow.ownerId) throw new StudioError(403, "forbidden", "コピー元のアセット参照が不正です。");
      }
      if(graph.nodes.some(n=>n.data?.assetId!==undefined&&n.data.assetId!==""&&(typeof n.data.assetId!=="string"||!byId.has(n.data.assetId)))) throw new StudioError(400,"copy_refs_unavailable","参照アセットを確認できないためコピーできません。");
      const toClone = found.filter((a) => a.userId !== user.id);
      // Same-owner graph copies need no new bytes, lifetime extension or upload policy.
      // Cross-owner copies remain gated because they create retained media objects.
      if(toClone.length && process.env.STUDIO_ASSET_WRITES_ENABLED!=="1")throw new StudioError(503,"asset_writes_disabled","素材の保存・コピーは現在確認中です。");
      const copyPlan=toClone.length?await billing.getPlanState(user.id):null;
      const copyExpiresAt=copyPlan?.planKey?null:new Date(Date.now()+30*24*60*60*1000);
      const totalBytes = toClone.reduce((sum, a) => sum + a.sizeBytes, 0);
      // A graph-only copy has no storage/quota dependency. Asset copies still
      // use the existing quota transaction and cannot reach it while disabled.
      const copyInTransaction = async (tx: any) => {
        const licenseId=workflow.entitlementWorkflowId??(workflow.ownerId!==user.id&&workflowRequiresPurchase(workflow)?workflow.id:null);
        if(licenseId){if(!(await billing.hasWorkflowPurchase(user.id,licenseId)))throw accessError("none");}

        if(!toClone.length){await lockGraphAssetReferences(tx,user.id,null,refs);await guardGraphAssetReferences(tx,user.id,graph,null);}
        else await guardAdmissionAssets(tx,user.id,workflow.id,found,isAdminUser(user));
        for (const node of graph.nodes) {
          const refId = node.data?.assetId;
          if (!refId) continue;
          const asset = byId.get(refId)!;
          if (asset.userId === user.id) continue;
          const ext = asset.objectKey.split(".").pop() ?? "bin";
          const newKey = `studio-uploads/${user.id}/${randomUUID()}.${ext}`;
          if (process.env.STUDIO_ASSET_WRITES_ENABLED !== "1") throw new StudioError(503, "asset_writes_disabled", "素材の保存・コピーは現在確認中です。");
          await copyObject(asset.objectKey, newKey);
          const [copied] = await tx.insert(studioAssets).values({
            workflowId: null, runId: null, userId: user.id, kind: asset.kind, source: "upload",
            ...workflowCopyAcquisition(asset.id, workflow.id, new Date()),
            entitlementWorkflowId:licenseId,
            objectKey: newKey, fileName: asset.fileName, contentType: asset.contentType, sizeBytes: asset.sizeBytes,
            expiresAt: copyExpiresAt, contentSha256: asset.contentSha256, mediaMetadata: asset.mediaMetadata,
          }).returning();
          node.data.assetId = copied.id;
        }
        const [inserted] = await tx.insert(studioWorkflows).values({
          ownerId: user.id, name: `${workflow.name} (コピー)`.slice(0, 200), graph,
          visibility: "private", priceCredits: 0, copiedFromId: workflow.id, entitlementWorkflowId:workflow.entitlementWorkflowId??(workflow.ownerId!==user.id&&workflowRequiresPurchase(workflow)?workflow.id:null), importedListingId:workflow.marketplaceListingId??null, importedFingerprint:workflow.marketplaceFingerprint??null,
        }).returning();
        return inserted;
      };
      const licenseId=workflow.entitlementWorkflowId??(workflow.ownerId!==user.id&&workflowRequiresPurchase(workflow)?workflow.id:null);
      const copy=()=>toClone.length?withStorageQuota(billing,user.id,totalBytes,copyInTransaction):db.transaction(copyInTransaction);
      const row=licenseId?await db.transaction(async licenseTx=>{
        await licenseTx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id+":"+licenseId},0))`);
        if(!(await billing.hasWorkflowPurchase(user.id,licenseId)))throw accessError("none");
        return copy();
      }):await copy();
      return { workflow: toWorkflowFull(row, saleCap()) };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows/:id/publish", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ公開設定できます。");
      await requireNotSuspended(user.id);
      if(workflow.entitlementWorkflowId&&!(await billing.hasWorkflowPurchase(user.id,workflow.entitlementWorkflowId)))throw accessError("none");
      if (workflow.status === "suspended") throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      if(workflow.entitlementWorkflowId)throw new StudioError(403,"import_publication_unavailable","購入したワークフローの再公開は現在利用できません。");
      const body = (req.body ?? {}) as { visibility?: unknown; priceCredits?: unknown; priceJpy?: unknown; displayName?: unknown; usageReward?: unknown };
      const visibility = body.visibility === "public" ? "public" : body.visibility === "private" ? "private" : null;
      if (!visibility) throw new StudioError(400, "invalid_request", "visibility は public または private です。");
      const priceCredits = body.priceCredits === undefined ? workflow.priceCredits : Number(body.priceCredits);
      if (!Number.isInteger(priceCredits) || priceCredits < 0 || priceCredits > 1_000_000) throw new StudioError(400, "invalid_request", "価格は0以上の整数クレジットです。");
      // Cash sale price (user 2026-11-04: real money replaces credit purchases).
      //   priceJpy omitted -> preserve the persisted cash price AND the legacy credit price
      //   priceJpy = 0     -> explicitly free: clears BOTH cash and legacy credit prices
      //   priceJpy = N>0   -> cash price N JPY; the legacy credit price is cleared so the
      //                       workflow can never be bought with credits instead of cash.
      // A legacy credit price is never auto-converted into cash; only this explicit
      // seller action sets or clears a cash price. Bounds mirror the schema CHECK.
      const rawPriceJpy = body.priceJpy;
      if (rawPriceJpy !== undefined && (typeof rawPriceJpy !== "number" || !Number.isSafeInteger(rawPriceJpy) || rawPriceJpy < 0 || rawPriceJpy > 1_000_000)) {
        throw new StudioError(400, "invalid_request", "現金価格は0以上1,000,000以下の整数（円）です。");
      }
      let cashPriceUpdate = rawPriceJpy === undefined
        ? {}
        : { priceJpy: rawPriceJpy as number, priceCredits: 0 };
      // Usage-reward opt-in (user-approved 2026-11-07, phonemsg-01M6VYQ45KWNA9M7B9W8HHC6JV):
      // opting in means earning from others' usage instead of a sale price, so any price
      // is cleared. Rate/funding live ONLY in node-billing/creator-rewards.ts.
      const rawUsageReward = body.usageReward;
      if (rawUsageReward !== undefined && typeof rawUsageReward !== "boolean") throw new StudioError(400, "invalid_request", "usageReward は真偽値です。");
      let usageRewardUpdate = rawUsageReward === undefined ? {} : { usageReward: rawUsageReward };
      if (rawUsageReward === true) cashPriceUpdate = { priceJpy: 0, priceCredits: 0 };
      // The two reward alternatives are mutually exclusive (user 2026-11-07,
      // phonemsg-01M6VXN3SADCKPF2GR6HDZXHG5): an explicit cash price also drops any
      // stored usage-reward opt-in, so sale price and usage reward can never stack.
      if (typeof rawPriceJpy === "number" && rawPriceJpy > 0 && rawUsageReward !== true) usageRewardUpdate = { usageReward: false };
      // Public attribution is ALWAYS the account name (user instruction 2026-11-07,
      // iMessage phonemsg-01M6VXN3SADCKPF2GR6HDZXHG5): the publish dialog no longer
      // collects an author name; any displayName field in the body is ignored.
      const accountName = (user.name ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim().slice(0, 100);
      const displayNameUpdate = { creatorDisplayName: accountName ? accountName : null };
      // Atomic optimistic concurrency (same contract as the save route): the version
      // guard is inside the UPDATE, so a concurrent save cannot be overwritten by a
      // publish that loaded a stale version.
      const draftRefs=graphAssetIds(workflow.graph as StudioGraph);
      const draftAssets=visibility==="public"&&draftRefs.length?await db.select().from(studioAssets).where(inArray(studioAssets.id,draftRefs)):[];
      const candidateFingerprint=publicationFingerprint({...workflow,...cashPriceUpdate,...(visibility==="public"?{...displayNameUpdate,...usageRewardUpdate}:{})});
      const needsPublication=visibility==="public"&&(workflow.marketplaceFingerprint!==candidateFingerprint||!workflow.marketplaceListingId);
      const generatedRefs=needsPublication?draftAssets.filter(a=>a.source==="generated"):[];
      const createdPublicationObjects:string[]=[];
      const publishTransaction=async(tx:any)=>{
      const publishState={...workflow,...cashPriceUpdate,...(visibility==="public"?{...displayNameUpdate,...usageRewardUpdate}:{})};
      if(visibility==="public"&&publishState.priceJpy==null&&publishState.priceCredits>0)throw new StudioError(409,"legacy_price_requires_choice","無料または現金価格を選択してから公開してください。");
      const fingerprint=publicationFingerprint(publishState);
      let publication:{id:string}|undefined;
      if(visibility==="public"&&(workflow.marketplaceFingerprint!==fingerprint||!workflow.marketplaceListingId)){
        const snapshotGraph:StudioGraph=JSON.parse(JSON.stringify(workflow.graph));
        if(generatedRefs.length){
          if(process.env.STUDIO_ASSET_WRITES_ENABLED!=="1")throw new StudioError(503,"asset_writes_disabled","素材の保存・コピーは現在確認中です。");
          await guardAdmissionAssets(tx,user.id,workflow.id,draftAssets,false);
          const pinned=new Map<string,string>();
          for(const asset of generatedRefs){
            if(asset.userId!==user.id||asset.entitlementWorkflowId)throw new StudioError(403,"forbidden","公開元の素材を確認できません。");
            const key=`studio-publications/${user.id}/${randomUUID()}.${asset.objectKey.split(".").pop()??"bin"}`;
            createdPublicationObjects.push(key);
            await copyObject(asset.objectKey,key);
            const [copy]=await tx.insert(studioAssets).values({userId:user.id,workflowId:null,runId:null,source:"upload",kind:asset.kind,
              ...workflowCopyAcquisition(asset.id,workflow.id,new Date()),entitlementWorkflowId:asset.entitlementWorkflowId,
              objectKey:key,fileName:asset.fileName,contentType:asset.contentType,sizeBytes:asset.sizeBytes,
              contentSha256:asset.contentSha256,mediaMetadata:asset.mediaMetadata,expiresAt:asset.expiresAt}).returning();
            pinned.set(asset.id,copy.id);
          }
          for(const node of snapshotGraph.nodes)if(node.data.assetId&&pinned.has(node.data.assetId))node.data.assetId=pinned.get(node.data.assetId)!;
        }
        [publication]=await tx.insert(studioMarketplacePublications).values({workflowId:workflow.id,publishedVersion:workflow.version, publishedFingerprint:fingerprint,graph:snapshotGraph,name:workflow.name,priceJpy:publishState.priceJpy,creatorDisplayName:publishState.creatorDisplayName}).returning({id:studioMarketplacePublications.id});
      }
      const updated=await tx.update(studioWorkflows).set({
        ...(publication?{marketplaceListingId:publication.id,marketplaceVersion:workflow.version,marketplaceFingerprint:fingerprint}:{}),
        // Visibility is not a price edit. Preserve the validated legacy price
        // when hiding a workflow so re-publication never silently makes it free.
        // An omitted priceJpy likewise preserves the persisted cash price; an explicit
        // priceJpy is the only path that changes sale pricing (and clears the legacy
        // credit price so cash is the sole purchase path).
        visibility, priceCredits: rawPriceJpy === undefined ? priceCredits : 0,
        ...cashPriceUpdate,
        ...(visibility === "public" ? { ...displayNameUpdate, ...usageRewardUpdate } : {}),
        publishedAt: visibility === "public" ? (workflow.publishedAt ?? new Date()) : workflow.publishedAt,
        version: workflow.version + 1, updatedAt: new Date(),
      }).where(and(eq(studioWorkflows.id, workflow.id), eq(studioWorkflows.version, workflow.version))).returning();
      if (!updated.length) throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
      return updated;};
      let rows:WorkflowRow[];
      let callbackRejected=false;
      const checkedPublish=async(tx:any)=>{try{return await publishTransaction(tx);}catch(error){callbackRejected=true;throw error;}};
      try { rows=generatedRefs.length?await withStorageQuota(billing,user.id,generatedRefs.reduce((n,a)=>n+a.sizeBytes,0),checkedPublish):await db.transaction(checkedPublish); }
      catch(error){
        // The callback rejecting means COMMIT was never attempted. Any error
        // after callback return has unknown commit outcome: retain bytes.
        for(const key of createdPublicationObjects){
          if(!callbackRejected){req.log.error({key},"publication outcome unknown; bytes retained for reconciliation");continue;}
          try{await deleteObject(key);}catch{req.log.error({key},"publication rollback cleanup unresolved; bytes retained");}
        }
        throw error;
      }
      rows[0].shareId = await ensureShareId(rows[0]);
      return { workflow: toWorkflowFull(rows[0], saleCap()) };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/marketplace", async (_req: any, reply) => {
    try {
      const rows = await db.select().from(studioWorkflows)
        .where(and(eq(studioWorkflows.visibility, "public"), eq(studioWorkflows.status, "active")))
        .orderBy(desc(studioWorkflows.publishedAt)).limit(50);
      const published=await Promise.all(rows.map(publishedWorkflow));
      return { workflows: published.filter((r):r is NonNullable<typeof r>=>!!r).map((r) => toWorkflowRestricted(r, saleCap())) };
    } catch (e) { return handleError(reply, e); }
  });

  // Shared link view. Restricted responses carry metadata only: never graph,
  // prompts, asset URLs or outputs (the blur is client-side; content stays here).
  app.get("/api/studio/shared/:id", async (req: any, reply) => {
    try {
      const session = await getSessionUser(req);
      let workflow = await loadWorkflow(req.params.id);
      if(workflow&&workflow.ownerId!==session?.id)workflow=await publishedWorkflow(workflow);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(session, workflow, billing);
      if (access === "none") throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== session?.id) {
        // ACC (user 2026-11-07): prospective aggregate view count. Fire-and-forget;
        // a counting failure never blocks the page, and viewer identity stays internal.
        void db.insert(studioWorkflowViews).values({ workflowId: workflow.id, viewerId: session?.id ?? null, viewerIp: String(req.ip ?? "").slice(0, 100) }).catch((e: unknown) => req.log.warn({ err: e }, "workflow view count write failed"));
      }
      if (canRun(access)) {
        return { workflow: toWorkflowFull(workflow, saleCap()), access: "granted", canCopy: !!session };
      }
      return { workflow: toWorkflowRestricted(workflow, saleCap()), access, canCopy: false };
    } catch (e) { return handleError(reply, e); }
  });

  // Anyone can report a public workflow; rate-limited per IP. Reports never
  // grant content access.
  app.post("/api/studio/shared/:id/report", async (req: any, reply) => {
    try {
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow || workflow.visibility !== "public" || workflow.status !== "active") throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (!reportLimit(String(req.ip ?? "unknown"))) throw new StudioError(429, "rate_limited", "通報の送信が多すぎます。しばらく待ってからお試しください。");
      const body = (req.body ?? {}) as { reason?: unknown };
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 2000) throw new StudioError(400, "invalid_request", "通報理由を2000文字以内で入力してください。");
      const session = await getSessionUser(req);
      const [report] = await db.insert(studioReports).values({
        workflowId: workflow.id, reporterUserId: session?.id ?? null, reporterIp: String(req.ip ?? "").slice(0, 100), reason,
      }).returning();
      return reply.code(201).send({ report: { id: report.id, status: "received" } });
    } catch (e) { return handleError(reply, e); }
  });

  // Pre-run estimate. providerCredits come from the SERVER catalog only, never
  // from the request body. Models without a verified price fail closed.
  app.post("/api/studio/workflows/:id/nodes/:nodeId/quote", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      await requireRunAccess(user, workflow, billing);
      const graph = workflow.graph as StudioGraph;
      const node = graph.nodes.find((n) => n.id === String(req.params.nodeId));
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      if (!nodeTypeDef(node.data.kind)?.executable) throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
      const normNode = normalizeNode(node); // shared defaults: estimate, binding hash and run payload agree
      const model = normNode.data.modelId ? studioModel(normNode.data.modelId) : (normNode.data.kind === "preview" ? studioModel("local/ffmpeg-compose") ?? null : null);
      if (!model || model.kind !== normNode.data.kind) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
      if (!model.executable) throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
      const seedanceContext = normNode.data.modelId === "bytedance/seedance-2-5" ? await validateSeedanceQuoteInput(user, workflow, normNode, graph) : undefined;
      const operationContext = isOperationModel(normNode.data.modelId ?? "") ? await validateOperationQuoteInput(user, workflow, normNode, graph) : undefined;
      if (normNode.data.kind === "bgm") await validateSunoQuoteInput(user, workflow, normNode, graph);
      const mentionIdentity=await resolveMentionQuote(user,workflow,normNode,graph);
      const effectivePrompt = normNode.data.kind === "voice"
        ? await resolveVoiceQuotePrompt(user, workflow, normNode, graph)
        : mentionIdentity?.compiledPrompt??(normNode.data.prompt ?? "").trim();
      const estimate = model.estimateProviderCredits?.(normNode.data.parameters ?? {}, effectivePrompt, seedanceContext ?? operationContext) ?? null;
      if (!estimate) throw new StudioError(400, "estimate_unavailable", "このモデルの料金見積もりは未確認のため、実行前のクレジット表示を用意できません。価格の確認後に有効化します。");
      if (model.execution === "local-compose") {
        validateContainedComposeParameters(normNode);
        // Free local composition (payments ruling 2026-11-04): no quote, no
        // ticket, no charge - bypass quoteGeneration/authorize/settle entirely.
        if (!deps.mediaProbe || !composeEnabled() || !(containedComposeConfigured())) throw new StudioError(503, "compose_unavailable", "合成機能は現在利用できません。しばらくしてから再度お試しください。");
        if (await composeAdmissionBlocked()) throw new StudioError(503, "compose_recovering", "合成機能は一時的に停止しています。復旧まで今しばらくお待ちください。"); // honest busy: never queue-forever
        return { quote: null, estimate: { providerCredits: 0, exact: true, source: estimate.source, basis: estimate.basis ?? null } };
      }
      if (!studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
      // Saved-PM gate (user original: generation is not possible without a valid payment
      // method set). Applies to ALL billed generation - even exact-cost runs can go
      // negative via concurrent-run exposure, and recovery needs a PM. Presence check
      // only - NOT a chargeability guarantee (auth/decline can still occur at charge
      // time; recovery handles that honestly). Free preview/local-compose is exempt.
      const savedPm = await findSavedPaymentMethod(user.id);
      if (!savedPm) throw new StudioError(402, "payment_method_required", "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。");
      const { quote } = await billing.quoteGeneration({
        userId: user.id, workflowId: workflow.id, nodeId: normNode.id, modelId: model.id,
        // exact=false (unknown cost): the quote stores ZERO credits. A computed number is
        // never issued or displayed for unknown cost (user-settled rule: cost is either
        // known exactly or unknown - no guessed middle estimate). Settle charges ACTUAL usage.
        providerCredits: estimate.exact ? estimate.providerCredits : 0, parametersHash: quoteBindingHash(workflow, normNode, normNode.data.kind === "voice" ? effectivePrompt : undefined,mentionIdentity,seedanceContext?.identity ?? operationContext?.identity),
        allowZeroEstimate: !estimate.exact,
      });
      return { quote, estimate: { providerCredits: estimate.exact ? estimate.providerCredits : 0, exact: estimate.exact, source: estimate.source, basis: estimate.basis ?? null } };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows/:id/nodes/:nodeId/run", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      await requireRunAccess(user, workflow, billing);
      const graph = workflow.graph as StudioGraph;
      const node = graph.nodes.find((n) => n.id === String(req.params.nodeId));
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      const body = (req.body ?? {}) as { quoteId?: unknown; idempotencyKey?: unknown };
      const isPreview = node.data.kind === "preview"; // ticketless 0-credit path: no quoteId
      if (!isPreview && (typeof body.quoteId !== "string" || !body.quoteId)) throw new StudioError(400, "invalid_request", "quoteId が必要です。");
      if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 200) throw new StudioError(400, "invalid_request", "idempotencyKey が必要です。");
      if (!isPreview) {
        // Re-enforce the saved-PM requirement at actual start: the quote-time check can
        // go stale (card removed within the 15-minute quote TTL). Free preview exempt.
        const savedPm = await findSavedPaymentMethod(user.id);
        if (!savedPm) throw new StudioError(402, "payment_method_required", "生成を実行するには事前にクレジットカードの登録が必要です。アカウントページからカードを登録してください。");
      }
      const run = await startNodeRun({ billing }, { user, workflow, graph, node, quoteId: isPreview ? null : String(body.quoteId), idempotencyKey: body.idempotencyKey });
      return { run: await runDto(run) };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/runs/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw new StudioError(404, "not_found", "実行が見つかりません。");
      const [run] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, req.params.id)).limit(1);
      if (!run) throw new StudioError(404, "not_found", "実行が見つかりません。");
      if (run.userId !== user.id && !isAdminUser(user)) throw new StudioError(404, "not_found", "実行が見つかりません。");
      return { run: await runDto(run) };
    } catch (e) { return handleError(reply, e); }
  });

  // Proposed addition (editor needs past outputs on canvas load): latest run per node.
  app.get("/api/studio/workflows/:id/runs", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await requireRunAccess(user, workflow, billing);
      const scoped = access === "admin";
      const rows = await db.select().from(studioNodeRuns)
        .where(scoped ? eq(studioNodeRuns.workflowId, workflow.id) : and(eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.userId, user.id)))
        .orderBy(desc(studioNodeRuns.createdAt)).limit(500);
      // Restore the latest eligible same-kind run as history, even after edits.
      // runDto independently marks semantic mismatch/invalidation stale; execution
      // input resolvers still require current currency. Never restore across a
      // removed node or a reused node id whose kind has changed (notably upload).
      const graph = workflow.graph as StudioGraph;
      const nodesById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
      const latestByNode = new Map<string, typeof rows[number]>();
      for (const run of rows) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
      const runs = [];
      for (const run of latestByNode.values()) {
        const node=nodesById.get(run.nodeId);
        if (!node || node.data.kind!==run.nodeType) continue;
        const current=runCurrentForNode(graph,node,run);
        // SAV (user 2026-11-08, phonemsg-01M6ZBN3PRVWJEJ8V7B6724FD2): a model change must NOT
        // detach the node's existing media after refresh. Succeeded runs stay listed even when
        // the current config no longer matches; runDto marks them stale, and execution input
        // resolvers still require current currency - this restore is display/history only.
        if(!current&&run.status!=="succeeded")continue;
        const dto=await runDto(run,!current);
        if(!current&&!(dto.output as any)?.text&&!(dto.output as any)?.assets?.length)continue;
        runs.push(dto);
      }
      // HIS: a user-pinned history run must survive reload even when it is not
      // the node's latest, so the editor can restore the pinned output. Same
      // kind/output guards; runDto marks non-current pins stale on its own.
      const pinnedIds = new Set<string>();
      for (const n of (graph.nodes ?? [])) { const s = (n.data as { selectedRunId?: unknown } | undefined)?.selectedRunId; if (typeof s === "string" && s) pinnedIds.add(s); }
      for (const run of rows) {
        if (!pinnedIds.has(run.id)) continue;
        if (latestByNode.get(run.nodeId)?.id === run.id) continue;
        const node = nodesById.get(run.nodeId);
        if (!node || node.data.kind !== run.nodeType || run.status !== "succeeded") continue;
        const dto = await runDto(run, false);
        if (!(dto.output as any)?.text && !(dto.output as any)?.assets?.length) continue;
        runs.push(dto);
      }
      return { runs };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/uploads", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      // Uploaded/copied media follow generated media retention (owner Nov 5):
      // free/credit-only 30 days, active subscription within its storage quota.
      if (process.env.STUDIO_UPLOADS_ENABLED !== "1") throw new StudioError(503, "uploads_disabled", "アップロード機能は現在準備中です。");
      if (!uploadLimit(user.id)) throw new StudioError(429, "rate_limited", "アップロードが多すぎます。しばらく待ってからお試しください。");
      const file = await req.file();
      if (!file) throw new StudioError(400, "invalid_request", "ファイルが必要です。");
      // FIL (user 2026-11-08): explicit owning-workflow context for the Files
      // panel. Optional; validated against the caller's own ACTIVE workflows.
      const wfField = (file.fields as any)?.workflowId;
      const wfFieldValue = Array.isArray(wfField) ? wfField[0]?.value : wfField?.value;
      let uploadedViaWorkflowId: string | null = null;
      if (wfFieldValue !== undefined && wfFieldValue !== null && wfFieldValue !== "") {
        if (typeof wfFieldValue !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wfFieldValue)) throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
        const [wf] = await db.select({ id: studioWorkflows.id }).from(studioWorkflows).where(and(eq(studioWorkflows.id, wfFieldValue), eq(studioWorkflows.ownerId, user.id), eq(studioWorkflows.status, "active"))).limit(1);
        if (!wf) throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
        uploadedViaWorkflowId = wf.id;
      }
      const declaredMime = String(file.mimetype ?? "").split(";")[0];
      const kind = UPLOAD_TYPES[declaredMime];
      if (!kind) throw new StudioError(400, "unsupported_type", "対応するファイル形式は画像（PNG/JPEG/WebP/GIF/HEIC/AVIF）・動画（MP4/MOV/MKV/WebM）・音声（MP3/WAV/M4A/AAC/OGG/FLAC）です。");
      const bytes = await file.toBuffer();
      if (!bytes.length) throw new StudioError(400, "invalid_request", "空のファイルはアップロードできません。");
      if (bytes.length > UPLOAD_KIND_MAX_BYTES[kind]) throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています（画像30MB・音声15MB・動画200MB）。");
      if (!matchesMagicBytes(bytes, declaredMime)) throw new StudioError(400, "unsupported_type", "ファイル内容が宣言された形式と一致しません。");
      const mimeType = CANONICAL_UPLOAD_TYPE[declaredMime] ?? declaredMime;
      const uploadPlan=await billing.getPlanState(user.id);
      const uploadExpiresAt=uploadPlan?.planKey?null:new Date(Date.now()+30*24*60*60*1000);
      await withStorageQuota(billing, user.id, bytes.length, async () => undefined);
      const mediaMetadata = await inspectMediaBytes(bytes, kind as MediaKind, deps.mediaProbe);
      if (mediaMetadata.status !== "verified") throw new StudioError(mediaMetadata.status === "rejected" ? 400 : 503,
        mediaMetadata.status === "rejected" ? "media_probe_rejected" : "media_probe_unavailable", "メディアの検証を完了できませんでした。");
      const ext = UPLOAD_EXT[mimeType] ?? mimeType.split("/")[1].replace("jpeg", "jpg");
      const id = randomUUID();
      const objectKey = `studio-uploads/${user.id}/${id}.${ext}`;
      await putBytes(objectKey, bytes, mimeType);
      let row: typeof studioAssets.$inferSelect;
      try {
        row = await withStorageQuota(billing, user.id, bytes.length, async (tx) => {
          const [inserted] = await tx.insert(studioAssets).values({
            workflowId: null, runId: null, userId: user.id, kind, source: "upload",
            uploadedViaWorkflowId,
            ...uploadAcquisition(new Date()),
            mediaMetadata, contentSha256: mediaMetadata.sha256,
            objectKey, fileName: String(file.filename ?? `upload.${ext}`).slice(0, 200), contentType: mimeType, sizeBytes: bytes.length,
            expiresAt: uploadExpiresAt,
          }).returning();
          return inserted;
        });
      } catch (e) {
        const { deleteObject } = await import("./storage.js");
        await deleteObject(objectKey).catch(() => {});
        throw e;
      }
      // Behind-the-scenes normalization (owner request 2026-11-08): containers
      // no model slot consumes (heic/heif/avif/webm/flac) are transcoded by the
      // contained converter into a probe-verified derivative asset linked to the
      // original. The ORIGINAL row above is always kept untouched; a conversion
      // failure never fails the upload.
      let normalization: { status: "ready" | "failed" | "unavailable"; assetId?: string } | undefined;
      const normTarget = NORMALIZATION_TARGETS[mimeType];
      if (normTarget) {
        if (!deps.mediaConverter) normalization = { status: "unavailable" };
        else try {
          const conv = await convertMediaBytes(bytes, normTarget.target, deps.mediaConverter);
          if (conv.status !== "converted") normalization = { status: "failed" };
          else {
            const dMeta = await inspectMediaBytes(conv.bytes, kind as MediaKind, deps.mediaProbe);
            if (dMeta.status !== "verified") normalization = { status: "failed" };
            else {
              const dId = randomUUID();
              const dKey = `studio-uploads/${user.id}/${dId}.${normTarget.ext}`;
              await putBytes(dKey, conv.bytes, normTarget.contentType);
              try {
                const dRow = await withStorageQuota(billing, user.id, conv.bytes.length, async (tx) => {
                  const [inserted] = await tx.insert(studioAssets).values({
                    workflowId: null, runId: null, userId: user.id, kind, source: "upload",
                    uploadedViaWorkflowId,
                    ...uploadAcquisition(new Date()),
                    normalizedFromAssetId: row.id,
                    mediaMetadata: dMeta, contentSha256: dMeta.sha256,
                    objectKey: dKey, fileName: String(file.filename ?? `upload.${normTarget.ext}`).replace(/\.[^.]+$/, "").slice(0, 190) + "." + normTarget.ext,
                    contentType: normTarget.contentType, sizeBytes: conv.bytes.length,
                    expiresAt: uploadExpiresAt,
                  }).returning();
                  return inserted;
                });
                normalization = { status: "ready", assetId: dRow.id };
              } catch (e) {
                const { deleteObject } = await import("./storage.js");
                await deleteObject(dKey).catch(() => {});
                throw e;
              }
            }
          }
        } catch { normalization = normalization ?? { status: "failed" }; }
      }
      return { asset: { id: row.id, name: row.fileName, mimeType: row.contentType, sizeBytes: row.sizeBytes, url: await signedGetUrl(row.objectKey, 7 * 24 * 3600), expiresAt: row.expiresAt?.toISOString() ?? null }, ...(normalization ? { normalization } : {}) };
    } catch (e) { return handleError(reply, e); }
  });

  // Internal operator queue. No object keys or storage credentials are exposed.
  app.get("/api/studio/admin/compose-alerts", async (req:any,reply)=>{
    try {
      requireAdmin(await requireUser(req));
      const result:any=await db.execute(sql`SELECT q.attempt_id,q.kind,q.created_at,a.run_id,a.sweep_failures,a.sweep_passes,a.sweep_error
        FROM studio_compose_operator_alerts q JOIN studio_compose_object_attempts a ON a.id=q.attempt_id
        WHERE q.resolved_at IS NULL ORDER BY q.created_at ASC LIMIT 100`);
      return {alerts:Array.isArray(result)?result:result.rows??[]};
    }catch(e){return handleError(reply,e);}
  });

  // Operator moderation (PRD 4/7.2). Admin policy = grounded existing ADMIN_EMAILS rule.
  app.get("/api/studio/admin/reports", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const rows = await db.select({ report: studioReports, workflowName: studioWorkflows.name,
        ownerId: studioWorkflows.ownerId, workflowStatus: studioWorkflows.status,
        suspendedOwnerId: studioUserSuspensions.userId })
        .from(studioReports).leftJoin(studioWorkflows, eq(studioReports.workflowId, studioWorkflows.id))
        .leftJoin(studioUserSuspensions, eq(studioUserSuspensions.userId, studioWorkflows.ownerId))
        .orderBy(desc(studioReports.createdAt)).limit(100);
      return {
        reports: rows.map(({ report, workflowName, ownerId, workflowStatus, suspendedOwnerId }) => ({
          ownerId: ownerId ?? null, workflowStatus: workflowStatus ?? null,
          ownerSuspended: ownerId ? Boolean(suspendedOwnerId) : null,
          id: report.id, workflowId: report.workflowId, workflowName: workflowName ?? null,
          reason: report.reason, status: report.status, reporterUserId: report.reporterUserId, createdAt: report.createdAt.toISOString(),
        })),
      };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/admin/workflows/:id/unpublish", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const [row] = await db.update(studioWorkflows).set({ status: "suspended", updatedAt: new Date() }).where(eq(studioWorkflows.id, workflow.id)).returning();
      return { workflow: { ...toWorkflowRestricted(row, saleCap()), status: row.status } };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/admin/users/:id/suspend", async (req: any, reply) => {
    try {
      const admin = await requireUser(req);
      requireAdmin(admin);
      const body = (req.body ?? {}) as { reason?: unknown };
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 500) throw new StudioError(400, "invalid_request", "停止理由を500文字以内で入力してください。");
      const targetId = String(req.params.id);
      const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
      if (!target) throw new StudioError(404, "not_found", "ユーザーが見つかりません。");
      await db.transaction(async tx=>{
        // Same user-first lock as save/admission. No workflow lock is taken.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${targetId}))`);
        await tx.insert(studioUserSuspensions).values({ userId: targetId, reason, suspendedBy: admin.id })
          .onConflictDoUpdate({ target: studioUserSuspensions.userId, set: { reason, suspendedBy: admin.id } });
      });
      const [suspension] = await db.select().from(studioUserSuspensions).where(eq(studioUserSuspensions.userId, targetId)).limit(1);
      return { suspension: { userId: suspension.userId, reason: suspension.reason, createdAt: suspension.createdAt.toISOString() } };
    } catch (e) { return handleError(reply, e); }
  });

  app.log.info("node-studio routes registered (/api/studio)");
}

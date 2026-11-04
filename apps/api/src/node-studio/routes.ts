// /api/studio routes for the node-studio revamp. Registered by the lead's
// staging entry: registerNodeStudioRoutes(app, { billing }).
// Contract: docs/node-studio/coordination.md. Access rules: access.ts.
// Money paths go through the injected BillingService only (node-billing owns
// ledger/purchases); this module never imports payment code.
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns, studioReports, studioUserSuspensions, studioWorkflows } from "../db/node-studio-schema.js";
import { users } from "../db/schema.js";
import { accessError, accessFor, canRun, canView, getSessionUser, isAdminUser, loadWorkflow, lookupStudioWorkflow, requireAdmin, requireNotSuspended, requireUser, toWorkflowFull, toWorkflowRestricted, type SessionUser, type WorkflowRow } from "./access.js";
import { unimplementedBilling, type BillingService } from "./billing-service.js";
import { nodeTypeDef, studioCatalog, studioModel } from "./catalog.js";
import { quoteBindingHash, startNodeRun, startStudioRunner } from "./execution.js";
import { validateGraph } from "./graph.js";
import { copyObject, putBytes, signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody, type RunDto, type StudioGraph } from "./types.js";

export type NodeStudioDeps = { billing?: BillingService };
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
    case "video/mp4": case "audio/mp4": return has([0x66, 0x74, 0x79, 0x70], 4);
    case "audio/mpeg": return has([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "audio/wav": return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x41, 0x56, 0x45], 8);
    case "audio/ogg": return has([0x4f, 0x67, 0x67, 0x53]);
    case "audio/aac": return has([0x41, 0x44, 0x49, 0x46]) || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0);
    default: return false;
  }
}
const UPLOAD_TYPES: Record<string, string> = {
  "image/png": "image", "image/jpeg": "image", "image/webp": "image", "image/gif": "image",
  "video/mp4": "video", "audio/mpeg": "audio", "audio/wav": "audio", "audio/ogg": "audio", "audio/aac": "audio", "audio/mp4": "audio",
};

async function runDto(run: typeof studioNodeRuns.$inferSelect): Promise<RunDto> {
  let output: unknown = run.output ?? undefined;
  const rows = await db.select().from(studioAssets).where(eq(studioAssets.runId, run.id));
  if (rows.length) {
    const assets = [];
    for (const a of rows) {
      assets.push({ id: a.id, kind: a.kind, name: a.fileName, mimeType: a.contentType, sizeBytes: a.sizeBytes, stale: a.stale, url: await signedGetUrl(a.objectKey, 3600), expiresAt: a.expiresAt?.toISOString() ?? null });
    }
    output = { ...(typeof output === "object" && output ? output as object : {}), assets };
  }
  return {
    id: run.id, workflowId: run.workflowId, nodeId: run.nodeId, status: run.status as RunDto["status"],
    output, error: run.errorMessage ?? undefined, creditsCharged: run.creditsCharged,
    createdAt: run.createdAt.toISOString(), modelId: run.modelId, usagePending: run.usagePending,
  };
}

async function requireRunAccess(user: SessionUser, workflow: WorkflowRow, billing: BillingService) {
  const access = await accessFor(user, workflow, billing);
  if (!canRun(access)) throw accessError(access);
  return access;
}

export function registerNodeStudioRoutes(app: FastifyInstance, deps: NodeStudioDeps = {}) {
  const billing = deps.billing ?? unimplementedBilling;
  startStudioRunner({ billing });

  // Catalog: server-authoritative models/node types. Public metadata only.
  app.get("/api/studio/catalog", async () => studioCatalog());

  app.get("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const rows = await db.select().from(studioWorkflows).where(eq(studioWorkflows.ownerId, user.id)).orderBy(desc(studioWorkflows.updatedAt)).limit(100);
      return { workflows: rows.map(toWorkflowFull) };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      const body = (req.body ?? {}) as { name?: unknown; graph?: unknown };
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : "無題のワークフロー";
      const graph = body.graph !== undefined ? validateGraph(body.graph) : { nodes: [], edges: [] };
      const [row] = await db.insert(studioWorkflows).values({ ownerId: user.id, name, graph }).returning();
      return { workflow: toWorkflowFull(row) };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(user, workflow, billing);
      if (!canView(access)) throw accessError(access); // owner_suspended may view, not run/copy
      return { workflow: toWorkflowFull(workflow) };
    } catch (e) { return handleError(reply, e); }
  });

  app.put("/api/studio/workflows/:id", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
      await requireNotSuspended(user.id);
      if (workflow.status !== "active") throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      const body = (req.body ?? {}) as { name?: unknown; graph?: unknown; expectedVersion?: unknown };
      if (!Number.isInteger(body.expectedVersion)) throw new StudioError(400, "invalid_request", "expectedVersion が必要です。");
      const name = body.name !== undefined ? String(body.name).trim().slice(0, 200) || workflow.name : workflow.name;
      const graph = body.graph !== undefined ? validateGraph(body.graph) : (workflow.graph as StudioGraph);
      // Atomic optimistic concurrency: the version guard is inside the UPDATE.
      const updated = await db.update(studioWorkflows)
        .set({ name, graph, version: workflow.version + 1, updatedAt: new Date() })
        .where(and(eq(studioWorkflows.id, workflow.id), eq(studioWorkflows.version, Number(body.expectedVersion))))
        .returning();
      if (!updated.length) throw new StudioError(409, "version_conflict", "他の変更と競合しました。最新の内容を読み込み直してください。");
      return { workflow: toWorkflowFull(updated[0]) };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows/:id/copy", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(user, workflow, billing);
      if (!canRun(access)) throw accessError(access); // paid: purchase first; copies carry no royalty (PRD 5.2); suspended workflows cannot be copied (accessFor)
      // Remap referenced upload assets: a copy must not keep the creator's
      // asset ids (the copier could never run those references). Each
      // referenced asset the copier does not own is byte-copied to a new
      // object + row owned by the copier; missing assets are dropped.
      const sourceGraph = (workflow.graph as StudioGraph) ?? { nodes: [], edges: [] };
      const graph: StudioGraph = JSON.parse(JSON.stringify(sourceGraph));
      let droppedAssetRefs = 0;
      for (const node of graph.nodes) {
        const refId = node.data?.assetId;
        if (!refId || !/^[0-9a-f-]{36}$/i.test(refId)) { if (node.data) delete node.data.assetId; continue; }
        const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, refId)).limit(1);
        if (!asset) { delete node.data.assetId; droppedAssetRefs++; continue; }
        if (asset.userId === user.id) continue;
        const ext = asset.objectKey.split(".").pop() ?? "bin";
        const newKey = `studio-uploads/${user.id}/${randomUUID()}.${ext}`;
        await copyObject(asset.objectKey, newKey);
        const [copied] = await db.insert(studioAssets).values({
          workflowId: null, runId: null, userId: user.id, kind: asset.kind, source: "upload",
          objectKey: newKey, fileName: asset.fileName, contentType: asset.contentType, sizeBytes: asset.sizeBytes,
          expiresAt: null,
        }).returning();
        node.data.assetId = copied.id;
      }
      const [row] = await db.insert(studioWorkflows).values({
        ownerId: user.id, name: `${workflow.name} (コピー)`.slice(0, 200), graph,
        visibility: "private", priceCredits: 0, copiedFromId: workflow.id,
      }).returning();
      return { workflow: toWorkflowFull(row), ...(droppedAssetRefs ? { droppedAssetRefs } : {}) };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/workflows/:id/publish", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ公開設定できます。");
      await requireNotSuspended(user.id);
      if (workflow.status === "suspended") throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      const body = (req.body ?? {}) as { visibility?: unknown; priceCredits?: unknown; displayName?: unknown };
      const visibility = body.visibility === "public" ? "public" : body.visibility === "private" ? "private" : null;
      if (!visibility) throw new StudioError(400, "invalid_request", "visibility は public または private です。");
      const priceCredits = Number(body.priceCredits ?? 0);
      if (!Number.isInteger(priceCredits) || priceCredits < 0 || priceCredits > 1_000_000) throw new StudioError(400, "invalid_request", "価格は0以上の整数クレジットです。");
      // Public creator label is an explicit publish-time choice; the account's
      // real name (users.name) is never serialized publicly.
      const displayName = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 100) : "";
      const [row] = await db.update(studioWorkflows).set({
        visibility, priceCredits: visibility === "public" ? priceCredits : 0,
        ...(visibility === "public" && displayName ? { creatorDisplayName: displayName } : {}),
        publishedAt: visibility === "public" ? (workflow.publishedAt ?? new Date()) : workflow.publishedAt,
        version: workflow.version + 1, updatedAt: new Date(),
      }).where(eq(studioWorkflows.id, workflow.id)).returning();
      return { workflow: toWorkflowFull(row) };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/marketplace", async (_req: any, reply) => {
    try {
      const rows = await db.select().from(studioWorkflows)
        .where(and(eq(studioWorkflows.visibility, "public"), eq(studioWorkflows.status, "active")))
        .orderBy(desc(studioWorkflows.publishedAt)).limit(50);
      return { workflows: rows.map((r) => toWorkflowRestricted(r)) };
    } catch (e) { return handleError(reply, e); }
  });

  // Shared link view. Restricted responses carry metadata only: never graph,
  // prompts, asset URLs or outputs (the blur is client-side; content stays here).
  app.get("/api/studio/shared/:id", async (req: any, reply) => {
    try {
      const session = await getSessionUser(req);
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      const access = await accessFor(session, workflow, billing);
      if (access === "none") throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (canRun(access)) {
        return { workflow: toWorkflowFull(workflow), access: "granted", canCopy: !!session };
      }
      return { workflow: toWorkflowRestricted(workflow), access, canCopy: false };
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
      const model = node.data.modelId ? studioModel(node.data.modelId) : null;
      if (!model || model.kind !== node.data.kind) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
      if (!model.executable) throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
      const estimate = model.estimateProviderCredits?.(node.data.parameters ?? {}) ?? null;
      if (!estimate) throw new StudioError(400, "estimate_unavailable", "このモデルの料金見積もりは未確認のため、実行前のクレジット表示を用意できません。価格の確認後に有効化します。");
      const { quote } = await billing.quoteGeneration({
        userId: user.id, workflowId: workflow.id, nodeId: node.id, modelId: model.id,
        providerCredits: estimate.providerCredits, parametersHash: quoteBindingHash(workflow, node),
      });
      return { quote };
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
      if (typeof body.quoteId !== "string" || !body.quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。");
      if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 200) throw new StudioError(400, "invalid_request", "idempotencyKey が必要です。");
      const run = await startNodeRun({ billing }, { user, workflow, graph, node, quoteId: body.quoteId, idempotencyKey: body.idempotencyKey });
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
      const latestByNode = new Map<string, typeof rows[number]>();
      for (const run of rows) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
      const runs = [];
      for (const run of latestByNode.values()) runs.push(await runDto(run));
      return { runs };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/uploads", async (req: any, reply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (!uploadLimit(user.id)) throw new StudioError(429, "rate_limited", "アップロードが多すぎます。しばらく待ってからお試しください。");
      const file = await req.file();
      if (!file) throw new StudioError(400, "invalid_request", "ファイルが必要です。");
      const mimeType = String(file.mimetype ?? "").split(";")[0];
      const kind = UPLOAD_TYPES[mimeType];
      if (!kind) throw new StudioError(400, "unsupported_type", "対応するファイル形式は画像・動画・音声です。");
      const bytes = await file.toBuffer();
      if (!bytes.length) throw new StudioError(400, "invalid_request", "空のファイルはアップロードできません。");
      if (!matchesMagicBytes(bytes, mimeType)) throw new StudioError(400, "unsupported_type", "ファイル内容が宣言された形式と一致しません。");
      // Storage quota (payments supplies plan quota; accounting is ours):
      // enforced only when the plan reports a positive quota.
      const plan = await billing.getPlanState(user.id).catch(() => null);
      if (plan && plan.storageQuotaBytes > 0) {
        const used = await db.execute(sql`SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM studio_assets WHERE user_id = ${user.id}`);
        const usedBytes = Number((used as any).rows?.[0]?.total ?? 0);
        if (usedBytes + bytes.length > plan.storageQuotaBytes) throw new StudioError(402, "storage_quota_exceeded", "ストレージ容量が不足しています。不要なファイルを削除するかプランを確認してください。");
      }
      const ext = mimeType.split("/")[1].replace("jpeg", "jpg");
      const id = randomUUID();
      const objectKey = `studio-uploads/${user.id}/${id}.${ext}`;
      await putBytes(objectKey, bytes, mimeType);
      const [row] = await db.insert(studioAssets).values({
        workflowId: null, runId: null, userId: user.id, kind, source: "upload",
        objectKey, fileName: String(file.filename ?? `upload.${ext}`).slice(0, 200), contentType: mimeType, sizeBytes: bytes.length,
        expiresAt: null, // upload retention for free users is not specified in the PRD; flagged to main
      }).returning();
      return { asset: { id: row.id, name: row.fileName, mimeType: row.contentType, sizeBytes: row.sizeBytes, url: await signedGetUrl(row.objectKey, 7 * 24 * 3600), expiresAt: null } };
    } catch (e) { return handleError(reply, e); }
  });

  // Operator moderation (PRD 4/7.2). Admin policy = grounded existing ADMIN_EMAILS rule.
  app.get("/api/studio/admin/reports", async (req: any, reply) => {
    try {
      requireAdmin(await requireUser(req));
      const rows = await db.select({ report: studioReports, workflowName: studioWorkflows.name })
        .from(studioReports).leftJoin(studioWorkflows, eq(studioReports.workflowId, studioWorkflows.id))
        .orderBy(desc(studioReports.createdAt)).limit(100);
      return {
        reports: rows.map(({ report, workflowName }) => ({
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
      return { workflow: { ...toWorkflowRestricted(row), status: row.status } };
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
      await db.insert(studioUserSuspensions).values({ userId: targetId, reason, suspendedBy: admin.id })
        .onConflictDoUpdate({ target: studioUserSuspensions.userId, set: { reason, suspendedBy: admin.id } });
      const [suspension] = await db.select().from(studioUserSuspensions).where(eq(studioUserSuspensions.userId, targetId)).limit(1);
      return { suspension: { userId: suspension.userId, reason: suspension.reason, createdAt: suspension.createdAt.toISOString() } };
    } catch (e) { return handleError(reply, e); }
  });

  app.log.info("node-studio routes registered (/api/studio)");
}

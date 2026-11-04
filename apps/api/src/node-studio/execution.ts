// Node run lifecycle: quote binding -> authorize (no holds; Reo 2026-11-02
// actual-usage rule) -> atomic run claim -> KIE dispatch -> polling ->
// settlement -> output storage -> downstream staleness -> retention.
//
// v2 security-review conventions:
// - settlement happens BEFORE a run goes terminal; a run reaches a terminal
//   state only when billing reached a clear state (settled/refunded/
//   pending_usage). If settle itself fails, billingStatus='reconcile' persists
//   and the runner retries - durable follow-through, never a lost charge.
// - unknown provider acceptance/usage is flagged for reconciliation, never
//   resent, never guessed into a bill (settle -> pending_usage).
// - the idempotency winner alone dispatches to the provider; a concurrent
//   loser returns the existing run and never creates a second paid task.
// - /run passes workflowId/nodeId/modelId/parametersHash from server-side
//   context; payments enforces quote_mismatch (v3 contract).
// - provider output downloads go through SSRF/DoS guards (kie.ts).
// - STUDIO_RUNS_ENABLED gates every paid dispatch path (HTTP start AND the
//   LLM queue). Reconciliation/retention sweeps are read-only on billing and
//   keep running while dispatch is disabled.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../db/node-studio-schema.js";
import { buildImageTask, validateImageRequest } from "../image-models.js";
import { CHAT_MODELS } from "../chat-models.js";
import type { BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioModel } from "./catalog.js";
import { downstreamNodeIds, parametersHash, upstreamNodeIds } from "./graph.js";
import { KieRejected, LLM_TOKEN_RATES, downloadProviderFile, kieChatCompletion, kieCreateTask, kieCreditsConsumed, kieOutputUrls, kieTaskInfo, kieTaskState, llmCreditsForUsage, studioRunsEnabled } from "./kie.js";
import { deleteObject, putBytes, signedGetUrl } from "./storage.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import type { SessionUser, WorkflowRow } from "./access.js";

type RunRow = typeof studioNodeRuns.$inferSelect;
type AssetRow = typeof studioAssets.$inferSelect;

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // free/credit-only users: 30-day media retention (PRD 6.4)

export function assetKindFor(nodeKind: string): string {
  if (nodeKind === "image") return "image";
  if (nodeKind === "video") return "video";
  if (nodeKind === "voice" || nodeKind === "sfx" || nodeKind === "bgm") return "audio";
  return "file";
}

// Hash that binds a quote to the exact graph state it was issued for.
export function quoteBindingHash(workflow: WorkflowRow, node: StudioNode): string {
  return parametersHash({
    workflowId: workflow.id, version: workflow.version,
    nodeId: node.id, modelId: node.data.modelId ?? null,
    prompt: node.data.prompt ?? "", parameters: node.data.parameters ?? {},
  });
}

// Inputs for one node execution. v2 fixes:
// - upstream runs are scoped to the CALLER (a buyer running a shared workflow
//   never reads another user's run outputs or private inputs);
// - static upload nodes feed downstream: the referenced asset must belong to
//   the caller or to the workflow owner (purchased workflows carry their
//   canned inputs);
// - upstream text nodes and the caller's own upstream LLM outputs propagate
//   as text context.
async function resolveInputs(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<{ assets: AssetRow[]; texts: string[] }> {
  const upstream = upstreamNodeIds(graph, node.id);
  const assets: AssetRow[] = [];
  const texts: string[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Seller assets are consumable ONLY when the exact asset id is referenced by
  // an upload node inside this authorized graph - never any seller-owned UUID.
  const graphUploadRefs = new Set(
    graph.nodes.filter((n) => n.data?.kind === "upload" && typeof n.data?.assetId === "string").map((n) => n.data.assetId as string),
  );

  if (upstream.length) {
    // Caller-scoped upstream runs only.
    const runs = await db.select().from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.workflowId, workflow.id), inArray(studioNodeRuns.nodeId, upstream), eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.status, "succeeded")))
      .orderBy(desc(studioNodeRuns.createdAt));
    const latestByNode = new Map<string, RunRow>();
    for (const run of runs) if (!latestByNode.has(run.nodeId)) latestByNode.set(run.nodeId, run);
    const runIds = [...latestByNode.values()].map((r) => r.id);
    if (runIds.length) {
      const rows = await db.select().from(studioAssets).where(and(inArray(studioAssets.runId, runIds), eq(studioAssets.stale, false)));
      assets.push(...rows);
    }
    // Text propagation: upstream LLM outputs (caller-scoped) + static text nodes.
    for (const up of upstream) {
      const upNode = byId.get(up);
      if (upNode?.data.kind === "text") {
        const t = String(upNode.data.prompt ?? upNode.data.parameters?.text ?? "").trim();
        if (t) texts.push(t);
      }
      const upRun = latestByNode.get(up);
      if (upRun?.nodeType === "llm") {
        const out = upRun.output as { text?: unknown } | null;
        const t = typeof out?.text === "string" ? out.text.trim() : "";
        if (t) texts.push(t);
      }
      // Static upload nodes upstream: resolve their referenced asset.
      if (upNode?.data.kind === "upload" && upNode.data.assetId) {
        const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, upNode.data.assetId)).limit(1);
        if (asset && (asset.userId === user.id || (asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id)))) assets.push(asset);
      }
    }
  }
  // Direct reference on the node itself (upload nodes): caller or workflow owner.
  if (node.data.assetId) {
    if (!/^[0-9a-f-]{36}$/i.test(node.data.assetId)) throw new StudioError(400, "bad_reference", "参照アセットIDが不正です。");
    const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, node.data.assetId)).limit(1);
    const callerOwned = asset?.userId === user.id;
    const graphReferencedSellerAsset = !!asset && asset.userId === workflow.ownerId && graphUploadRefs.has(asset.id);
    if (!asset || (!callerOwned && !graphReferencedSellerAsset)) throw new StudioError(400, "bad_reference", "参照アセットが見つかりません。");
    assets.push(asset);
  }
  return { assets, texts };
}

type ProviderTask = { mode: "kie-task"; model: string; input: Record<string, unknown> } | { mode: "kie-chat"; endpoint: string; providerId: string; prompt: string };

async function buildProviderTask(node: StudioNode, assets: AssetRow[], texts: string[]): Promise<ProviderTask> {
  const kind = node.data.kind;
  const modelId = node.data.modelId ?? "";
  const model = studioModel(modelId);
  if (!model || model.kind !== kind) throw new StudioError(400, "invalid_model", "モデルが選択されていません。");
  if (!model.executable) throw new StudioError(400, "model_disabled", model.disabledReason ?? "このモデルは現在利用できません。");
  const ownPrompt = (node.data.prompt ?? "").trim();
  const context = texts.filter(Boolean).join("\n\n");
  const prompt = context ? `${context}\n\n${ownPrompt}`.trim() : ownPrompt; // upstream text feeds the prompt
  const parameters = node.data.parameters ?? {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
  const imageUrls = await Promise.all(assets.filter((a) => a.kind === "image").map((a) => signedGetUrl(a.objectKey, 3600)));

  if (kind === "image") {
    const req = { model: modelId, prompt, referenceCount: imageUrls.length, aspectRatio: str(parameters.aspectRatio), resolution: str(parameters.resolution), outputFormat: str(parameters.outputFormat) };
    const valid = validateImageRequest(req);
    if (!valid.ok) throw new StudioError(400, "invalid_parameters", valid.error);
    return { mode: "kie-task", ...buildImageTask(req, imageUrls) };
  }
  if (kind === "video") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "プロンプトが空です。");
    const input: Record<string, unknown> = { prompt };
    const resolution = str(parameters.resolution);
    if (resolution) input.resolution = resolution;
    const aspect = str(parameters.aspectRatio);
    if (aspect) input.aspect_ratio = aspect;
    if (parameters.duration !== undefined) {
      const duration = Number(parameters.duration);
      if (!Number.isInteger(duration) || (duration !== -1 && (duration < 4 || duration > 30))) throw new StudioError(400, "invalid_parameters", "動画の尺は4〜30秒、または自動(-1)です。");
      input.duration = duration;
    }
    if (typeof parameters.generateAudio === "boolean") input.generate_audio = parameters.generateAudio;
    if (imageUrls.length === 1) input.first_frame_url = imageUrls[0];
    else if (imageUrls.length > 1) input.reference_image_urls = imageUrls;
    return { mode: "kie-task", model: modelId, input };
  }
  if (kind === "voice") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "読み上げるテキストが空です。");
    const voice = str(parameters.voice);
    if (!voice) throw new StudioError(400, "invalid_parameters", "voice を指定してください。");
    return { mode: "kie-task", model: modelId, input: { text: prompt, voice } };
  }
  if (kind === "sfx") {
    // elevenlabs/sound-effect-v2 (schema corroborated across KIE openapi mirrors, 2026-11-04)
    if (!prompt) throw new StudioError(400, "invalid_parameters", "効果音の説明が空です。");
    if (prompt.length > 5000) throw new StudioError(400, "invalid_parameters", "効果音の説明は5000文字までです。");
    const input: Record<string, unknown> = { text: prompt };
    if (typeof parameters.loop === "boolean") input.loop = parameters.loop;
    const duration = num(parameters.durationSeconds);
    if (duration !== undefined) {
      if (duration < 0.5 || duration > 22) throw new StudioError(400, "invalid_parameters", "効果音の長さは0.5〜22秒です。");
      input.duration_seconds = duration;
    }
    const influence = num(parameters.promptInfluence);
    if (influence !== undefined) {
      if (influence < 0 || influence > 1) throw new StudioError(400, "invalid_parameters", "prompt_influence は0〜1です。");
      input.prompt_influence = influence;
    }
    const format = str(parameters.outputFormat);
    if (format) input.output_format = format;
    return { mode: "kie-task", model: modelId, input };
  }
  if (kind === "bgm") {
    // Suno via KIE current canonical doc (docs.kie.ai/suno-api/generate-music, read 2026-11-04):
    // unified jobs/createTask, model "ai-music-api/generate", custom_mode always required.
    const sunoModel = str(parameters.sunoModel) ?? "V6";
    if (!["V6", "V6_MINI", "V6_WILD"].includes(sunoModel)) throw new StudioError(400, "invalid_parameters", "BGMモデルは V6 / V6_MINI / V6_WILD です。");
    const title = (str(parameters.title) ?? ownPrompt.slice(0, 80) ?? "").trim();
    if (!title) throw new StudioError(400, "invalid_parameters", "BGMのタイトルが必要です。");
    if (title.length > 80) throw new StudioError(400, "invalid_parameters", "BGMのタイトルは80文字までです。");
    const instrumental = typeof parameters.instrumental === "boolean" ? parameters.instrumental : true;
    const style = str(parameters.style);
    const lyrics = str(parameters.lyrics);
    if (!instrumental && !lyrics && !prompt) throw new StudioError(400, "invalid_parameters", "歌詞またはプロンプトが必要です。");
    const input: Record<string, unknown> = {
      custom_mode: true, instrumental, model: sunoModel, title,
      ...(style ? { style } : {}),
      ...(lyrics ? { lyrics } : instrumental || !prompt ? {} : { prompt }),
    };
    if (!style && !lyrics && !input.prompt) throw new StudioError(400, "invalid_parameters", "style・歌詞・プロンプトのいずれかが必要です。");
    const duration = num(parameters.duration);
    if (duration !== undefined) {
      if (duration < 10 || duration > 360) throw new StudioError(400, "invalid_parameters", "BGMの長さは10〜360秒です。");
      input.duration = duration;
    }
    const negative = str(parameters.negativeTags);
    if (negative) input.negative_tags = negative;
    return { mode: "kie-task", model: modelId, input };
  }
  if (kind === "llm") {
    if (!prompt) throw new StudioError(400, "invalid_parameters", "プロンプトが空です。");
    const chatModel = CHAT_MODELS.find((m) => m.id === modelId);
    if (!chatModel) throw new StudioError(400, "invalid_model", "未対応のLLMモデルです。");
    return { mode: "kie-chat", endpoint: chatModel.endpoint, providerId: chatModel.providerId, prompt };
  }
  throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
}

// Provider request with any signed URLs redacted, stored on the run row for
// debugging and as the replay payload for queued LLM runs.
function redactedSnapshot(task: ProviderTask): Record<string, unknown> {
  const redact = (v: unknown): unknown => {
    if (typeof v === "string" && v.startsWith("https://")) return "<url>";
    if (Array.isArray(v)) return v.map((x) => (typeof x === "string" && x.startsWith("https://") ? "<url>" : x));
    return v;
  };
  if (task.mode === "kie-chat") return { mode: task.mode, endpoint: task.endpoint, providerId: task.providerId, prompt: task.prompt };
  const input: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(task.input)) input[k] = redact(v);
  return { mode: task.mode, model: task.model, input };
}

// Storage quota (lead review): payments supplies the plan quota; accounting is
// ours. Fail CLOSED when the plan state cannot be read (no silent bypass).
// Free users (no plan / quota 0) are uncapped here - free upload policy is
// unresolved and the uploads route is separately gated off by default.
// Runs inside one transaction with a per-user advisory lock so parallel
// writes cannot overshoot.
export async function withStorageQuota<T>(billing: BillingService, userId: string, additionalBytes: number, fn: (tx: any) => Promise<T>): Promise<T> {
  const plan = await billing.getPlanState(userId); // throw = fail closed
  if (!plan || !(plan.storageQuotaBytes > 0)) return db.transaction(fn);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
    const res: any = await tx.execute(sql`SELECT COALESCE(SUM(size_bytes),0)::bigint AS total FROM studio_assets WHERE user_id = ${userId}`);
    const row = Array.isArray(res) ? res[0] : res?.rows?.[0]; // postgres-js returns an array-like
    const used = Number(row?.total ?? 0);
    if (used + additionalBytes > plan.storageQuotaBytes) throw new StudioError(402, "storage_quota_exceeded", "ストレージ容量が不足しています。不要なファイルを削除するかプランを確認してください。");
    return fn(tx);
  });
}

// Settle with persisted outcome. On transport failure the caller keeps the run
// non-terminal with billingStatus='reconcile' so the runner retries.
async function safeSettle(billing: BillingService, input: { ticketId: string; outcome: "succeeded" | "failed"; actualKieCredits?: number; providerRunId?: string }) {
  return billing.settleGeneration(input);
}

export async function startNodeRun(deps: { billing: BillingService }, opts: { user: SessionUser; workflow: WorkflowRow; graph: StudioGraph; node: StudioNode; quoteId: string; idempotencyKey: string }): Promise<RunRow> {
  const { billing } = deps;
  const { user, workflow, graph, node, quoteId, idempotencyKey } = opts;
  if (!studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  if (!nodeTypeDef(node.data.kind)?.executable) throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");

  // Idempotent replay: return ONLY the caller's own matching run. A key owned
  // by another user/workflow/node/quote is a conflict, never a silent leak.
  const [existing] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
  if (existing) {
    if (existing.userId !== user.id || existing.workflowId !== workflow.id || existing.nodeId !== node.id || existing.quoteId !== quoteId) {
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }
    return existing;
  }

  const normNode = normalizeNode(node); // shared defaults: estimate, hash and provider payload all agree
  const { assets, texts } = await resolveInputs(user, workflow, normNode, graph);
  const inputHash = parametersHash({ nodeId: normNode.id, modelId: normNode.data.modelId ?? null, prompt: normNode.data.prompt ?? "", parameters: normNode.data.parameters ?? {}, inputs: assets.map((a) => a.id).sort() });
  // Pre-flight: payments enforces the quote binding server-side (v3):
  // workflowId/nodeId/modelId/parametersHash must match the stored quote
  // exactly or authorize rejects with 409 quote_mismatch. Holds NO credits.
  const { ticket } = await billing.authorizeGeneration({
    userId: user.id, quoteId, idempotencyKey,
    workflowId: workflow.id, nodeId: normNode.id,
    modelId: normNode.data.modelId ?? "", parametersHash: quoteBindingHash(workflow, normNode),
  });
  const task = await buildProviderTask(normNode, assets, texts);
  const snapshot = redactedSnapshot(task);

  // Atomic claim: onConflictDoNothing means exactly ONE requester inserts the
  // row. Only that winner may dispatch to the provider; a concurrent loser
  // re-reads and returns the winner's run - never a second paid task.
  const inserted = await db.insert(studioNodeRuns).values({
    workflowId: workflow.id, nodeId: node.id, userId: user.id, nodeType: node.data.kind,
    modelId: node.data.modelId ?? null, quoteId, ticketId: ticket.id, status: "queued",
    billingStatus: "authorized",
    inputHash, requestSnapshot: snapshot, idempotencyKey,
  }).onConflictDoNothing({ target: studioNodeRuns.idempotencyKey }).returning();
  if (!inserted.length) {
    const [dup] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
    if (dup && dup.userId === user.id) return dup; // lost the race: no dispatch
    throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
  }
  const run = inserted[0];

  if (task.mode === "kie-chat") return run; // executed by the gated runner queue

  try {
    const taskId = await kieCreateTask({ model: task.model, input: task.input });
    const [updated] = await db.update(studioNodeRuns).set({ status: "running", kieTaskId: taskId, updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id)).returning();
    return updated;
  } catch (e: any) {
    if (e instanceof KieRejected || e instanceof StudioError) {
      // Provider definitely refused: refund FIRST, terminal only after billing
      // reached a clear state.
      const message = String(e.message).slice(0, 500);
      try {
        await safeSettle(billing, { ticketId: ticket.id, outcome: "failed", providerRunId: run.id });
        await db.update(studioNodeRuns).set({ status: "failed", errorMessage: message, billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        return { ...run, status: "failed", errorMessage: message };
      } catch (settleErr) {
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, ticketId: ticket.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ errorMessage: message, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        return { ...run, errorMessage: message };
      }
    }
    // Unknown acceptance (timeout/5xx): keep queued; the reconciliation sweep
    // flags it. Never auto-resend a maybe-accepted task.
    console.error("STUDIO RUN START UNCERTAIN - provider may have accepted the task", { runId: run.id, err: String(e?.message ?? e) });
    return run;
  }
}

function failureMessage(failMsg: unknown): string {
  const detail = String(failMsg ?? "").slice(0, 180);
  return `生成に失敗しました。クレジットは請求されません。${detail ? ` (${detail})` : ""}時間をおいて再生成してください。`;
}

let billingRef: BillingService; // set by startStudioRunner/pollStudioRuns entry
async function storeOutputAsset(run: RunRow, url: string, index: number, expiresAt: Date | null): Promise<void> {
  const { bytes, contentType } = await downloadProviderFile(url); // SSRF/DoS guarded
  const ext = contentType.includes("jpeg") ? "jpg" : contentType.includes("webp") ? "webp" : contentType.includes("mp4") ? "mp4" : contentType.includes("mpeg") ? "mp3" : contentType.includes("wav") ? "wav" : contentType.includes("png") ? "png" : "bin";
  const objectKey = `studio/${run.workflowId}/${run.id}/${index}.${ext}`;
  await putBytes(objectKey, bytes, contentType);
  try {
    await withStorageQuota(billingRef, run.userId, bytes.length, (tx) =>
      tx.insert(studioAssets).values({
        workflowId: run.workflowId, runId: run.id, userId: run.userId,
        kind: assetKindFor(run.nodeType), source: "generated",
        objectKey, fileName: `run-${run.id.slice(0, 8)}-${index}.${ext}`, contentType, sizeBytes: bytes.length,
        expiresAt,
      }).onConflictDoNothing());
  } catch (e) {
    await deleteObject(objectKey).catch(() => {});
    throw e;
  }
}

// Re-running a node marks ONLY downstream outputs stale (non-destructive, PRD 5.1).
async function markDownstreamStale(run: RunRow): Promise<void> {
  const [workflow] = await db.select({ graph: studioWorkflows.graph }).from(studioWorkflows).where(eq(studioWorkflows.id, run.workflowId)).limit(1);
  const graph = workflow?.graph as StudioGraph | undefined;
  if (!graph?.edges) return;
  const downstream = downstreamNodeIds(graph, run.nodeId);
  if (!downstream.length) return;
  await db.execute(sql`
    UPDATE studio_assets SET stale = true
    WHERE workflow_id = ${run.workflowId} AND stale = false AND created_at < ${run.createdAt}
      AND run_id IN (SELECT id FROM studio_node_runs WHERE workflow_id = ${run.workflowId} AND node_id = ANY(${downstream}::text[]))
  `);
}

async function pollKieTasks(deps: { billing: BillingService }): Promise<void> {
  const runs = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "running"), sql`${studioNodeRuns.kieTaskId} is not null`))
    .orderBy(desc(studioNodeRuns.createdAt)).limit(25);
  for (const run of runs) {
    try {
      const data = await kieTaskInfo(run.kieTaskId!);
      const state = kieTaskState(data);
      if (state === "fail") {
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "failed", providerRunId: run.kieTaskId! });
          await db.update(studioNodeRuns).set({ status: "failed", errorMessage: failureMessage(data.failMsg), creditsCharged: 0, billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
        continue;
      }
      if (state !== "success") continue;
      const usage = kieCreditsConsumed(data); // null = unknown -> pending_usage, never a guessed bill
      let settlement;
      try {
        // providerRunId is required on success so payments can dedupe across tickets.
        settlement = (await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: usage ?? undefined, providerRunId: run.kieTaskId! })).settlement;
      } catch (settleErr) {
        // Money state unknown: stay non-terminal, retry next cycle.
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        continue;
      }
      const usagePending = settlement.status === "pending_usage";
      const plan = await deps.billing.getPlanState(run.userId).catch(() => null);
      const expiresAt = plan?.planKey ? null : new Date(Date.now() + RETENTION_MS);
      // Storage-blocked runs (quota): durable user-visible state, retried at
      // most every 15 min - storing a settled output is NOT a paid resend.
      if (run.storageBlocked && Date.now() - run.updatedAt.getTime() < 15 * 60 * 1000) continue;
      const urls = kieOutputUrls(data);
      const stored = await db.select({ key: studioAssets.objectKey }).from(studioAssets).where(eq(studioAssets.runId, run.id));
      const storedIdx = new Set(stored.map((r) => { const m = /\/(\d+)\.[a-z0-9]+$/.exec(r.key); return m ? Number(m[1]) : -1; }));
      try {
        for (let index = 0; index < urls.length; index++) {
          if (!storedIdx.has(index)) await storeOutputAsset(run, urls[index], index, expiresAt); // throws -> retried next poll
        }
      } catch (storeErr) {
        if (storeErr instanceof StudioError && storeErr.code === "storage_quota_exceeded") {
          await db.update(studioNodeRuns).set({
            storageBlocked: true,
            errorMessage: "ストレージ容量が不足しているため生成結果を保存できません。容量を空けると自動で保存されます。課金は確定済みの実費のみです。",
            updatedAt: new Date(),
          }).where(eq(studioNodeRuns.id, run.id));
          continue;
        }
        throw storeErr;
      }
      if (run.storageBlocked) await db.update(studioNodeRuns).set({ storageBlocked: false, errorMessage: null }).where(eq(studioNodeRuns.id, run.id));
      await db.update(studioNodeRuns).set({
        status: "succeeded", creditsCharged: settlement.creditsCharged,
        kieCreditsConsumed: usage === null ? null : String(usage),
        kieCreditsProvenance: usage === null ? null : "provider_rendered", usagePending,
        billingStatus: settlement.status, storageBlocked: false, errorMessage: null, updatedAt: new Date(),
      }).where(eq(studioNodeRuns.id, run.id));
      await markDownstreamStale(run);
    } catch (e) {
      console.error("studio run poll failed (will retry)", run.id, e);
    }
  }
}

// Sync LLM runs execute here (no provider task id). PAID dispatch: gated by
// STUDIO_RUNS_ENABLED, same as the HTTP start path - a disabled gate means no
// queue consumption at all. Billing is exact per-token when the provider returns
// a usage object AND the model has qualified owner rates (LLM_TOKEN_RATES, e.g.
// deepseek-v4-1-flash 24/0.5/95 credits per 1M tokens, kie.ai product page
// 2026-11-04). Missing usage or unqualified model -> pending_usage (never a
// guessed bill).
async function runLlmQueue(deps: { billing: BillingService }): Promise<void> {
  if (!studioRunsEnabled()) return; // fail closed: no paid dispatch while disabled
  const queued = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "queued"), eq(studioNodeRuns.nodeType, "llm"), sql`${studioNodeRuns.kieTaskId} is null`))
    .orderBy(studioNodeRuns.createdAt).limit(3);
  for (const run of queued) {
    const claimed = await db.update(studioNodeRuns).set({ status: "running", updatedAt: new Date() })
      .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued"))).returning({ id: studioNodeRuns.id });
    if (!claimed.length) continue;
    try {
      const snapshot = run.requestSnapshot as { endpoint?: string; providerId?: string; prompt?: string } | null;
      if (!snapshot?.endpoint || !snapshot.providerId || !snapshot.prompt) throw new StudioError(400, "invalid_request", "LLM実行の内容を復元できませんでした。");
      const { text, usage } = await kieChatCompletion(snapshot.endpoint, snapshot.providerId, snapshot.prompt);
      // Exact per-token charge when both usage and qualified rates exist; else pending_usage.
      const actualKieCredits = usage ? llmCreditsForUsage(snapshot.providerId, usage) : null;
      try {
        const { settlement } = await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: actualKieCredits ?? undefined, providerRunId: run.id });
        await db.update(studioNodeRuns).set({
          status: "succeeded", output: { text, tokenUsage: usage ?? undefined, kieCreditRateSource: LLM_TOKEN_RATES[snapshot.providerId]?.source },
          creditsCharged: settlement.creditsCharged,
          kieCreditsConsumed: actualKieCredits === null ? null : String(actualKieCredits),
          kieCreditsProvenance: actualKieCredits === null ? null : "derived_token_rates",
          usagePending: settlement.status === "pending_usage", billingStatus: settlement.status, updatedAt: new Date(),
        }).where(eq(studioNodeRuns.id, run.id));
        await markDownstreamStale({ ...run, status: "succeeded" });
      } catch (settleErr) {
        console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
        await db.update(studioNodeRuns).set({ output: { text }, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
      }
    } catch (e: any) {
      const message = String(e?.message ?? e).slice(0, 500);
      if (e instanceof KieRejected || e instanceof StudioError) {
        // Provider definitely refused OR the request never left us: refund.
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "failed", providerRunId: run.id });
          await db.update(studioNodeRuns).set({ status: "failed", errorMessage: failureMessage(message), billingStatus: "refunded", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ errorMessage: message, billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
      } else {
        // Timeout/5xx/empty: provider may have processed the call. NEVER resend,
        // NEVER refund-as-failed: settle as succeeded with unknown usage ->
        // pending_usage (a clear reconcile state), run terminal failed.
        try {
          await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: undefined, providerRunId: run.id });
          await db.update(studioNodeRuns).set({
            status: "failed", usagePending: true, billingStatus: "pending_usage",
            errorMessage: "LLM呼び出しの結果を確認できませんでした。プロバイダ側で処理された可能性があるため照合が必要です。クレジットは未確定です。",
            updatedAt: new Date(),
          }).where(eq(studioNodeRuns.id, run.id));
          console.error("STUDIO LLM OUTCOME UNKNOWN - reconcile needed; no automatic resend", { runId: run.id });
        } catch (settleErr) {
          console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
          await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
        }
      }
    }
  }
}

// Queued KIE-task starts whose provider acceptance is unknown past the grace
// window: settle into pending_usage (a CLEAR reconcile state), then terminal
// failed. If settle itself fails the run stays non-terminal for retry.
// Billing follow-through only - no resend, no new paid dispatch.
async function reconcileUncertainStarts(deps: { billing: BillingService }): Promise<void> {
  const stale = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.status, "queued"), sql`${studioNodeRuns.nodeType} <> 'llm'`, sql`${studioNodeRuns.kieTaskId} is null`, sql`${studioNodeRuns.createdAt} < now() - interval '15 minutes'`))
    .limit(10);
  for (const run of stale) {
    try {
      await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: undefined, providerRunId: run.id });
      await db.update(studioNodeRuns).set({
        status: "failed", usagePending: true, billingStatus: "pending_usage",
        errorMessage: "生成開始の結果を確認できませんでした。プロバイダ側で受理された可能性があるため照合が必要です。クレジットは請求されていません。",
        updatedAt: new Date(),
      }).where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "queued")));
      console.error("STUDIO RUN START UNRECONCILED - manual usage reconciliation needed; no automatic resend", { runId: run.id });
    } catch (settleErr) {
      console.error("STUDIO SETTLE FAILED - reconcile pending", { runId: run.id, err: String((settleErr as any)?.message ?? settleErr) });
      await db.update(studioNodeRuns).set({ billingStatus: "reconcile", updatedAt: new Date() }).where(eq(studioNodeRuns.id, run.id));
    }
  }
}

// Durable billing follow-through: runs whose money state never cleared
// (settle transport failure) or whose usage was unknown get retried here.
// Read-only on the provider for usage re-read; no new paid tasks.
async function reconcileBilling(deps: { billing: BillingService }): Promise<void> {
  // 1) settle retries after transport failure (outcome derived from run state)
  const stuck = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.billingStatus, "reconcile"), sql`${studioNodeRuns.updatedAt} < now() - interval '1 minute'`))
    .limit(10);
  for (const run of stuck) {
    try {
      if (run.kieTaskId) {
        const data = await kieTaskInfo(run.kieTaskId);
        const state = kieTaskState(data);
        if (state !== "success" && state !== "fail") continue; // provider undecided; poll loop owns it
        const usage = state === "success" ? kieCreditsConsumed(data) : undefined;
        const { settlement } = await safeSettle(deps.billing, {
          ticketId: run.ticketId!, outcome: state === "success" ? "succeeded" : "failed",
          actualKieCredits: usage ?? undefined, providerRunId: run.kieTaskId,
        });
        await db.update(studioNodeRuns).set({
          billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
          usagePending: settlement.status === "pending_usage",
          ...(state === "fail" ? { status: "failed", errorMessage: failureMessage(data.failMsg) } : {}),
          updatedAt: new Date(),
        }).where(eq(studioNodeRuns.id, run.id));
      } else {
        // No provider task (LLM or never-accepted start): refund is the safe
        // terminal money state only when the run actually failed; LLM successes
        // settle succeeded with unknown usage.
        const succeeded = !!run.output;
        const { settlement } = await safeSettle(deps.billing, {
          ticketId: run.ticketId!, outcome: succeeded ? "succeeded" : "failed",
          actualKieCredits: undefined, providerRunId: run.id,
        });
        await db.update(studioNodeRuns).set({
          billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
          usagePending: settlement.status === "pending_usage",
          ...(succeeded ? { status: "succeeded" } : { status: "failed", errorMessage: run.errorMessage ?? failureMessage("") }),
          updatedAt: new Date(),
        }).where(eq(studioNodeRuns.id, run.id));
      }
    } catch (e) {
      console.error("studio billing reconcile retry pending", run.id, e);
    }
  }
  // 2) pending_usage with a provider task: re-read usage and finish settling.
  const pending = await db.select().from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.billingStatus, "pending_usage"), sql`${studioNodeRuns.kieTaskId} is not null`, sql`${studioNodeRuns.updatedAt} < now() - interval '5 minutes'`))
    .limit(10);
  for (const run of pending) {
    try {
      const data = await kieTaskInfo(run.kieTaskId!);
      const usage = kieCreditsConsumed(data);
      if (usage === null) continue; // still unknown: stays pending_usage
      const { settlement } = await safeSettle(deps.billing, { ticketId: run.ticketId!, outcome: "succeeded", actualKieCredits: usage, providerRunId: run.kieTaskId! });
      await db.update(studioNodeRuns).set({
        billingStatus: settlement.status, creditsCharged: settlement.creditsCharged,
        kieCreditsConsumed: String(usage), kieCreditsProvenance: "provider_rendered", usagePending: settlement.status === "pending_usage", updatedAt: new Date(),
      }).where(eq(studioNodeRuns.id, run.id));
    } catch (e) {
      console.error("studio pending-usage reconcile retry pending", run.id, e);
    }
  }
}

// 30-day media retention (PRD 6.4): expired studio_assets media only; legacy
// data and workflow records are never touched. Object delete precedes row
// delete and S3 delete is idempotent, so a failed cycle simply retries.
async function sweepExpiredAssets(): Promise<void> {
  const rows = await db.select().from(studioAssets)
    .where(sql`${studioAssets.expiresAt} is not null and ${studioAssets.expiresAt} < now()`)
    .limit(10);
  for (const row of rows) {
    try {
      await deleteObject(row.objectKey);
      await db.delete(studioAssets).where(eq(studioAssets.id, row.id));
    } catch (e) {
      console.error("studio asset expiry retry pending", row.id, e);
    }
  }
}

// Plan lapse (main 2026-11-04): assets generated while a plan was active carry
// expiresAt=null. When the plan lapses, the non-plan 30-day rule applies
// PROSPECTIVELY: expiresAt = now + 30 days (grace), never backdated,
// studio_assets only, GENERATED outputs only - uploads are NEVER stamped
// (their free-user retention policy is unresolved; stamping them would be an
// unapproved deletion path). The whole sweep is DISABLED unless
// STUDIO_PLAN_LAPSE_RETENTION_ENABLED=1 (policy unconfirmed: fail closed).
async function applyPlanLapseRetention(deps: { billing: BillingService }): Promise<void> {
  if (process.env.STUDIO_PLAN_LAPSE_RETENTION_ENABLED !== "1") return; // user policy pending
  const rows = await db.select().from(studioAssets)
    .where(sql`${studioAssets.expiresAt} is null and ${studioAssets.source} = 'generated'`)
    .orderBy(studioAssets.createdAt).limit(10);
  if (!rows.length) return;
  const planByUser = new Map<string, { active: boolean } | null>();
  for (const row of rows) {
    if (!planByUser.has(row.userId)) {
      const plan = await deps.billing.getPlanState(row.userId).catch(() => null);
      planByUser.set(row.userId, plan ? { active: !!plan.planKey } : null);
    }
    const plan = planByUser.get(row.userId);
    if (!plan || plan.active) continue; // unknown billing state: skip, never guess
    await db.update(studioAssets).set({ expiresAt: new Date(Date.now() + RETENTION_MS) }).where(eq(studioAssets.id, row.id));
  }
}

let polling = false;
export async function pollStudioRuns(deps: { billing: BillingService }): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    await runLlmQueue(deps);          // paid dispatch: internally gated
    await pollKieTasks(deps);         // provider status read + settle
    await reconcileUncertainStarts(deps); // billing follow-through, no resend
    await reconcileBilling(deps);     // durable money-state follow-through
    await sweepExpiredAssets();       // studio assets only
    await applyPlanLapseRetention(deps);  // prospective 30-day rule on lapse
  } finally {
    polling = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startStudioRunner(deps: { billing: BillingService }): void {
  billingRef = deps.billing;
  if (timer) return;
  if (process.env.STUDIO_BACKGROUND_ENABLED !== "1") return; // lead gates the whole loop for the first candidate
  timer = setInterval(() => { void pollStudioRuns(deps).catch((e) => console.error("studio runner cycle failed", e)); }, 5000);
  timer.unref?.();
}

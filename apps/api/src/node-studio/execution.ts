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
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../db/node-studio-schema.js";
import { buildImageTask, validateImageRequest } from "../image-models.js";
import { CHAT_MODELS } from "../chat-models.js";
import type { BillingService } from "./billing-service.js";
import { nodeTypeDef, normalizeNode, studioModel } from "./catalog.js";
import { downstreamNodeIds, parametersHash, upstreamNodeIds } from "./graph.js";
import { KieRejected, LLM_TOKEN_RATES, downloadProviderFile, kieChatCompletion, kieCreateTask, kieCreditsConsumed, kieOutputUrls, kieTaskInfo, kieTaskState, llmCreditsForUsage, studioRunsEnabled } from "./kie.js";
import { hostname } from "node:os";
import postgres from "postgres";
import { deleteObject, putBytes, signedGetUrl, studioStorage } from "./storage.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import { COMPOSE_LIMITS, COMPOSE_PER_USER_INFLIGHT, cleanupComposeWorkDir, composeEnabled, composeRuntimeAvailable, makeComposeWorkDir, probeInput, runCompose, sweepComposeOrphans, type ComposePlan } from "./compose.js";
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

// ---- Preview composition input resolution ----
// Matches the UI v11 CompositionPreview contract: connected upstream nodes map
// to video/image/audio/text tracks; clipOrder (UI-owned, per preview-node
// parameters) is the master order, defaulting to the VISIBLE spatial order
// (top-to-bottom, then left-to-right) - never a hidden creation order.
// Per-clip volume/mute come from clipVolume/clipMuted. All asset access is
// caller-scoped here (start-time ACL) and re-validated at compose time.
type PreviewClipSnapshot = {
  nodeId: string;
  kind: "video" | "image" | "audio" | "text";
  assetId: string | null;
  objectKey: string | null;
  text: string | null;
  durationSeconds: number | null; // image/text only; media probed at compose time
  volume: number;
  muted: boolean;
};

async function resolvePreviewClips(user: SessionUser, workflow: WorkflowRow, node: StudioNode, graph: StudioGraph): Promise<PreviewClipSnapshot[]> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Order contract (lead ruling 2026-11-04, consistent API + UI13): explicit
  // clipOrder ranks first; unranked/missing inputs follow the STABLE INCOMING
  // EDGE CONNECTION ORDER (the persisted edges array order into this node),
  // duplicates filtered. Spatial position NEVER changes the composition -
  // moving cards in the editor must not change the export.
  const directIds: string[] = [];
  for (const edge of graph.edges) {
    if (edge.target === node.id && !directIds.includes(edge.source)) directIds.push(edge.source);
  }
  const directSet = new Set(directIds);

  const params = (node.data.parameters ?? {}) as Record<string, unknown>;
  const clipOrder = Array.isArray(params.clipOrder) ? params.clipOrder.filter((v): v is string => typeof v === "string") : null;
  const seen = new Set<string>();
  const ordered: StudioNode[] = [];
  const push = (id: string) => {
    if (directSet.has(id) && !seen.has(id)) { const n = byId.get(id); if (n) { ordered.push(n); seen.add(id); } }
  };
  if (clipOrder) for (const id of clipOrder) push(id); // ranked entries win; non-inputs ignored
  for (const id of directIds) push(id); // unranked keep stable edge order

  const volumeOf = (id: string): number => {
    const v = (params.clipVolume as Record<string, unknown> | undefined)?.[id];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  };
  const mutedOf = (id: string): boolean => (params.clipMuted as Record<string, unknown> | undefined)?.[id] === true;
  const stillDuration = (key: "imageDurationSeconds" | "textDurationSeconds"): number => {
    const v = params[key];
    return typeof v === "number" && Number.isFinite(v) ? Math.min(60, Math.max(0.5, v)) : 3;
  };

  // Caller-scoped latest succeeded run per upstream generation node.
  const genIds = ordered.filter((n) => ["video", "image", "voice", "sfx", "bgm", "llm", "preview"].includes(n.data.kind)).map((n) => n.id);
  const runs = genIds.length
    ? await db.select().from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.workflowId, workflow.id), eq(studioNodeRuns.status, "succeeded"), inArray(studioNodeRuns.nodeId, genIds)))
        .orderBy(desc(studioNodeRuns.updatedAt))
    : [];
  const latestByNode = new Map<string, RunRow>();
  for (const r of runs) if (!latestByNode.has(r.nodeId)) latestByNode.set(r.nodeId, r);
  const runIds = [...latestByNode.values()].map((r) => r.id);
  const assetRows = runIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.runId, runIds)) : [];
  const assetByRunId = new Map(assetRows.map((a) => [a.runId, a]));

  const clips: PreviewClipSnapshot[] = [];
  const pushAsset = (n: StudioNode, a: AssetRow, kind: PreviewClipSnapshot["kind"], durationSeconds: number | null) =>
    clips.push({ nodeId: n.id, kind, assetId: a.id, objectKey: a.objectKey, text: null, durationSeconds, volume: volumeOf(n.id), muted: mutedOf(n.id) });

  for (const n of ordered) {
    switch (n.data.kind) {
      case "video": case "image": case "voice": case "sfx": case "bgm": {
        const r = latestByNode.get(n.id);
        const a = r ? assetByRunId.get(r.id) : undefined;
        if (!a || a.stale || a.userId !== user.id) break; // caller's own outputs only
        const kind = n.data.kind === "video" ? "video" : n.data.kind === "image" ? "image" : "audio";
        pushAsset(n, a, kind, kind === "image" ? stillDuration("imageDurationSeconds") : null);
        break;
      }
      case "llm": {
        const r = latestByNode.get(n.id);
        const text = typeof (r?.output as any)?.text === "string" ? String((r!.output as any).text) : "";
        if (text.trim()) clips.push({ nodeId: n.id, kind: "text", assetId: null, objectKey: null, text: text.slice(0, 5000), durationSeconds: stillDuration("textDurationSeconds"), volume: volumeOf(n.id), muted: mutedOf(n.id) });
        break;
      }
      case "text": {
        const raw = (typeof n.data.prompt === "string" && n.data.prompt)
          || (typeof (n.data.parameters as any)?.text === "string" ? String((n.data.parameters as any).text) : "");
        if (raw.trim()) clips.push({ nodeId: n.id, kind: "text", assetId: null, objectKey: null, text: raw.slice(0, 5000), durationSeconds: stillDuration("textDurationSeconds"), volume: volumeOf(n.id), muted: mutedOf(n.id) });
        break;
      }
      case "preview": {
        // Nested preview: compose from its latest composed output (video or
        // audio), same caller-scoped latest-run rule as generation nodes.
        const r = latestByNode.get(n.id);
        const a = r ? assetByRunId.get(r.id) : undefined;
        if (!a || a.stale || a.userId !== user.id) break;
        const kind = a.kind === "video" ? "video" : a.kind === "audio" ? "audio" : null;
        if (kind) pushAsset(n, a, kind, null);
        break;
      }
      case "upload": {
        if (typeof n.data.assetId !== "string" || !n.data.assetId) break;
        // Same ACL as resolveInputs: the caller's own asset, or the workflow
        // owner's graph-referenced asset for authorized shared viewers.
        const [a] = await db.select().from(studioAssets).where(eq(studioAssets.id, n.data.assetId)).limit(1);
        if (!a || a.stale) break;
        if (a.userId !== user.id && workflow.ownerId !== a.userId) break;
        const kind = a.kind === "video" ? "video" : a.kind === "image" ? "image" : a.kind === "audio" ? "audio" : null;
        if (kind) pushAsset(n, a, kind, kind === "image" ? stillDuration("imageDurationSeconds") : null);
        break;
      }
      default: break; // preview/utility nodes contribute nothing
    }
  }
  return clips;
}

export async function startNodeRun(deps: { billing: BillingService }, opts: { user: SessionUser; workflow: WorkflowRow; graph: StudioGraph; node: StudioNode; quoteId: string | null; idempotencyKey: string }): Promise<RunRow> {
  const { billing } = deps;
  const { user, workflow, graph, node, quoteId, idempotencyKey } = opts;
  if (!studioRunsEnabled()) throw new StudioError(503, "runs_disabled", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  if (!nodeTypeDef(node.data.kind)?.executable) throw new StudioError(400, "node_not_executable", "このノードは実行対象ではありません。");
  const normNode = normalizeNode(node); // shared defaults: estimate, hash and provider payload all agree
  const isPreview = node.data.kind === "preview";

  // Binding is computed BEFORE the idempotency replay so both the replay and
  // the insert-loser branch bind the CURRENT inputHash - a prior run is never
  // returned when the current inputs no longer match it.
  let inputHash: string;
  let previewSnapshot: { mode: "local-compose"; audioMode: "simultaneous" | "sequential"; clips: PreviewClipSnapshot[] } | null = null;
  let paidInputs: { assets: AssetRow[]; texts: string[] } | null = null;
  if (isPreview) {
    if (!composeEnabled()) throw new StudioError(503, "runs_disabled", "合成機能は現在メンテナンス中です。もうしばらくお待ちください。");
    if (!(await composeRuntimeAvailable())) throw new StudioError(503, "compose_unavailable", "合成機能は現在利用できません。しばらくしてから再度お試しください。");
    if (await composeAdmissionBlocked()) throw new StudioError(503, "compose_recovering", "合成機能は一時的に停止しています。復旧まで今しばらくお待ちください。"); // distinct code: UI can show "recovering", not "unavailable"
    const clips = await resolvePreviewClips(user, workflow, normNode, graph);
    if (!clips.length) throw new StudioError(400, "invalid_parameters", "合成できる上流の出力がありません。先に上流ノードを実行してください。");
    const audioMode = (normNode.data.parameters as any)?.audioMode === "sequential" ? "sequential" as const : "simultaneous" as const;
    previewSnapshot = { mode: "local-compose", audioMode, clips };
    inputHash = createHash("sha256").update(JSON.stringify(previewSnapshot)).digest("hex");
  } else {
    if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // non-preview runs always bind a stored quote
    paidInputs = await resolveInputs(user, workflow, normNode, graph);
    inputHash = parametersHash({ nodeId: normNode.id, modelId: normNode.data.modelId ?? null, prompt: normNode.data.prompt ?? "", parameters: normNode.data.parameters ?? {}, inputs: paidInputs.assets.map((a) => a.id).sort() });
  }

  // Idempotent replay: FULL binding - user/workflow/node/quote AND the current
  // inputHash. A key owned by another binding is a conflict, never a silent leak.
  const [existing] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
  if (existing) {
    if (existing.userId !== user.id || existing.workflowId !== workflow.id || existing.nodeId !== node.id || existing.quoteId !== quoteId || existing.inputHash !== inputHash) {
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }
    return existing;
  }

  // ---- Local composition (ticketless 0-credit path) ----
  // Bypasses quote/authorize/settle entirely: payments ruled 2026-11-04 that
  // the PRD's min-1 conversion applies only to provider-usage conversion, and
  // this path has no provider usage. No ticket means failure needs no refund
  // and billingStatus stays "none" for the run's whole life.
  if (isPreview) {
    // Atomic per-user admission (lead API13): the advisory xact lock serializes
    // the inflight check + insert per user, closing the check-then-insert race.
    const inserted = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id + ":studio-compose-inflight"}))`);
      const inflight = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
        .where(and(eq(studioNodeRuns.userId, user.id), eq(studioNodeRuns.nodeType, "preview"), inArray(studioNodeRuns.status, ["queued", "running"])))
        .limit(COMPOSE_PER_USER_INFLIGHT);
      if (inflight.length >= COMPOSE_PER_USER_INFLIGHT) throw new StudioError(429, "too_many_requests", "合成ジョブが混み合っています。完了を待ってから再度お試しください。");
      return tx.insert(studioNodeRuns).values({
        workflowId: workflow.id, nodeId: node.id, userId: user.id, nodeType: node.data.kind,
        modelId: "local/ffmpeg-compose", quoteId: null, ticketId: null, status: "queued",
        billingStatus: "none", inputHash, requestSnapshot: previewSnapshot, idempotencyKey,
      }).onConflictDoNothing({ target: studioNodeRuns.idempotencyKey }).returning();
    });
    if (!inserted.length) {
      const [dup] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.idempotencyKey, idempotencyKey)).limit(1);
      if (dup && dup.userId === user.id && dup.workflowId === workflow.id && dup.nodeId === node.id && dup.quoteId === null && dup.inputHash === inputHash) return dup; // lost the race: winner's run, no double compose
      throw new StudioError(409, "idempotency_conflict", "このidempotencyKeyは別の実行で使用されています。");
    }
    return inserted[0];
  }

  const { assets, texts } = paidInputs!;
  if (!quoteId) throw new StudioError(400, "invalid_request", "quoteId が必要です。"); // unreachable: preview returned above; narrows for TS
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
    if (dup && dup.userId === user.id && dup.workflowId === workflow.id && dup.nodeId === node.id && dup.quoteId === quoteId && dup.inputHash === inputHash) return dup; // lost the race: no dispatch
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
  if (!studioStorage()) return; // unconfigured storage: nothing is deleted, nothing marked done (the sweep unit logs the skip)
  const rows = await db.select().from(studioAssets)
    .where(and(sql`${studioAssets.expiresAt} is not null`, lt(studioAssets.expiresAt, new Date()))) // app-Date bound: consistent with Date writes under any session TZ
    .orderBy(studioAssets.expiresAt) // deterministic oldest-first; per-row try/catch keeps one failure from skipping the rest
    .limit(10);
  const deadline = Date.now() + 60 * 1000; // bounded like every cleanup unit: never an indefinite stall on the poll
  for (const row of rows) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      await deleteObject(row.objectKey, AbortSignal.timeout(Math.min(30_000, remaining)));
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
// ---- Local composition runner ----
// Consumes queued preview runs. Downloads are pinned-fetch (signed URL ->
// verifyProviderUrl, no redirects off-origin) into UUID-named local files;
// ffmpeg/ffprobe only ever see local paths (no remote-URL SSRF surface).
// One compose per poll cycle keeps CPU bounded; wall clock is clamped inside
// runCompose. Temp dir is removed in a finally per attempt, and the janitor
// (sweepComposeOrphans, studio-compose-* prefix only, 1h TTL) covers crashes.
class ComposeLeaseLost extends Error {}

let lastStuckLogAt = 0;

// A stuck "running" preview run older than the wall-clock budget + margin
// blocks global admission (fail-closed). Honest 503 for new starts instead of
// queueing forever behind a dead worker.
export async function composeAdmissionBlocked(): Promise<boolean> {
  const stuckBefore = new Date(Date.now() - (COMPOSE_LIMITS.maxWallClockMs + 5 * 60 * 1000));
  const [stuck] = await db.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"), lt(studioNodeRuns.updatedAt, stuckBefore))).limit(1);
  return !!stuck;
}

// Durable reconciliation (lead/security API18): an aborted/failed compose may
// leave an uploaded object behind when cleanup itself failed or the worker
// died between putBytes and commit. Keys are deterministic
// (studio/{workflowId}/{runId}/composed.{mp4,m4a}), so a bounded sweep can
// delete any object owned by a FAILED run that has no committed asset row.
// Idempotent: deleting a missing key is a no-op.
// Persistent reconciliation with bounded backoff (lead API23):
// - a clean pass is NEVER terminal: every failed run is re-reconciled forever,
//   on a cadence that grows per consecutive clean pass (60s doubling to 24h),
//   so an object that lands LATE (after any number of clean passes) is still
//   deleted on a later pass. One-shot "done" was retired: timing is not
//   quiescence proof.
// - failed deletes back off (30s doubling to 15min) and never set lastCleanAt.
// - fairness: least-recently-attempted first (NULLS first), so any population
//   of permanent failures can never starve a new row.
const SWEEP_CLEAN_BASE_MS = 60 * 1000;
const SWEEP_CLEAN_CAP_MS = 24 * 60 * 60 * 1000;
const SWEEP_FAIL_BASE_MS = 30 * 1000;
const SWEEP_FAIL_CAP_MS = 15 * 60 * 1000;

let lastSweepStorageLogAt = 0;

export async function sweepFailedComposeObjects(): Promise<void> {
  if (!studioStorage()) { // unconfigured storage must never masquerade as a clean pass
    if (Date.now() - lastSweepStorageLogAt > 5 * 60 * 1000) {
      lastSweepStorageLogAt = Date.now();
      console.error("compose object sweep skipped: storage unavailable (R2 not configured)");
    }
    return;
  }
  const now = Date.now();
  const batchDeadline = now + 60 * 1000; // batch WALL-TIME cap: a stalled batch never starves the shared poll (billing/retention)
  const failed = await db.select({
    id: studioNodeRuns.id, workflowId: studioNodeRuns.workflowId, sweepAttemptedAt: studioNodeRuns.sweepAttemptedAt,
    sweepFailures: studioNodeRuns.sweepFailures, sweepCleanStreak: studioNodeRuns.sweepCleanStreak,
  }).from(studioNodeRuns)
    // Grace window: only reconcile runs failed for >60min. Runs become
    // "failed" either by the lease-owning worker itself (no late write
    // possible after its own failure) or by guarded operator recovery - which
    // REQUIRES verified host/pid exit first (fail-closed admission).
    .where(and(
      eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "failed"),
      lt(studioNodeRuns.updatedAt, new Date(now - 60 * 60 * 1000)),
      // App-Date bound via TYPED drizzle operators (raw sql fragments cannot
      // serialize Date params): writes and this bound share the same drizzle
      // timestamp serialization, correct under ANY DB session timezone -
      // never DB now() (security24).
      or(isNull(studioNodeRuns.sweepNextAttemptAt), lt(studioNodeRuns.sweepNextAttemptAt, new Date(now)))!,
      // Runs WITH a committed asset row are excluded at selection: their
      // object is a valid user asset - reconciliation must never touch it.
      sql`NOT EXISTS (SELECT 1 FROM studio_assets a WHERE a.run_id = studio_node_runs.id)`,
    ))
    .orderBy(sql`studio_node_runs.sweep_attempted_at ASC NULLS FIRST`).limit(25);
  for (const r of failed) {
    if (Date.now() > batchDeadline) break; // BEFORE any work for the row: unattempted rows stay UNCHANGED (no false failure demotion)
    // Row lease BEFORE external work: claim by advancing sweep_attempted_at
    // with a CAS on the selected value. A replica that loses the DB connection
    // mid-cycle can never clobber the new owner's counters (its completion
    // update CASes on ITS claim value, which no longer matches).
    const claimedAt = new Date();
    const claimed = await db.update(studioNodeRuns).set({ sweepAttemptedAt: claimedAt })
      .where(and(eq(studioNodeRuns.id, r.id),
        r.sweepAttemptedAt ? eq(studioNodeRuns.sweepAttemptedAt, r.sweepAttemptedAt) : isNull(studioNodeRuns.sweepAttemptedAt)))
      .returning({ id: studioNodeRuns.id });
    if (!claimed.length) continue; // another replica claimed it first
    const [a] = await db.select({ id: studioAssets.id }).from(studioAssets).where(eq(studioAssets.runId, r.id)).limit(1);
    let allOk = true;
    let deadlineHit = false;
    if (!a) {
      for (const ext of [".mp4", ".m4a"]) {
        const remaining = batchDeadline - Date.now();
        if (remaining <= 0) { deadlineHit = true; break; } // deadline gates EACH delete: a row starting late never overruns the batch
        try {
          await deleteObject(`studio/${r.workflowId}/${r.id}/composed${ext}`, AbortSignal.timeout(Math.min(30_000, remaining))); // bounded by remaining budget
        } catch (err) {
          allOk = false;
          console.error("compose object sweep failed", { runId: r.id, ext, err: String(err) });
        }
      }
    }
    if (deadlineHit) break; // this row's deletes never completed: leave it UNCHANGED for the next cycle (not a failure)
    const cleanStreak = allOk ? Math.min(r.sweepCleanStreak + 1, 1_000_000) : 0; // clamped: persisted counters stay well inside integer range
    const failures = allOk ? 0 : Math.min(r.sweepFailures + 1, 1_000_000);
    const delay = allOk
      ? Math.min(SWEEP_CLEAN_BASE_MS * 2 ** Math.min(cleanStreak - 1, 20), SWEEP_CLEAN_CAP_MS) // 60s,120s,...cap 24h
      : Math.min(SWEEP_FAIL_BASE_MS * 2 ** Math.min(failures - 1, 20), SWEEP_FAIL_CAP_MS);     // 30s,60s,...cap 15min
    const done = Date.now(); // FRESH completion clock: backoff is measured from when the row actually finished, never batch start
    await db.update(studioNodeRuns)
      .set({
        sweepAttemptedAt: new Date(done),
        sweepNextAttemptAt: new Date(done + delay),
        sweepFailures: failures,
        sweepCleanStreak: cleanStreak,
        ...(allOk ? { sweepLastCleanAt: new Date(done) } : {}),
      })
      .where(and(eq(studioNodeRuns.id, r.id), eq(studioNodeRuns.sweepAttemptedAt, claimedAt))); // CAS on OUR claim: stale replicas no-op
  }
}

async function runComposeQueue(deps: { billing: BillingService }): Promise<void> {
  if (!composeEnabled()) return; // separate from the paid-dispatch gate
  if (!(await composeRuntimeAvailable())) return; // runs stay queued until the image ships ffmpeg/ffprobe
  // FAIL-CLOSED stale admission (lead proposal 2026-11-04): a stuck "running"
  // preview run BLOCKS global admission until operator recovery with verified
  // process exit - never auto-released, because a frozen worker could still
  // be alive and its late writes are unfenceable from the DB alone. Stale
  // rows are logged for operator action, not flipped.
  const staleBefore = new Date(Date.now() - (COMPOSE_LIMITS.maxWallClockMs + 5 * 60 * 1000));
  const stuck = await db.select({ id: studioNodeRuns.id, userId: studioNodeRuns.userId, updatedAt: studioNodeRuns.updatedAt }).from(studioNodeRuns)
    .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"), lt(studioNodeRuns.updatedAt, staleBefore))).limit(1);
  if (stuck.length && Date.now() - lastStuckLogAt > 5 * 60 * 1000) { // rate-limited operator signal
    lastStuckLogAt = Date.now();
    console.error("STUDIO COMPOSE STUCK RUN - admission blocked until operator recovery with verified exit (runbook: verify the worker process is gone on the host, THEN flip the run to failed)", { runId: stuck[0].id, since: stuck[0].updatedAt });
  }

  // Global admission (lead API12): one concurrent composition across ALL API
  // instances, not per process. pg_try_advisory_xact_lock serializes the
  // check-and-claim; an already-running preview run is the semaphore row.
  const admittedId = await db.transaction(async (tx) => {
    const lockRes: any = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext('studio-compose-global')) AS ok`);
    const lockRow = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
    if (!lockRow?.ok) return null;
    const [active] = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.nodeType, "preview"), eq(studioNodeRuns.status, "running"))).limit(1);
    if (active) return null;
    const [next] = await tx.select({ id: studioNodeRuns.id }).from(studioNodeRuns)
      .where(and(eq(studioNodeRuns.status, "queued"), eq(studioNodeRuns.nodeType, "preview")))
      .orderBy(studioNodeRuns.createdAt).limit(1);
    if (!next) return null;
    const lease = randomUUID(); // ownership token (kie_task_id is unused on the compose path)
    const upd = await tx.update(studioNodeRuns).set({ status: "running", kieTaskId: lease, updatedAt: new Date() })
      .where(and(eq(studioNodeRuns.id, next.id), eq(studioNodeRuns.status, "queued"))).returning({ id: studioNodeRuns.id });
    return upd.length ? { id: next.id, lease } : null;
  });
  const queued: { run: RunRow; lease: string }[] = [];
  if (admittedId) {
    const [r] = await db.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, admittedId.id)).limit(1);
    if (r) queued.push({ run: r, lease: admittedId.lease });
  }
  // Fenced lease: every phase heartbeat touches updatedAt (keeps the janitor
  // off live runs) and PROVES ownership (status running + our token). A lost
  // lease aborts before any further side effect.
  const gateLease = async (runId: string, lease: string): Promise<void> => {
    const rows = await db.update(studioNodeRuns).set({ updatedAt: new Date() })
      .where(and(eq(studioNodeRuns.id, runId), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease)))
      .returning({ id: studioNodeRuns.id });
    if (!rows.length) throw new ComposeLeaseLost();
  };
  for (const { run, lease } of queued) {
    let workDir: string | null = null;
    const ac = new AbortController(); // lease loss aborts in-flight probe/encode (CPU fence)
    const hb = setInterval(() => {
      void gateLease(run.id, lease).catch((err) => { if (err instanceof ComposeLeaseLost) ac.abort(); });
    }, 60_000); // periodic heartbeat across long phases
    try {
      workDir = await makeComposeWorkDir(run.id);
      // Operator attribution for guarded recovery: argv only shows this path,
      // so record host/pid/workdir on the run row (stripped from the DTO).
      await db.update(studioNodeRuns)
        .set({ output: { ...(typeof run.output === "object" && run.output ? run.output as object : {}), composeHost: hostname(), composePid: process.pid, composeWorkDir: workDir } })
        .where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease)));
      const snapshot = run.requestSnapshot as { mode?: string; audioMode?: "simultaneous" | "sequential"; clips?: PreviewClipSnapshot[] } | null;
      const clipsIn = Array.isArray(snapshot?.clips) ? snapshot!.clips : [];
      if (!clipsIn.length) throw new StudioError(400, "invalid_snapshot", "合成スナップショットが空です。");

      const assetIds = clipsIn.map((c) => c.assetId).filter((v): v is string => typeof v === "string");
      const assetRows = assetIds.length ? await db.select().from(studioAssets).where(inArray(studioAssets.id, assetIds)) : [];
      const byId = new Map(assetRows.map((a) => [a.id, a]));
      const [wf] = await db.select({ ownerId: studioWorkflows.ownerId }).from(studioWorkflows).where(eq(studioWorkflows.id, run.workflowId)).limit(1);

      // Disk headroom BEFORE downloading: inputs (metadata-bounded) + output
      // budget + margin must fit the tmpdir filesystem. The VPS is small
      // (single-digit GB free); never assume capacity.
      const metaTotal = clipsIn.reduce((sum, c) => sum + (c.assetId ? (byId.get(c.assetId)?.sizeBytes ?? 0) : 0), 0);
      const fsInfo = await statfs(workDir);
      const freeBytes = Number(fsInfo.bavail) * Number(fsInfo.bsize);
      const needBytes = Math.min(metaTotal, COMPOSE_LIMITS.maxInputBytes) + COMPOSE_LIMITS.maxOutputBytes + COMPOSE_LIMITS.diskMarginBytes;
      if (freeBytes < needBytes) throw new StudioError(503, "compose_unavailable", "サーバのディスク空き容量が不足しています。しばらくしてから再度お試しください。");

      type Resolved = { clip: PreviewClipSnapshot; path?: string; probed?: Awaited<ReturnType<typeof probeInput>> };
      const resolved: Resolved[] = [];
      let totalBytes = 0;
      let actualBytes = 0;
      for (const c of clipsIn) {
        if (c.kind === "text") { resolved.push({ clip: c }); continue; }
        const a = c.assetId ? byId.get(c.assetId) : undefined;
        // Compose-time revalidation mirrors the start-time ACL (caller's own
        // asset OR the workflow owner's graph-referenced upload), and the
        // object key must match the start-time snapshot (guards swaps).
        if (!a || a.stale || a.objectKey !== c.objectKey || (a.userId !== run.userId && a.userId !== wf?.ownerId)) {
          throw new StudioError(403, "forbidden", "上流アセットが利用できなくなりました。もう一度合成を実行してください。");
        }
        totalBytes += a.sizeBytes ?? 0;
        if (totalBytes > COMPOSE_LIMITS.maxInputBytes) throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const signedUrl = await signedGetUrl(a.objectKey);
        const { bytes } = await downloadProviderFile(signedUrl, ac.signal); // pinned fetch, SSRF-guarded, lease-abortable
        actualBytes += bytes.length;
        if (actualBytes > COMPOSE_LIMITS.maxInputBytes) throw new StudioError(400, "compose_too_large", "合成対象の合計サイズが上限を超えています。");
        const path = join(workDir, randomUUID());
        await writeFile(path, bytes);
        const probed = await probeInput(path, c.kind as "video" | "image" | "audio", ac.signal);
        resolved.push({ clip: c, path, probed });
        await gateLease(run.id, lease); // heartbeat per input
      }

      const visuals = resolved.filter((d) => d.clip.kind !== "audio"); // text renders as title cards
      const audioOnly = visuals.length === 0;
      const width = visuals[0]?.probed?.width ?? 1280;
      const height = visuals[0]?.probed?.height ?? 720;
      const hasText = clipsIn.some((c) => c.kind === "text");
      const fontPath = process.env.STUDIO_COMPOSE_FONT ?? null;
      if (hasText && !fontPath) {
        // Honest failure, never a silent text-drop.
        throw new StudioError(500, "compose_unavailable", "テキスト合成にはサーバ側のフォント設定（STUDIO_COMPOSE_FONT）が必要です。");
      }

      const ext = audioOnly ? ".m4a" : ".mp4";
      const outPath = join(workDir, `out${ext}`);
      const plan: ComposePlan = {
        width, height, fontPath, outPath, audioMode: snapshot?.audioMode === "sequential" ? "sequential" : "simultaneous",
        clips: resolved.map((d) => ({
          nodeId: d.clip.nodeId,
          kind: d.clip.kind,
          path: d.path,
          text: d.clip.kind === "text" ? String(d.clip.text ?? "") : undefined,
          durationSeconds: d.clip.kind === "video" || d.clip.kind === "audio"
            ? d.probed!.durationSeconds
            : (typeof d.clip.durationSeconds === "number" ? d.clip.durationSeconds : 3),
          volume: typeof d.clip.volume === "number" ? d.clip.volume : 1,
          muted: d.clip.muted === true,
          width: d.probed?.width,
          height: d.probed?.height,
          hasAudio: d.probed?.hasAudio ?? false,
          demuxer: d.probed?.demuxer,
        })),
      };
      const totalSeconds = audioOnly
        ? (plan.audioMode === "sequential"
            ? plan.clips.reduce((sum, c) => sum + c.durationSeconds, 0)
            : Math.max(...plan.clips.map((c) => c.durationSeconds)))
        : plan.clips.filter((c) => c.kind !== "audio").reduce((sum, c) => sum + c.durationSeconds, 0);

      await runCompose(workDir, plan, ac.signal);
      if (ac.signal.aborted) throw new ComposeLeaseLost();
      await gateLease(run.id, lease); // heartbeat after encode
      const outStat = await stat(outPath);
      if (outStat.size > COMPOSE_LIMITS.maxOutputBytes) throw new StudioError(400, "compose_too_large", "合成結果が上限を超えています。");
      const body = await readFile(outPath); // bounded by the cap just checked
      const contentType = audioOnly ? "audio/mp4" : "video/mp4";
      const objectKey = `studio/${run.workflowId}/${run.id}/composed${ext}`;
      await gateLease(run.id, lease); // fence immediately before the object write
      const up = new AbortController();
      if (ac.signal.aborted) up.abort(); // already fenced before listener attach
      const upTimer = setTimeout(() => up.abort(), 120_000); // bounded upload
      const onLeaseLost = () => up.abort();                  // lease loss cancels the request itself
      ac.signal.addEventListener("abort", onLeaseLost, { once: true });
      try {
        await putBytes(objectKey, body, contentType, up.signal); // abortSignal cancels the ACTUAL S3 request
      } finally {
        clearTimeout(upTimer);
        ac.signal.removeEventListener("abort", onLeaseLost);
      }
      // No immediate delete on upload failure: PUT completion is uncertain and
      // a negative asset read cannot prove a still-inflight commit absent. The
      // aged terminal-state sweep (failed + >60min + no asset) is the ONLY
      // destructive path for composed objects.

      const planState = await deps.billing.getPlanState(run.userId).catch(() => null);
      const expiresAt = planState?.planKey ? null : new Date(Date.now() + RETENTION_MS);
      // Asset insert + terminal success are ATOMIC in one tx that takes the
      // run row FOR UPDATE: the janitor's fail-update blocks behind our row
      // lock, so there is no check-then-insert interleave and no
      // asset-committed/terminal-failed split. On lease loss the tx rolls
      // back (no asset row); the uploaded object is PRESERVED for the aged
      // terminal-state sweep - never deleted immediately on uncertain outcome.
      let asset: AssetRow | undefined;
      try {
        await withStorageQuota(deps.billing, run.userId, body.length, async (tx) => {
          const lockRes: any = await tx.execute(sql`SELECT id FROM studio_node_runs WHERE id = ${run.id} AND status = 'running' AND kie_task_id = ${lease} FOR UPDATE`);
          const locked = Array.isArray(lockRes) ? lockRes[0] : lockRes?.rows?.[0];
          if (!locked) throw new ComposeLeaseLost();
          const rows = await tx.insert(studioAssets).values({
            workflowId: run.workflowId, runId: run.id, userId: run.userId,
            kind: audioOnly ? "audio" : "video", source: "generated",
            objectKey, fileName: `preview-${run.id.slice(0, 8)}${ext}`, contentType, sizeBytes: body.length,
            expiresAt,
          }).onConflictDoNothing().returning();
          asset = rows[0];
          await tx.update(studioNodeRuns).set({
            status: "succeeded", billingStatus: "none", creditsCharged: 0,
            output: { composed: true, clipCount: plan.clips.length, totalSeconds: Math.round(totalSeconds * 100) / 100 },
            updatedAt: new Date(),
          }).where(eq(studioNodeRuns.id, run.id)); // row lock held: state cannot change underfoot
        });
      } catch (err) {
        // Ambiguous outcome: PUT and/or tx may have COMMITTED despite the
        // error. PRESERVE the object; only the aged terminal-state sweep
        // deletes, after confirmed absence + safe age.
        throw err;
      }
      await markDownstreamStale(run);
    } catch (e: any) {
      if (e instanceof ComposeLeaseLost) {
        // Another owner fenced us out (janitor/new lease): leave the row to them.
        console.error("studio compose lease lost", { runId: run.id });
        continue;
      }
      // No money ever moved on this path: failure is failed, nothing to refund.
      const message = String(e?.message ?? e).slice(0, 500);
      console.error("studio compose failed", { runId: run.id, err: message });
      await db.update(studioNodeRuns).set({
        status: "failed", errorMessage: failureMessage(message), billingStatus: "none",
        updatedAt: new Date(),
      }).where(and(eq(studioNodeRuns.id, run.id), eq(studioNodeRuns.status, "running"), eq(studioNodeRuns.kieTaskId, lease))); // fenced: the UPDATE waits behind any pending tx row lock, then re-evaluates WHERE - a concurrently COMMITTED success is observed (no match, no false failure flip). Real-PG interleaving proof remains OPEN (lead-owned).
    } finally {
      clearInterval(hb);
      if (workDir) await cleanupComposeWorkDir(workDir);
    }
  }
}

export async function pollStudioRuns(deps: { billing: BillingService }): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    await runLlmQueue(deps);          // paid dispatch: internally gated
    await runComposeQueue(deps);      // free local composition: internally gated
    await pollKieTasks(deps);         // provider status read + settle
    await reconcileUncertainStarts(deps); // billing follow-through, no resend
    await reconcileBilling(deps);     // durable money-state follow-through
  } finally {
    polling = false;
  }
}

// Cleanup unit (lead25/security25/26): ISOLATED from the money-critical poll -
// own mutex, own timer, and a scoped global claim held on a DEDICATED max-1
// connection (session-level advisory lock): the shared pool is never held
// during external IO (no starvation/self-deadlock), and PG releases the lock
// automatically if the claim connection dies. No transaction spans external
// IO, so there is no aborted-tx state to recover: every unit is independently
// try/caught and one unit's failure never skips or poisons the others.
// Residual (flagged to lead): if the claim connection drops mid-cycle while
// an SDK delete is still in flight, another replica may start; deletes are
// idempotent and counter writes are CAS-fenced on the selected
// sweep_attempted_at, so the worst case is a duplicate idempotent DELETE,
// never clobbered counters.
let cleanupClaimClient: ReturnType<typeof postgres> | null = null;
function cleanupClaim(): ReturnType<typeof postgres> {
  if (!cleanupClaimClient) cleanupClaimClient = postgres(process.env.DATABASE_URL!, { max: 1 });
  return cleanupClaimClient;
}

let cleanupRunning = false;
export async function runCleanupSweeps(deps: { billing: BillingService }): Promise<void> {
  if (cleanupRunning) return;
  cleanupRunning = true;
  const claim = cleanupClaim();
  let held = false;
  try {
    const res = await claim`SELECT pg_try_advisory_lock(hashtext('studio-cleanup-global')) AS ok`;
    held = res?.[0]?.ok === true;
    if (!held) return; // another replica owns cleanup this cycle
    for (const unit of [
      () => sweepComposeOrphans(),       // janitor for orphaned compose temp dirs (studio-compose-* only, bounded 100/cycle)
      () => sweepFailedComposeObjects(), // reconcile objects owned by never-committed runs
      () => sweepExpiredAssets(),        // studio assets only
      () => applyPlanLapseRetention(deps), // prospective 30-day rule on lapse
    ]) {
      try {
        await unit();
      } catch (err) {
        console.error("studio cleanup unit failed (isolated; other units unaffected)", err);
      }
    }
  } finally {
    cleanupRunning = false;
    if (held) await claim`SELECT pg_advisory_unlock(hashtext('studio-cleanup-global'))`.catch(() => {}); // a dead connection already released server-side
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;
export function startStudioRunner(deps: { billing: BillingService }): void {
  billingRef = deps.billing;
  if (timer) return;
  if (process.env.STUDIO_BACKGROUND_ENABLED !== "1") return; // lead gates the whole loop for the first candidate
  timer = setInterval(() => { void pollStudioRuns(deps).catch((e) => console.error("studio runner cycle failed", e)); }, 5000);
  timer.unref?.();
  // Cleanup on its own 30s tick (per-row cadence is gated by next_attempt_at;
  // the tick only re-checks eligibility), fully isolated from the money poll.
  cleanupTimer = setInterval(() => { void runCleanupSweeps(deps).catch((e) => console.error("studio cleanup cycle failed", e)); }, 30_000);
  cleanupTimer.unref?.();
}

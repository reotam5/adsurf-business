// Routes for the three generation workflows: character sheet, prop sheet and
// story -> per-scene Shotcaller video generation.
// Credit flow (user direction 2026-11-02, verified iMessage "Negative allowed,
// they can't generate more from negative tho"): NO upfront deduction. Actual
// provider cost is charged after the work completes (or LLM-only cost when a
// later step fails); the charge MAY take the balance negative, and any
// non-positive balance blocks new generation starts. Negative balances are
// carried by the existing settlement path (pack debt), exactly like the
// ad-video pipeline overage rule. No production billing code is touched.

import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { db } from "./db/index.js";
import { assets, creditLedger, projects, users, workflowGenerations, workflowScenes, workflowStories } from "./db/schema.js";
import { getManagedSecret } from "./admin-secrets.js";
import { availableBalance, settleReservedCredits } from "./credit-reservations.js";
import { comfySubmit, comfyUploadImage } from "./comfy-client.js";
import { pruneToSelectedModel, setLoadImageFile, loadTemplate, CHAR_FACE_NODE, CHAR_OUTFIT_NODE } from "./comfy-workflows.js";
import {
  WORKFLOW_IMAGE_MODELS, WORKFLOW_VIDEO_MODELS, WORKFLOW_LLM_MODEL, WORKFLOW_PRICE_CARD_VERSION,
  WORKFLOW_LLM_RESERVE_PROVIDER_CREDITS, imageModel, videoModel,
  buildImageInput, buildVideoInput, estimateImageProviderCredits, estimateVideoProviderCredits,
  workflowBilledAppCredits, type ImageModelConfig, type VideoModelConfig,
  type WorkflowImageModelId, type WorkflowVideoModelId,
} from "./workflow-models.js";
import { characterLlmRequest, propLlmRequest, videoPlanLlmRequest, sceneRedraftLlmRequest, sceneChatLlmRequest, characterFinalPrompt } from "./workflow-prompts.js";

const s3 = process.env.R2_ENDPOINT
  ? new S3Client({ region: "auto", endpoint: process.env.R2_ENDPOINT, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } })
  : null;
const bucket = process.env.R2_BUCKET;
const LLM_ENDPOINT = process.env.KIE_WORKFLOW_LLM_ENDPOINT ?? "https://api.kie.ai/codex/v1/responses";

export interface WorkflowRouteDeps {
  signedInForProjectAccess: (req: any, reply: any) => Promise<any>;
  reserveUserCredits: (input: any) => Promise<any>; // unused: workflows no longer reserve (kept for wiring compatibility)
  insufficientCreditResponse: (result: any) => any;
}

async function kieApiKey(): Promise<string> {
  const key = await getManagedSecret("kie-api-key");
  if (!key) throw new Error("KIE_API_KEY が設定されていません");
  return key;
}

async function kieCreateTask(model: string, input: Record<string, unknown>): Promise<string> {
  const response = await fetch("https://api.kie.ai/api/v1/jobs/createTask", {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieApiKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, input }),
    signal: AbortSignal.timeout(45000),
  });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok || (body.code && body.code !== 200)) {
    if (response.status >= 500) throw new Error(`生成サービスが一時的に利用できません。時間をおいて再試行してください。(provider ${response.status})`);
    throw new Error(`Kie createTask: ${body.msg ?? response.statusText}`);
  }
  const taskId = String(body.data?.taskId ?? "");
  if (!taskId) throw new Error("Kie createTask returned no taskId");
  return taskId;
}

// gpt-6-luna via the Kie Responses API. Returns { text, providerCredits }.
// Hard cost bounds (no discretion): output capped via max_output_tokens; input
// capped by UTF-8 BYTES (a conservative token bound: BPE can emit at most ~1
// token per byte). The budget fits the real assembled requests: fixed
// instructions (Shotcaller skill ~58.5k chars) + capped user inputs
// (story 4000 / scene prompt 8000 / instruction 2000 chars, Japanese 3 bytes/char).
const LLM_MAX_INPUT_BYTES = 120000;
// Token caps keep one LLM call's cost small (gpt-6-luna rate card:
// input 6cr/1M tok, cache writes 7.5cr/1M, output 30cr/1M; caps: input <=120kB,
// output <=8192 tokens -> typical worst ~1.15 Kie credits). These caps limit
// provider spend per call; they are NOT a billing guarantee (multimodal image
// tokenization is metered by the provider).

async function kieLlm(request: { instructions: string; input: any[] }): Promise<{ text: string; providerCredits: number }> {
  const inputBytes = Buffer.byteLength(request.instructions, "utf8") + Buffer.byteLength(JSON.stringify(request.input), "utf8");
  if (inputBytes > LLM_MAX_INPUT_BYTES) throw new Error(`Kie LLM: input ${inputBytes} bytes exceeds hard cap ${LLM_MAX_INPUT_BYTES}`);
  const response = await fetch(LLM_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieApiKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: WORKFLOW_LLM_MODEL, instructions: request.instructions, input: request.input, max_output_tokens: 8192 }),
    signal: AbortSignal.timeout(180000),
  });
  const raw = await response.text();
  let body: any;
  try { body = JSON.parse(raw); } catch { throw new Error(`Kie LLM: unreadable response (${response.status})`); }
  if (!response.ok || (body.code && body.code !== 200)) {
    if (response.status >= 500) throw new Error(`生成サービスが一時的に利用できません。時間をおいて再試行してください。(provider ${response.status})`);
    throw new Error(`Kie LLM: ${body.msg ?? body.error?.message ?? response.statusText}`);
  }
  const text = (body.output ?? []).flatMap((item: any) => item.content ?? []).filter((x: any) => x.type === "output_text").map((x: any) => x.text).join("")
    || String(body.output_text ?? "");
  if (!text.trim()) throw new Error("Kie LLM: empty response");
  return { text: text.trim(), providerCredits: Number(body.credits_consumed ?? 0) };
}

function parseSceneChatJson(raw: string): { reply: string; scenes: { title: string; prompt: string }[] } {
  const clean = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("シーン案の出力を読み取れませんでした");
  const parsed = JSON.parse(clean.slice(start, end + 1));
  const replyText = String(parsed?.reply ?? "").trim() || "シーン案を更新しました。";
  const list = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
  if (!list.length) throw new Error("シーン案の出力を読み取れませんでした");
  return {
    reply: replyText,
    scenes: list.map((item: any, i: number) => ({ title: String(item?.title ?? `シーン ${i + 1}`).slice(0, 200), prompt: String(item?.prompt ?? "").trim() })).filter((s: any) => s.prompt),
  };
}

function parseScenesJson(raw: string): { title: string; prompt: string }[] {
  const clean = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = clean.indexOf("[");
  const end = clean.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("シーン案の出力を読み取れませんでした");
  const parsed = JSON.parse(clean.slice(start, end + 1));
  if (!Array.isArray(parsed) || !parsed.length) throw new Error("シーン案の出力を読み取れませんでした");
  return parsed.map((item: any, i: number) => ({
    title: String(item?.title ?? `シーン ${i + 1}`).slice(0, 200),
    prompt: String(item?.prompt ?? "").trim(),
  })).filter((s) => s.prompt);
}

async function ownedProject(req: any, reply: any, deps: WorkflowRouteDeps) {
  const u = await deps.signedInForProjectAccess(req, reply);
  if (!u) return null;
  const [project] = await db.select().from(projects).where(and(eq(projects.id, req.params.id), eq(projects.userId, u.id)));
  if (!project) { reply.code(404).send({ error: "プロジェクトが見つかりません" }); return null; }
  return { u, project };
}

const comfyEnabled = () => process.env.COMFY_WORKFLOWS_ENABLED === "1";

async function uploadAssetBytesToComfy(asset: any): Promise<string> {
  const url = await signedAssetUrl(asset);
  const res = await fetch(url);
  if (!res.ok) throw new Error("参照画像の取得に失敗しました");
  const uploaded = await comfyUploadImage(Buffer.from(await res.arrayBuffer()), asset.fileName || `${asset.id}.png`);
  return uploaded.name;
}

async function signedAssetUrl(asset: any, expiresIn = 3600): Promise<string> {
  if (!s3 || !bucket) throw new Error("ストレージが設定されていません");
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: asset.objectKey }), { expiresIn });
}

async function projectImageAssets(projectId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select().from(assets).where(eq(assets.projectId, projectId));
  return rows.filter((a: any) => ids.includes(a.id) && String(a.contentType).startsWith("image/"));
}

const maxImagePlaceholder = (prompt: string) => {
  let max = -1;
  for (const m of prompt.matchAll(/@image(\d+)/g)) max = Math.max(max, Number(m[1]));
  return max;
};

export function registerWorkflowRoutes(app: any, deps: WorkflowRouteDeps) {
  // Model catalog + verified per-config provider rates for the estimate UI.
  app.get("/api/workflow/models", async (req: any, reply: any) => {
    const u = await deps.signedInForProjectAccess(req, reply);
    if (!u) return;
    return {
      llmModel: WORKFLOW_LLM_MODEL,
      priceCardVersion: WORKFLOW_PRICE_CARD_VERSION,
      imageModels: WORKFLOW_IMAGE_MODELS,
      videoModels: WORKFLOW_VIDEO_MODELS,
      estimates: {
        image: Object.fromEntries(WORKFLOW_IMAGE_MODELS.map((m) => [m.id, workflowBilledAppCredits(estimateImageProviderCredits(m.id, m.defaults))])),
        video: Object.fromEntries(WORKFLOW_VIDEO_MODELS.map((m) => [m.id, workflowBilledAppCredits(estimateVideoProviderCredits(m.id, m.defaults))])),
      },
      storyBreakdownCredits: workflowBilledAppCredits(WORKFLOW_LLM_RESERVE_PROVIDER_CREDITS),
      comfy: comfyEnabled(),
      estimateNote: "推定クレジット。実際の請求は生成完了時にプロバイダ実消費で精算されます。",
    };
  });

  // ---- character sheet -----------------------------------------------------
  app.post("/api/projects/:id/workflow/character-sheet", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });

    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const modelId = String(req.body?.model ?? "") as WorkflowImageModelId;
    const m = imageModel(modelId);
    if (!m) return reply.code(400).send({ error: "画像モデルを選んでください" });
    const cfg = (req.body?.config ?? {}) as ImageModelConfig;
    const faceAssetId = String(req.body?.faceAssetId ?? "");
    const outfitAssetId = String(req.body?.outfitAssetId ?? "");
    const outfitText = String(req.body?.outfitText ?? "").trim().slice(0, 2000);
    if (!faceAssetId) return reply.code(400).send({ error: "顔の参照画像を選んでください" });
    if (!outfitAssetId && !outfitText) return reply.code(400).send({ error: "衣装の参照画像か、衣装の説明文が必要です" });
    if (comfyEnabled() && !outfitAssetId) return reply.code(400).send({ error: "衣装の参照画像を選んでください（現在のワークフローでは衣装のテキスト指定に対応していません）" });
    const wanted = [faceAssetId, ...(outfitAssetId ? [outfitAssetId] : [])];
    const rows = await projectImageAssets(project.id, wanted);
    if (rows.length !== wanted.length) return reply.code(400).send({ error: "参照画像がプロジェクト内に見つかりません" });
    const faceUrl = await signedAssetUrl(rows.find((a: any) => a.id === faceAssetId));
    const outfitUrl = outfitAssetId ? await signedAssetUrl(rows.find((a: any) => a.id === outfitAssetId)) : undefined;

    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await gatedWorkflowStart(u.id, async (tx) => {
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "character_sheet", model: modelId, prompt: "",
          inputAssetIds: wanted, config: { ...cfg, llmProviderCredits: 0, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }

    if (comfyEnabled()) {
      try {
        // The ComfyUI graph runs its own GPT prompt step, so the app-side LLM
        // call is skipped; its credits arrive in the comfy history receipt.
        await openPendingSettlement(u.id, project.id, chargeKey, "キャラクターシート生成の実費精算");
        const faceName = await uploadAssetBytesToComfy(rows.find((a: any) => a.id === faceAssetId));
        const outfitName = await uploadAssetBytesToComfy(rows.find((a: any) => a.id === outfitAssetId));
        const graph = pruneToSelectedModel("character", modelId);
        setLoadImageFile(graph, CHAR_FACE_NODE, faceName);
        setLoadImageFile(graph, CHAR_OUTFIT_NODE, outfitName);
        const promptId = await comfySubmit(graph);
        await attachProviderTaskId(g.id, "comfy:" + promptId);
        return { generation: { ...g, providerTaskId: "comfy:" + promptId } };
      } catch (e: any) {
        await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
        req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow character-sheet comfy start failed");
        return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e?.message ?? e).slice(0, 300)}` });
      }
    }

    let llmCredits = 0;
    try {
      // Durable pending marker BEFORE the provider call: a crash between
      // provider billing and our settle leaves a reconcileable record, never a
      // silent loss. Closed by settleActualDurable or the worker settle.
      await openPendingSettlement(u.id, project.id, chargeKey, "キャラクターシート生成の実費精算");
      const llm = await kieLlm(characterLlmRequest({ faceUrl, outfitUrl, outfitText: outfitAssetId ? undefined : outfitText }));
      llmCredits = llm.providerCredits;
      const prompt = characterFinalPrompt(llm.text);
      // Persist and settle the known LLM cost BEFORE the next provider step:
      // the LLM stage is billed immediately under wf-settle:<key>; the worker
      // later bills only the task's creditsConsumed under wf-settle:<key>:task.
      await db.update(workflowGenerations).set({ prompt, config: { ...cfg, llmProviderCredits: llm.providerCredits, reservationKey: chargeKey } }).where(eq(workflowGenerations.id, g.id));
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llm.providerCredits, description: "キャラクターシート生成のLLM実費精算" });
      const taskId = await kieCreateTask(modelId, buildImageInput(modelId, prompt, outfitUrl ? [faceUrl, outfitUrl] : [faceUrl], cfg));
      await attachProviderTaskId(g.id, taskId);
      return { generation: { ...g, prompt, providerTaskId: taskId } };
    } catch (e: any) {
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "失敗したキャラクターシート生成のLLM実費" });
      req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow character-sheet start failed");
      return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  // ---- prop sheet ----------------------------------------------------------
  app.post("/api/projects/:id/workflow/prop-sheet", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });

    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const modelId = String(req.body?.model ?? "") as WorkflowImageModelId;
    const m = imageModel(modelId);
    if (!m) return reply.code(400).send({ error: "画像モデルを選んでください" });
    const cfg = (req.body?.config ?? {}) as ImageModelConfig;
    const assetIds = Array.isArray(req.body?.assetIds) ? req.body.assetIds.map((x: any) => String(x)).slice(0, m.maxRefs) : [];
    if (!assetIds.length) return reply.code(400).send({ error: "プロップの参照画像を1枚以上選んでください" });
    const rows = await projectImageAssets(project.id, assetIds);
    if (rows.length !== assetIds.length) return reply.code(400).send({ error: "参照画像がプロジェクト内に見つかりません" });
    const urls = await Promise.all(assetIds.map(async (id: string) => signedAssetUrl(rows.find((a: any) => a.id === id))));

    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await gatedWorkflowStart(u.id, async (tx) => {
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "prop_sheet", model: modelId, prompt: "",
          inputAssetIds: assetIds, config: { ...cfg, llmProviderCredits: 0, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }

    if (comfyEnabled()) {
      try {
        await openPendingSettlement(u.id, project.id, chargeKey, "プロップシート生成の実費精算");
        const graph = pruneToSelectedModel("prop", modelId);
        const batchInputs = graph["19"].inputs;
        const slotKeys = Object.keys(batchInputs).filter((k) => k.startsWith("images.image")).sort();
        const slotNodes = slotKeys.map((k) => String(batchInputs[k][0]));
        for (let i = 0; i < assetIds.length; i++) {
          const upName = await uploadAssetBytesToComfy(rows.find((a: any) => a.id === assetIds[i]));
          const nodeId = slotNodes[i];
          if (nodeId) setLoadImageFile(graph, nodeId, upName);
          else { const nid = `u${100 + i}`; graph[nid] = { class_type: "LoadImage", inputs: { image: upName } }; batchInputs[`images.image${i}`] = [nid, 0]; }
        }
        for (let i = assetIds.length; i < slotNodes.length; i++) { delete graph[slotNodes[i]]; delete batchInputs[slotKeys[i]]; }
        const promptId = await comfySubmit(graph);
        await attachProviderTaskId(g.id, "comfy:" + promptId);
        return { generation: { ...g, providerTaskId: "comfy:" + promptId } };
      } catch (e: any) {
        await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
        req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow prop-sheet comfy start failed");
        return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e?.message ?? e).slice(0, 300)}` });
      }
    }

    let llmCredits = 0;
    try {
      // Durable pending marker BEFORE the provider call: a crash between
      // provider billing and our settle leaves a reconcileable record, never a
      // silent loss. Closed by settleActualDurable or the worker settle.
      await openPendingSettlement(u.id, project.id, chargeKey, "プロップシート生成の実費精算");
      const llm = await kieLlm(propLlmRequest({ imageUrls: urls }));
      llmCredits = llm.providerCredits;
      const prompt = llm.text;
      // Persist and settle the known LLM cost BEFORE the next provider step.
      await db.update(workflowGenerations).set({ prompt, config: { ...cfg, llmProviderCredits: llm.providerCredits, reservationKey: chargeKey } }).where(eq(workflowGenerations.id, g.id));
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llm.providerCredits, description: "プロップシート生成のLLM実費精算" });
      const taskId = await kieCreateTask(modelId, buildImageInput(modelId, prompt, urls, cfg));
      await attachProviderTaskId(g.id, taskId);
      return { generation: { ...g, prompt, providerTaskId: taskId } };
    } catch (e: any) {
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "失敗したプロップシート生成のLLM実費" });
      req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow prop-sheet start failed");
      return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  // ---- video: story -> scene drafts ---------------------------------------
  app.post("/api/projects/:id/workflow/stories", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });

    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const modelId = String(req.body?.videoModel ?? "") as WorkflowVideoModelId;
    const m = videoModel(modelId);
    if (!m) return reply.code(400).send({ error: "動画モデルを選んでください" });
    const story = String(req.body?.story ?? "").trim();
    if (!story) return reply.code(400).send({ error: "物語(ストーリー)を書いてください" });
    if (story.length > 4000) return reply.code(400).send({ error: "物語は4000文字以内にしてください" });
    const cfg = { ...m.defaults, ...(req.body?.config ?? {}) } as VideoModelConfig;

    const chargeKey = "wf-charge:" + randomUUID();
    try {
      await precheckWorkflowSpend(u.id);
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }

    let llmCredits = 0;
    try {
      // Durable pending marker BEFORE the provider call: a crash between
      // provider billing and our settle leaves a reconcileable record, never a
      // silent loss. Closed by settleActualDurable or the worker settle.
      await openPendingSettlement(u.id, project.id, chargeKey, "シーン案作成の実費精算");
      const llm = await kieLlm(videoPlanLlmRequest({
        plot: story, refs: [], duration: cfg.duration ?? 10, aspectRatio: cfg.aspectRatio ?? "9:16", maxRefs: m.maxRefs,
      }));
      llmCredits = llm.providerCredits;
      // Record the known LLM charge on the durable pending marker immediately,
      // so a crash before settle leaves an auto-retryable known amount.
      await db.update(creditLedger).set({ description: JSON.stringify({ chargeAmount: workflowBilledAppCredits(llm.providerCredits), chargeKey, description: "シーン案作成の実費精算" } satisfies PendingSettlement) }).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + chargeKey)).catch(() => {});
      const scenes = parseScenesJson(llm.text);
      const [st] = await db.insert(workflowStories).values({ projectId: project.id, userId: u.id, story, videoModel: modelId, config: cfg }).returning();
      const inserted = [];
      for (let i = 0; i < scenes.length; i++) {
        const [sc] = await db.insert(workflowScenes).values({ storyId: st.id, sequence: i, title: scenes[i].title, prompt: scenes[i].prompt }).returning();
        inserted.push(sc);
      }
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llm.providerCredits, description: "シーン案作成のLLM実費精算" });
      return { story: st, scenes: inserted, llmProviderCredits: llm.providerCredits };
    } catch (e: any) {
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "失敗したシーン案作成のLLM実費" });
      req.log?.error({ err: String(e?.message ?? e) }, "workflow story creation failed");
      return reply.code(502).send({ error: `シーン案を作成できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  app.get("/api/projects/:id/workflow/stories", async (req: any, reply: any) => {
    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const stories = await db.select().from(workflowStories).where(eq(workflowStories.projectId, ctx.project.id)).orderBy(desc(workflowStories.createdAt));
    const out = [];
    for (const st of stories) {
      const scenes = await db.select().from(workflowScenes).where(eq(workflowScenes.storyId, st.id)).orderBy(workflowScenes.sequence);
      const withGen = [];
      for (const sc of scenes) {
        let generation = null;
        if (sc.latestGenerationId) {
          const [g] = await db.select().from(workflowGenerations).where(eq(workflowGenerations.id, sc.latestGenerationId));
          generation = g ? await serializeGeneration(g) : null;
        }
        withGen.push({ ...sc, generation });
      }
      out.push({ ...st, scenes: withGen });
    }
    return { stories: out };
  });

  // ---- video: chat-driven scene building ----------------------------------
  // The user chats with the agent; each message returns a conversational reply
  // AND the full updated Shotcaller scene list, which is persisted. Video
  // generation stays an explicit separate step per scene.
  app.post("/api/projects/:id/workflow/chat", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });
    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const message = String(req.body?.message ?? "").trim();
    if (!message) return reply.code(400).send({ error: "メッセージを書いてください" });
    if (message.length > 4000) return reply.code(400).send({ error: "メッセージは4000文字以内にしてください" });
    const storyId = String(req.body?.storyId ?? "");

    let st: any = null;
    let scenes: any[] = [];
    let modelId: string;
    let cfg: VideoModelConfig;
    if (storyId) {
      const [row] = await db.select().from(workflowStories).where(and(eq(workflowStories.id, storyId), eq(workflowStories.projectId, project.id)));
      if (!row) return reply.code(404).send({ error: "シーンが見つかりません" });
      st = row;
      modelId = st.videoModel;
      cfg = { ...(st.config as any) } as VideoModelConfig;
      scenes = await db.select().from(workflowScenes).where(eq(workflowScenes.storyId, st.id)).orderBy(workflowScenes.sequence);
    } else {
      modelId = String(req.body?.videoModel ?? "") as WorkflowVideoModelId;
      const m = videoModel(modelId);
      if (!m) return reply.code(400).send({ error: "動画モデルを選んでください" });
      cfg = { ...m.defaults, ...(req.body?.config ?? {}) } as VideoModelConfig;
    }
    const mInfo = videoModel(modelId as WorkflowVideoModelId);
    if (!mInfo) return reply.code(400).send({ error: "動画モデルが無効です" });

    try {
      await precheckWorkflowSpend(u.id);
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }

    const chargeKey = "wf-charge:" + randomUUID();
    let llmCredits = 0;
    try {
      // Durable pending marker BEFORE the provider call (crash-reconcilable).
      await openPendingSettlement(u.id, project.id, chargeKey, "シーンチャットの実費精算");
      const llm = await kieLlm(sceneChatLlmRequest({
        story: st ? st.story : message,
        scenes: scenes.map((s: any) => ({ title: s.title, prompt: s.prompt })),
        message, duration: cfg.duration ?? 10, aspectRatio: cfg.aspectRatio ?? "9:16", maxRefs: mInfo.maxRefs,
      }));
      llmCredits = llm.providerCredits;
      // Stamp the known LLM amount onto the pending marker immediately.
      await db.update(creditLedger).set({ description: JSON.stringify({ chargeAmount: workflowBilledAppCredits(llmCredits), chargeKey, description: "シーンチャットの実費精算" } satisfies PendingSettlement) }).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + chargeKey)).catch(() => {});
      const parsed = parseSceneChatJson(llm.text);
      if (!st) {
        const [row] = await db.insert(workflowStories).values({ projectId: project.id, userId: u.id, story: message, videoModel: modelId, config: cfg }).returning();
        st = row;
      }
      const existing = await db.select().from(workflowScenes).where(eq(workflowScenes.storyId, st.id)).orderBy(workflowScenes.sequence);
      const out = [];
      for (let i = 0; i < parsed.scenes.length; i++) {
        const next = parsed.scenes[i];
        if (i < existing.length) {
          const cur = existing[i];
          if (cur.prompt !== next.prompt || cur.title !== next.title) {
            const versions = [...(Array.isArray(cur.promptVersions) ? cur.promptVersions as any[] : []), { prompt: cur.prompt, replacedAt: new Date().toISOString(), instruction: message.slice(0, 500) }];
            const [upd] = await db.update(workflowScenes).set({ title: next.title, prompt: next.prompt, promptVersions: versions, updatedAt: new Date() }).where(eq(workflowScenes.id, cur.id)).returning();
            out.push(upd);
          } else out.push(cur);
        } else {
          const [ins] = await db.insert(workflowScenes).values({ storyId: st.id, sequence: i, title: next.title, prompt: next.prompt }).returning();
          out.push(ins);
        }
      }
      // Scenes the agent dropped are removed only while still ungenerated.
      for (let i = parsed.scenes.length; i < existing.length; i++) {
        const cur = existing[i];
        if (!["queued", "generating", "complete"].includes(cur.state)) await db.delete(workflowScenes).where(eq(workflowScenes.id, cur.id));
        else out.push(cur);
      }
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "シーンチャットの実費精算" });
      return { reply: parsed.reply, story: st, scenes: out, llmProviderCredits: llmCredits };
    } catch (e: any) {
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "失敗したシーンチャットのLLM実費" });
      req.log?.error({ err: String(e?.message ?? e) }, "workflow scene chat failed");
      return reply.code(502).send({ error: `シーン案を更新できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  // Re-draft one scene with a fix instruction; other scenes are untouched.
  app.post("/api/projects/:id/workflow/scenes/:sceneId/redraft", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });

    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const [scene] = await db.select().from(workflowScenes).where(eq(workflowScenes.id, req.params.sceneId));
    if (!scene) return reply.code(404).send({ error: "シーンが見つかりません" });
    const [st] = await db.select().from(workflowStories).where(and(eq(workflowStories.id, scene.storyId), eq(workflowStories.projectId, project.id)));
    if (!st) return reply.code(404).send({ error: "シーンが見つかりません" });
    const instruction = String(req.body?.instruction ?? "").trim();
    if (!instruction) return reply.code(400).send({ error: "修正内容を書いてください" });
    if (instruction.length > 2000) return reply.code(400).send({ error: "修正内容は2000文字以内にしてください" });

    const chargeKey = "wf-charge:" + randomUUID();
    try {
      await precheckWorkflowSpend(u.id);
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }
    let llmCredits = 0;
    try {
      // Durable pending marker BEFORE the provider call: a crash between
      // provider billing and our settle leaves a reconcileable record, never a
      // silent loss. Closed by settleActualDurable or the worker settle.
      await openPendingSettlement(u.id, project.id, chargeKey, "シーン案修正の実費精算");
      const llm = await kieLlm(sceneRedraftLlmRequest({ story: st.story, sceneTitle: scene.title, currentPrompt: scene.prompt, instruction }));
      llmCredits = llm.providerCredits;
      await db.update(creditLedger).set({ description: JSON.stringify({ chargeAmount: workflowBilledAppCredits(llm.providerCredits), chargeKey, description: "シーン案修正の実費精算" } satisfies PendingSettlement) }).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + chargeKey)).catch(() => {});
      const versions = [...(Array.isArray(scene.promptVersions) ? scene.promptVersions as any[] : []), { prompt: scene.prompt, replacedAt: new Date().toISOString(), instruction }];
      const [updated] = await db.update(workflowScenes).set({ prompt: llm.text, promptVersions: versions, updatedAt: new Date() }).where(eq(workflowScenes.id, scene.id)).returning();
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llm.providerCredits, description: "シーン案修正のLLM実費精算" });
      return { scene: updated, llmProviderCredits: llm.providerCredits };
    } catch (e: any) {
      await settleActualDurable({ userId: u.id, projectId: project.id, chargeKey, providerCredits: llmCredits, description: "失敗したシーン案修正のLLM実費" });
      req.log?.error({ err: String(e?.message ?? e) }, "workflow scene redraft failed");
      return reply.code(502).send({ error: `シーン案を修正できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  // Direct scene edit (prompt text, references, settings).
  app.patch("/api/projects/:id/workflow/scenes/:sceneId", async (req: any, reply: any) => {
    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const [scene] = await db.select().from(workflowScenes).where(eq(workflowScenes.id, req.params.sceneId));
    if (!scene) return reply.code(404).send({ error: "シーンが見つかりません" });
    const [st] = await db.select().from(workflowStories).where(and(eq(workflowStories.id, scene.storyId), eq(workflowStories.projectId, ctx.project.id)));
    if (!st) return reply.code(404).send({ error: "シーンが見つかりません" });
    if (["queued", "generating"].includes(scene.state)) return reply.code(409).send({ error: "生成中のシーンは編集できません" });
    const updates: any = { updatedAt: new Date() };
    if (typeof req.body?.prompt === "string") {
      const next = req.body.prompt.trim();
      if (!next) return reply.code(400).send({ error: "プロンプトを空にできません" });
      if (next.length > 8000) return reply.code(400).send({ error: "プロンプトは8000文字以内にしてください" });
      if (next !== scene.prompt) updates.promptVersions = [...(Array.isArray(scene.promptVersions) ? scene.promptVersions as any[] : []), { prompt: scene.prompt, replacedAt: new Date().toISOString(), instruction: "(直接編集)" }];
      updates.prompt = next;
    }
    if (typeof req.body?.title === "string") updates.title = req.body.title.slice(0, 200);
    if (Array.isArray(req.body?.refAssetIds)) {
      const ids = req.body.refAssetIds.map((x: any) => String(x)).slice(0, 12);
      const rows = await projectImageAssets(ctx.project.id, ids);
      if (rows.length !== ids.length) return reply.code(400).send({ error: "参照画像がプロジェクト内に見つかりません" });
      updates.refAssetIds = ids;
    }
    if (req.body?.config && typeof req.body.config === "object") updates.config = { ...(scene.config as any), ...req.body.config };
    const [updated] = await db.update(workflowScenes).set(updates).where(eq(workflowScenes.id, scene.id)).returning();
    return { scene: updated };
  });

  // Generate one scene. Scene references are mapped to the prompt's @imageN
  // placeholders in the order selected (user controls the mapping).
  app.post("/api/projects/:id/workflow/scenes/:sceneId/generate", async (req: any, reply: any) => {
    if (process.env.WORKFLOW_STARTS_ENABLED === "0") return reply.code(503).send({ error: "生成機能は現在メンテナンス中です。もうしばらくお待ちください。" });

    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const { u, project } = ctx;
    const [scene] = await db.select().from(workflowScenes).where(eq(workflowScenes.id, req.params.sceneId));
    if (!scene) return reply.code(404).send({ error: "シーンが見つかりません" });
    const [st] = await db.select().from(workflowStories).where(and(eq(workflowStories.id, scene.storyId), eq(workflowStories.projectId, project.id)));
    if (!st) return reply.code(404).send({ error: "シーンが見つかりません" });
    if (["queued", "generating"].includes(scene.state)) return reply.code(409).send({ error: "このシーンは生成中です" });
    const m = videoModel(st.videoModel);
    if (!m) return reply.code(400).send({ error: "動画モデルが無効です" });
    const cfg = { ...m.defaults, ...(st.config as any), ...(scene.config as any) } as VideoModelConfig;
    const refIds = (Array.isArray(scene.refAssetIds) ? scene.refAssetIds as any[] : []).map((x: any) => String(x));
    const needed = maxImagePlaceholder(scene.prompt) + 1;
    if (refIds.length < needed) return reply.code(400).send({ error: `このプロンプトには @image0〜@image${needed - 1} の参照が必要です。${needed}件の参照アセットを順番に選んでください。` });
    if (refIds.length > m.maxRefs) return reply.code(400).send({ error: `${m.label} の参照は最大${m.maxRefs}件です` });
    const rows = await projectImageAssets(project.id, refIds);
    if (rows.length !== refIds.length) return reply.code(400).send({ error: "参照画像がプロジェクト内に見つかりません" });
    const urls = await Promise.all(refIds.map(async (id: string) => signedAssetUrl(rows.find((a: any) => a.id === id), 21600)));

    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await gatedWorkflowStart(u.id, async (tx) => {
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "video_scene", model: st.videoModel, prompt: scene.prompt,
          inputAssetIds: refIds, config: { ...cfg, sceneId: scene.id, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send(insufficientWorkflowCredits(e));
      throw e;
    }

    if (comfyEnabled()) {
      try {
        const graph = loadTemplate("video");
        const batchInputs = graph["9"].inputs;
        const slotKeys = Object.keys(batchInputs).filter((k) => k.startsWith("images.image")).sort();
        const slotNodes = slotKeys.map((k) => String(batchInputs[k][0]));
        for (let i = 0; i < refIds.length; i++) {
          const a = rows.find((x: any) => x.id === refIds[i]);
          if (!a) throw new Error(`参照アセットが見つかりません: ${refIds[i]}`);
          setLoadImageFile(graph, slotNodes[i], await uploadAssetBytesToComfy(a));
        }
        for (let i = refIds.length; i < slotNodes.length; i++) {
          const nid = slotNodes[i];
          const stillUsed = Object.entries(graph).some(([otherId, other]: any) => otherId !== nid && otherId !== "9" && JSON.stringify((other as any).inputs ?? {}).includes(`"${nid}"`));
          if (stillUsed) throw new Error(`参照画像スロット ${nid} は他のノードからも参照されているため外せません`);
          delete graph[nid]; delete batchInputs[slotKeys[i]];
        }
        graph["18"].inputs.prompt = scene.prompt;
        const promptId = await comfySubmit(graph);
        await attachProviderTaskId(g.id, "comfy:" + promptId);
        await db.update(workflowScenes).set({ state: "generating", latestGenerationId: g.id, updatedAt: new Date() }).where(eq(workflowScenes.id, scene.id));
        return { generation: { ...g, providerTaskId: "comfy:" + promptId } };
      } catch (e: any) {
        await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
        req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow scene generate comfy start failed");
        return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e?.message ?? e).slice(0, 300)}` });
      }
    }

    try {
      const taskId = await kieCreateTask(st.videoModel, buildVideoInput(st.videoModel as WorkflowVideoModelId, scene.prompt, urls, cfg));
      await attachProviderTaskId(g.id, taskId);
      await db.update(workflowScenes).set({ state: "generating", latestGenerationId: g.id, updatedAt: new Date() }).where(eq(workflowScenes.id, scene.id));
      return { generation: { ...g, providerTaskId: taskId } };
    } catch (e: any) {
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
      req.log?.error({ err: String(e?.message ?? e), generationId: g.id }, "workflow scene generate start failed");
      return reply.code(502).send({ error: `生成を開始できませんでした: ${String(e.message ?? e).slice(0, 300)}` });
    }
  });

  // Generation history for a project (with signed output URLs).
  app.get("/api/projects/:id/workflow/generations", async (req: any, reply: any) => {
    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const type = String((req.query as any)?.type ?? "");
    const rows = await db.select().from(workflowGenerations).where(eq(workflowGenerations.projectId, ctx.project.id)).orderBy(desc(workflowGenerations.createdAt)).limit(100);
    const out = [];
    for (const g of rows) {
      if (type && g.type !== type) continue;
      out.push(await serializeGeneration(g));
    }
    return { generations: out };
  });

  // Favorite toggle for the asset library.
  app.post("/api/projects/:id/assets/:assetId/favorite", async (req: any, reply: any) => {
    const ctx = await ownedProject(req, reply, deps);
    if (!ctx) return;
    const favorite = req.body?.favorite === true;
    const [updated] = await db.update(assets).set({ favorite }).where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, ctx.project.id))).returning();
    if (!updated) return reply.code(404).send({ error: "アセットが見つかりません" });
    return { asset: { id: updated.id, favorite: updated.favorite } };
  });
}

async function serializeGeneration(g: any) {
  let outputUrl: string | null = null;
  if (g.outputAssetId && s3 && bucket) {
    const [a] = await db.select().from(assets).where(eq(assets.id, g.outputAssetId));
    if (a) outputUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: a.objectKey }), { expiresIn: 600 });
  }
  return { ...g, outputUrl };
}

function randomUUIDshort() { return randomUUID(); }

class WorkflowEligibilityError extends Error {
  constructor(public balance: number) { super("insufficient credits"); }
}

// New starts are blocked only while the balance is NEGATIVE - the user's
// literal rule ("Negative allowed, they can't generate more from negative
// tho"). No estimate check and no encumbrance: a start at 0 or low positive
// balance is allowed and will be charged actual cost afterwards, which may
// take the balance negative. The check runs inside a users-row FOR UPDATE
// transaction - the same lock used by reserveCredits and settleReservedCredits -
// so the decision is race-consistent with concurrent charges and reserves
// across all spend flows. Starts made while the balance is still
// non-negative can overshoot further negative, because actual charges settle
// only after the provider work finishes - that window is inherent to the
// user's actual-use rule, not an added restriction and not an approved
// bound on parallel unpaid exposure. A per-user concurrency cap was raised
// with the user as the bounding choice and is intentionally NOT implemented
// until they decide.
// Gate + start atomically: the balance<0 check and the start row insert share
// one users-row FOR UPDATE transaction (the same lock reserveCredits and
// settleReservedCredits take), so a start decision can never race a concurrent
// charge or reserve from any flow.
export async function gatedWorkflowStart<T>(userId: string, start: (tx: any) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const balance = await availableBalance(tx, userId);
    if (balance < 0) throw new WorkflowEligibilityError(balance);
    return start(tx);
  });
}

async function precheckWorkflowSpend(userId: string) {
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const balance = await availableBalance(tx, userId);
    if (balance < 0) throw new WorkflowEligibilityError(balance);
  });
}

function insufficientWorkflowCredits(e: WorkflowEligibilityError) {
  return { error: `クレジット残高がありません（現在: ${e.balance}）。チャージすると生成できます。実費は完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", balance: e.balance };
}

// Charge the ACTUAL provider credits consumed (never the estimate). The
// charge may take the balance negative - allowed per user direction; new
// starts are then blocked by the balance<0 gate. Settlement is idempotent via
// the chargeKey (wf-settle:<chargeKey> marker inside settleReservedCredits).
// A settlement failure is never silently dropped: a durable pending marker
// (0-amount generation_settlement_pending ledger row keyed
// wf-settle-pending:<chargeKey>) is written BEFORE the provider call, updated
// with the known charge amount on failure, and retried by the worker sweep
// until it lands. A crash between provider billing and our settle leaves the
// marker with an unknown amount, which the sweep flags for manual
// reconciliation - provider-accepted usage is never treated as free.
type PendingSettlement = { chargeAmount: number | null; chargeKey: string; description: string };

async function openPendingSettlement(userId: string, projectId: string, chargeKey: string, description: string) {
  const pending: PendingSettlement = { chargeAmount: null, chargeKey, description };
  // NOTE: the marker's reservationKey carries a :pending suffix on purpose -
  // settleReservedCredits treats any 0-amount row with the settlement
  // reservationKey as already-settled, which would silently skip the charge.
  await db.insert(creditLedger).values({
    userId, projectId, amount: 0, kind: "generation_settlement_pending", creditBucket: "pack",
    reservationKey: chargeKey + ":pending", description: JSON.stringify(pending),
    idempotencyKey: "wf-settle-pending:" + chargeKey,
  }).onConflictDoNothing();
}

// Attach the provider taskId to a start row. This REVIVES a row that the
// worker already flagged as unknown-acceptance (createTask returned after the
// grace window): the row goes back to 'generating' so polling and settlement
// resume, and the durable reconciliation marker is closed.
async function attachProviderTaskId(generationId: string, taskId: string, extraConfig?: Record<string, unknown>) {
  const [row] = await db.select({ config: workflowGenerations.config }).from(workflowGenerations).where(eq(workflowGenerations.id, generationId));
  const config = { ...((row?.config as any) ?? {}), ...(extraConfig ?? {}) };
  delete config.needsReconciliation;
  await db.update(workflowGenerations).set({ providerTaskId: taskId, state: "generating", errorMessage: null, config, updatedAt: new Date() }).where(eq(workflowGenerations.id, generationId));
  await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey, "wf-recon:" + generationId)).catch(() => {});
}

async function settleActualDurable(args: { userId: string; projectId: string; chargeKey: string; providerCredits: number; description: string }) {
  const chargeAmount = workflowBilledAppCredits(args.providerCredits);
  if (!chargeAmount) {
    await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + args.chargeKey)).catch(() => {});
    return;
  }
  try {
    await settleReservedCredits({
      userId: args.userId, projectId: args.projectId, reservationKey: args.chargeKey, chargeAmount,
      kind: "generation_settlement", description: args.description,
      idempotencyKey: "wf-settle:" + args.chargeKey,
    });
    await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + args.chargeKey)).catch(() => {});
  } catch (err) {
    console.error("WORKFLOW SETTLE FAILED - worker sweep will retry; reconciliation needed if this persists", { userId: args.userId, projectId: args.projectId, chargeKey: args.chargeKey, chargeAmount, err: String(err) });
    const pending: PendingSettlement = { chargeAmount, chargeKey: args.chargeKey, description: args.description };
    await db.insert(creditLedger).values({
      userId: args.userId, projectId: args.projectId, amount: 0, kind: "generation_settlement_pending", creditBucket: "pack",
      reservationKey: args.chargeKey + ":pending", description: JSON.stringify(pending),
      idempotencyKey: "wf-settle-pending:" + args.chargeKey,
    }).onConflictDoNothing().catch(() => {});
    await db.update(creditLedger).set({ description: JSON.stringify(pending) })
      .where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + args.chargeKey)).catch(() => {});
  }
}

// Retry hook for the worker sweep: settle a recorded pending charge.
// Idempotent - if the original settle actually landed, the marker inside
// settleReservedCredits short-circuits, and the pending marker is removed.
export async function retryPendingWorkflowSettlement(userId: string, projectId: string, pending: PendingSettlement) {
  if (pending.chargeAmount == null) return false;
  await settleReservedCredits({
    userId, projectId, reservationKey: pending.chargeKey, chargeAmount: pending.chargeAmount,
    kind: "generation_settlement", description: pending.description,
    idempotencyKey: "wf-settle:" + pending.chargeKey,
  });
  await db.delete(creditLedger).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + pending.chargeKey));
  return true;
}

// Routes for the three generation workflows: character sheet, prop sheet and
// story -> per-scene Shotcaller video generation.
// Credit flow (user direction 2026-11-02): no upfront reservations. The UI
// shows the verified estimate; the route pre-checks the available balance
// against the estimate plus any in-flight workflow estimates, then the worker
// settles the ACTUAL provider creditsConsumed after completion (LLM-only cost
// when a later step fails). Over-balance excess is carried as pack debt via
// the existing settlement path, same as the ad-video pipeline. No production
// billing code is touched.

import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { db } from "./db/index.js";
import { assets, creditLedger, projects, workflowGenerations, workflowScenes, workflowStories } from "./db/schema.js";
import { getManagedSecret } from "./admin-secrets.js";
import { getAvailableCreditBalance, settleReservedCredits } from "./credit-reservations.js";
import {
  WORKFLOW_IMAGE_MODELS, WORKFLOW_VIDEO_MODELS, WORKFLOW_LLM_MODEL, WORKFLOW_PRICE_CARD_VERSION,
  WORKFLOW_LLM_RESERVE_PROVIDER_CREDITS, imageModel, videoModel,
  buildImageInput, buildVideoInput, estimateImageProviderCredits, estimateVideoProviderCredits,
  workflowBilledAppCredits, type ImageModelConfig, type VideoModelConfig,
  type WorkflowImageModelId, type WorkflowVideoModelId,
} from "./workflow-models.js";
import { characterLlmRequest, propLlmRequest, videoPlanLlmRequest, sceneRedraftLlmRequest, characterFinalPrompt } from "./workflow-prompts.js";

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
// Hard upper bound for one LLM call's provider credits, from the verified
// gpt-6-luna rate card (https://kie.ai/gpt-6-sol-and-luna: input 6cr/1M tok,
// cache writes 7.5cr/1M tok, output 30cr/1M tok). Our caps: input <=120kB
// (<=120k tokens worst case) and output <=8192 tokens, so one call can cost at
// most 120000*7.5/1e6 + 8192*30/1e6 = ~1.15 Kie credits. 2 credits gives ~74%
// headroom. Eligibility checks use this bound, never the typical estimate, so
// settlement can never exceed the pre-checked amount (no debt possible).
const WORKFLOW_LLM_MAX_PROVIDER_CREDITS = 2;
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
    const wanted = [faceAssetId, ...(outfitAssetId ? [outfitAssetId] : [])];
    const rows = await projectImageAssets(project.id, wanted);
    if (rows.length !== wanted.length) return reply.code(400).send({ error: "参照画像がプロジェクト内に見つかりません" });
    const faceUrl = await signedAssetUrl(rows.find((a: any) => a.id === faceAssetId));
    const outfitUrl = outfitAssetId ? await signedAssetUrl(rows.find((a: any) => a.id === outfitAssetId)) : undefined;

    const bound = imageStartBound(modelId, cfg);
    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await db.transaction(async (tx) => {
        await precheckWorkflowSpend(tx, u.id, bound);
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "character_sheet", model: modelId, prompt: "",
          inputAssetIds: wanted, config: { ...cfg, llmProviderCredits: 0, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send({ error: `最低必要残高: ${e.required}クレジット（現在の残高: ${e.balance}）。実費のみ完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", required: e.required, balance: e.balance });
      throw e;
    }

    let llmCredits = 0;
    try {
      const llm = await kieLlm(characterLlmRequest({ faceUrl, outfitUrl, outfitText: outfitAssetId ? undefined : outfitText }));
      llmCredits = llm.providerCredits;
      const prompt = characterFinalPrompt(llm.text);
      const taskId = await kieCreateTask(modelId, buildImageInput(modelId, prompt, outfitUrl ? [faceUrl, outfitUrl] : [faceUrl], cfg));
      await db.update(workflowGenerations).set({ prompt, providerTaskId: taskId, config: { ...cfg, llmProviderCredits: llm.providerCredits, reservationKey: chargeKey } }).where(eq(workflowGenerations.id, g.id));
      return { generation: { ...g, prompt, providerTaskId: taskId } };
    } catch (e: any) {
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llmCredits, "失敗したキャラクターシート生成のLLM実費");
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

    const bound = imageStartBound(modelId, cfg);
    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await db.transaction(async (tx) => {
        await precheckWorkflowSpend(tx, u.id, bound);
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "prop_sheet", model: modelId, prompt: "",
          inputAssetIds: assetIds, config: { ...cfg, llmProviderCredits: 0, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send({ error: `最低必要残高: ${e.required}クレジット（現在の残高: ${e.balance}）。実費のみ完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", required: e.required, balance: e.balance });
      throw e;
    }

    let llmCredits = 0;
    try {
      const llm = await kieLlm(propLlmRequest({ imageUrls: urls }));
      llmCredits = llm.providerCredits;
      const prompt = llm.text;
      const taskId = await kieCreateTask(modelId, buildImageInput(modelId, prompt, urls, cfg));
      await db.update(workflowGenerations).set({ prompt, providerTaskId: taskId, config: { ...cfg, llmProviderCredits: llm.providerCredits, reservationKey: chargeKey } }).where(eq(workflowGenerations.id, g.id));
      return { generation: { ...g, prompt, providerTaskId: taskId } };
    } catch (e: any) {
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, g.id));
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llmCredits, "失敗したプロップシート生成のLLM実費");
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

    const bound = llmStartBound();
    const chargeKey = "wf-charge:" + randomUUID();
    try {
      await db.transaction(async (tx) => {
        await precheckWorkflowSpend(tx, u.id, bound);
        await tx.insert(creditLedger).values({ userId: u.id, projectId: project.id, amount: 0, kind: "generation_intent", creditBucket: "pack", reservationKey: chargeKey + ":intent", description: "シーン案作成の利用チェック", idempotencyKey: "wf-intent:" + chargeKey });
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send({ error: `最低必要残高: ${e.required}クレジット（現在の残高: ${e.balance}）。実費のみ完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", required: e.required, balance: e.balance });
      throw e;
    }

    let llmCredits = 0;
    try {
      const llm = await kieLlm(videoPlanLlmRequest({
        plot: story, refs: [], duration: cfg.duration ?? 10, aspectRatio: cfg.aspectRatio ?? "9:16", maxRefs: m.maxRefs,
      }));
      llmCredits = llm.providerCredits;
      const scenes = parseScenesJson(llm.text);
      const [st] = await db.insert(workflowStories).values({ projectId: project.id, userId: u.id, story, videoModel: modelId, config: cfg }).returning();
      const inserted = [];
      for (let i = 0; i < scenes.length; i++) {
        const [sc] = await db.insert(workflowScenes).values({ storyId: st.id, sequence: i, title: scenes[i].title, prompt: scenes[i].prompt }).returning();
        inserted.push(sc);
      }
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llm.providerCredits, "シーン案作成のLLM実費精算");
      return { story: st, scenes: inserted, llmProviderCredits: llm.providerCredits };
    } catch (e: any) {
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llmCredits, "失敗したシーン案作成のLLM実費");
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

    const bound = llmStartBound();
    const chargeKey = "wf-charge:" + randomUUID();
    try {
      await db.transaction(async (tx) => {
        await precheckWorkflowSpend(tx, u.id, bound);
        await tx.insert(creditLedger).values({ userId: u.id, projectId: project.id, amount: 0, kind: "generation_intent", creditBucket: "pack", reservationKey: chargeKey + ":intent", description: "シーン案修正の利用チェック", idempotencyKey: "wf-intent:" + chargeKey });
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send({ error: `最低必要残高: ${e.required}クレジット（現在の残高: ${e.balance}）。実費のみ完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", required: e.required, balance: e.balance });
      throw e;
    }
    let llmCredits = 0;
    try {
      const llm = await kieLlm(sceneRedraftLlmRequest({ story: st.story, sceneTitle: scene.title, currentPrompt: scene.prompt, instruction }));
      llmCredits = llm.providerCredits;
      const versions = [...(Array.isArray(scene.promptVersions) ? scene.promptVersions as any[] : []), { prompt: scene.prompt, replacedAt: new Date().toISOString(), instruction }];
      const [updated] = await db.update(workflowScenes).set({ prompt: llm.text, promptVersions: versions, updatedAt: new Date() }).where(eq(workflowScenes.id, scene.id)).returning();
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llm.providerCredits, "シーン案修正のLLM実費精算");
      return { scene: updated, llmProviderCredits: llm.providerCredits };
    } catch (e: any) {
      await chargeActualProviderCredits(u.id, project.id, chargeKey, llmCredits, "失敗したシーン案修正のLLM実費");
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

    const bound = workflowBilledAppCredits(estimateVideoProviderCredits(st.videoModel as WorkflowVideoModelId, cfg));
    const chargeKey = "wf-charge:" + randomUUID();
    let g: any;
    try {
      g = await db.transaction(async (tx) => {
        await precheckWorkflowSpend(tx, u.id, bound);
        const [row] = await tx.insert(workflowGenerations).values({
          projectId: project.id, userId: u.id, type: "video_scene", model: st.videoModel, prompt: scene.prompt,
          inputAssetIds: refIds, config: { ...cfg, sceneId: scene.id, reservationKey: chargeKey },
          state: "generating", providerTaskId: null, creditsReserved: 0,
        }).returning();
        return row;
      });
    } catch (e: any) {
      if (e instanceof WorkflowEligibilityError) return reply.code(402).send({ error: `最低必要残高: ${e.required}クレジット（現在の残高: ${e.balance}）。実費のみ完了後に精算されます。`, code: "INSUFFICIENT_CREDITS", required: e.required, balance: e.balance });
      throw e;
    }

    try {
      const taskId = await kieCreateTask(st.videoModel, buildVideoInput(st.videoModel as WorkflowVideoModelId, scene.prompt, urls, cfg));
      await db.update(workflowGenerations).set({ providerTaskId: taskId }).where(eq(workflowGenerations.id, g.id));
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

// Billed hard bound for one in-flight workflow generation: the fixed
// per-config task rate plus the bounded LLM maximum for image flows.
function generationBound(type: string, model: string, cfg: any): number {
  try {
    if (type === "video_scene") return workflowBilledAppCredits(estimateVideoProviderCredits(model as WorkflowVideoModelId, (cfg ?? {}) as VideoModelConfig));
    return workflowBilledAppCredits(WORKFLOW_LLM_MAX_PROVIDER_CREDITS + estimateImageProviderCredits(model as WorkflowImageModelId, (cfg ?? {}) as ImageModelConfig));
  } catch { return 0; }
}

// Sum of hard bounds for this user's in-flight workflow spend: 'generating'
// rows (task rate + LLM bound) plus LLM-only intent rows (LLM bound each).
async function inFlightWorkflowBound(executor: any, userId: string): Promise<number> {
  const rows = await executor.select({ type: workflowGenerations.type, model: workflowGenerations.model, config: workflowGenerations.config })
    .from(workflowGenerations).where(and(eq(workflowGenerations.userId, userId), eq(workflowGenerations.state, "generating"), sql`${workflowGenerations.createdAt} > now() - interval '2 hours'`));
  let total = 0;
  for (const r of rows) total += generationBound(r.type, r.model, r.config);
  const [intentRow] = await executor.select({ n: sql<number>`count(*)` }).from(creditLedger)
    .where(and(eq(creditLedger.userId, userId), eq(creditLedger.kind, "generation_intent"), sql`${creditLedger.createdAt} > now() - interval '2 hours'`));
  total += Number(intentRow?.n ?? 0) * workflowBilledAppCredits(WORKFLOW_LLM_MAX_PROVIDER_CREDITS);
  return total;
}

class WorkflowEligibilityError extends Error {
  constructor(public balance: number, public required: number) { super("insufficient credits"); }
}

// Pre-check under a per-user advisory lock: every insert of a generation row
// or LLM intent row runs inside this lock, so concurrent requests serialize
// and in-flight accounting is exact. Throws WorkflowEligibilityError.
async function precheckWorkflowSpend(tx: any, userId: string, bound: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
  const [row] = await tx.select({
    total: sql<number>`coalesce(sum(${creditLedger.amount}) filter (where coalesce(${creditLedger.creditBucket}, 'pack') = 'pack'), 0)
      + coalesce(sum(${creditLedger.amount}) filter (where ${creditLedger.creditBucket} = 'monthly' and ${creditLedger.expiresAt} > now()), 0)`,
  }).from(creditLedger).where(eq(creditLedger.userId, userId));
  const balance = Number(row?.total ?? 0);
  const inFlight = await inFlightWorkflowBound(tx, userId);
  if (balance < bound + inFlight) throw new WorkflowEligibilityError(balance, bound + inFlight);
}

// Eligibility bound for an image workflow (character/prop) and a video scene.
function imageStartBound(modelId: WorkflowImageModelId, cfg: ImageModelConfig): number {
  return workflowBilledAppCredits(WORKFLOW_LLM_MAX_PROVIDER_CREDITS + estimateImageProviderCredits(modelId, cfg));
}
function llmStartBound(): number {
  return workflowBilledAppCredits(WORKFLOW_LLM_MAX_PROVIDER_CREDITS);
}

// Charge the actual provider credits consumed (no reservation was held).
// settleReservedCredits with an unmatched key charges directly from the
// user's buckets; excess over balance is carried as pack debt.
async function chargeActualProviderCredits(userId: string, projectId: string, chargeKey: string, providerCredits: number, description: string) {
  try {
    const chargeAmount = workflowBilledAppCredits(providerCredits);
    if (chargeAmount) await settleReservedCredits({
      userId, projectId, reservationKey: chargeKey, chargeAmount,
      kind: "generation_settlement", description,
      idempotencyKey: "wf-settle:" + chargeKey,
    }).catch((err) => console.error("Workflow charge failed", err));
  } finally {
    await db.delete(creditLedger).where(and(eq(creditLedger.userId, userId), eq(creditLedger.kind, "generation_intent"), eq(creditLedger.reservationKey, chargeKey + ":intent"))).catch(() => {});
  }
}

// Chat image generation: gated start, Kie task, polling, result storage and
// actual-use billing. Billing semantics are the reviewed ones from
// feature/workflow-billing-actual-use @063af41 (workflow-routes.ts
// gatedWorkflowStart + worker.ts pollWorkflowGenerations), per the user's
// direction (Nov 2): no reservations; charge the provider's actual consumption
// after completion, even into a negative balance; block NEW starts only while
// the balance is negative. No per-user concurrency cap (the user has not
// decided on one) and no auto-reload involvement.
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { db } from "./db/index.js";
import { chatFiles, creditLedger, pendingFileDeletions, projects, users, workflowGenerations } from "./db/schema.js";
import { availableBalance, settleReservedCredits } from "./credit-reservations.js";
import { getManagedSecret } from "./admin-secrets.js";
import { buildImageTask, imageEstimate, validateImageRequest, type ImageRequest } from "./image-models.js";

export const CHAT_IMAGE_TYPE = "chat_image";

export class ImageStartError extends Error {
  constructor(public code: string, message: string, public balance?: number) { super(message); }
}

// Provider credits -> app credits (production billing formula).
export function billedAppCredits(providerCredits: number): number {
  const kieCreditUsd = Number(process.env.KIE_CREDIT_USD ?? 0.005);
  const usdToJpy = Number(process.env.USD_TO_JPY_RATE ?? 180);
  const creditYen = Number(process.env.APP_CREDIT_YEN ?? 0.5);
  const margin = Number(process.env.COST_MARGIN_MULTIPLIER ?? 2.5);
  return Math.ceil(providerCredits * kieCreditUsd * usdToJpy / creditYen * margin - 1e-9);
}

// Fail closed: image starts run only when this environment is explicitly
// enabled (CHAT_IMAGE_STARTS_ENABLED=1) and the shared maintenance switch
// (WORKFLOW_STARTS_ENABLED=0) is not set.
export function imageStartsEnabled() { return process.env.CHAT_IMAGE_STARTS_ENABLED === "1" && process.env.WORKFLOW_STARTS_ENABLED !== "0"; }

let s3Client: S3Client | null = null;
let bucketName: string | undefined;
// Workflow steps run from a separately bundled copy of this module, so the
// useStorage() singleton set at route registration is not visible there. Fall
// back to building the client from the same R2 env the server uses.
function storage(): { s3: S3Client; bucket: string } | null {
  if (s3Client && bucketName) return { s3: s3Client, bucket: bucketName };
  const endpoint = process.env.R2_ENDPOINT, bucket = process.env.R2_BUCKET;
  if (!endpoint || !bucket) return null;
  s3Client = new S3Client({ region: "auto", endpoint, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } });
  bucketName = bucket;
  return { s3: s3Client, bucket };
}
export function useStorage(client: S3Client | null, bucket: string | undefined) { s3Client = client; bucketName = bucket; }
// Read-only accessor for sibling modules (e.g. the view_images tool step).
export function storageFor() { return storage(); }

async function kieKey(): Promise<string> {
  const key = (await getManagedSecret("kie-api-key").catch(() => null)) ?? process.env.KIE_API_KEY;
  if (!key) throw new Error("KIE_API_KEY が設定されていません");
  return key;
}

// Kie answered and refused the task: definitely not accepted.
class KieRejected extends Error {}

async function kieCreateTask(body: { model: string; input: Record<string, unknown> }): Promise<string> {
  const response = await fetch(`${process.env.KIE_API_BASE ?? "https://api.kie.ai"}/api/v1/jobs/createTask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || (data.code && data.code !== 200)) {
    // A 5xx may or may not have created the task: treat as unknown acceptance.
    if (response.status >= 500) throw new Error(`生成サービスが一時的に利用できません (provider ${response.status})`);
    throw new KieRejected(`生成を開始できませんでした: ${String(data.msg ?? response.statusText).slice(0, 200)}`);
  }
  const taskId = String(data.data?.taskId ?? "");
  if (!taskId) throw new Error("Kie createTask returned no taskId");
  return taskId;
}

async function kieTaskInfo(taskId: string): Promise<any> {
  const response = await fetch(`${process.env.KIE_API_BASE ?? "https://api.kie.ai"}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
    headers: { Authorization: `Bearer ${await kieKey()}` }, signal: AbortSignal.timeout(20000),
  });
  const data: any = await response.json();
  if (!response.ok || data.code !== 200) throw new Error(`Kie task status: ${data.msg ?? response.statusText}`);
  return data.data ?? {};
}

function kieOutputUrl(data: any): string | null {
  const result = typeof data.resultJson === "string" ? JSON.parse(data.resultJson) : data.resultJson ?? {};
  return result.resultUrls?.[0] ?? null;
}

type PendingSettlement = { chargeAmount: number | null; chargeKey: string; description: string };

async function openPendingSettlement(userId: string, projectId: string, chargeKey: string, description: string) {
  const pending: PendingSettlement = { chargeAmount: null, chargeKey, description };
  // reservationKey carries ":pending": settleReservedCredits treats any 0-amount
  // row with the settlement reservationKey as already settled.
  await db.insert(creditLedger).values({
    userId, projectId, amount: 0, kind: "generation_settlement_pending", creditBucket: "pack",
    reservationKey: chargeKey + ":pending", description: JSON.stringify(pending),
    idempotencyKey: "wf-settle-pending:" + chargeKey,
  }).onConflictDoNothing();
}

const closePending = (chargeKey: string) =>
  db.delete(creditLedger).where(eq(creditLedger.idempotencyKey, "wf-settle-pending:" + chargeKey)).catch(() => {});

export type ImageStartInput = ImageRequest & { referenceFileIds: string[]; toolCallId: string; runId?: string };

// Validates, gates (balance < 0 blocks new starts, atomically with the row
// insert), writes the durable pending marker BEFORE the provider call, then
// submits. Returns once the task is SUBMITTED: the result is not ready.
export async function startImageGeneration(userId: string, projectId: string, input: ImageStartInput) {
  if (!imageStartsEnabled()) throw new ImageStartError("DISABLED", "生成機能は現在メンテナンス中です。もうしばらくお待ちください。");
  const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId))).limit(1);
  if (!project) throw new ImageStartError("NOT_FOUND", "プロジェクトが見つかりません");

  // Run-scoped key: step retries share run + tool call (dedupe); a new run can never reuse an old row.
  // Rows created before this change keep their stored reservationKey for settlement.
  if (!input.toolCallId || !input.runId) throw new ImageStartError("NO_EXECUTION_ID", "実行IDを確認できないため、画像生成を開始しませんでした");
  const chargeKey = `chatimg:${projectId}:${input.runId}:${input.toolCallId}`;
  // Idempotent per tool call: a retried step reuses the same generation.
  const existing = await db.select().from(workflowGenerations).where(and(eq(workflowGenerations.projectId, projectId), eq(workflowGenerations.type, CHAT_IMAGE_TYPE)));
  const prior = existing.find((g) => (g.config as any)?.reservationKey === chargeKey);
  if (prior) return { generationId: prior.id, state: prior.state, reused: true };

  const refIds = [...new Set(input.referenceFileIds)];
  const files = refIds.length ? await db.select().from(chatFiles).where(and(eq(chatFiles.projectId, projectId), isNull(chatFiles.deletedAt))) : [];
  const byId = new Map(files.map((f) => [f.id, f]));
  const refFiles = refIds.map((id) => byId.get(id));
  if (refFiles.some((f) => !f)) throw new ImageStartError("BAD_REFERENCE", "参照画像がこのプロジェクトに見つかりません");
  if (refFiles.some((f) => !String(f!.mimeType).startsWith("image/"))) throw new ImageStartError("BAD_REFERENCE", "参照できるのは画像ファイルだけです");

  const req: ImageRequest = { model: input.model, prompt: input.prompt, referenceCount: refIds.length, aspectRatio: input.aspectRatio, resolution: input.resolution, outputFormat: input.outputFormat };
  const valid = validateImageRequest(req);
  if (!valid.ok) throw new ImageStartError("INVALID", valid.error);

  const st = storage();
  if (!st) throw new ImageStartError("NO_STORAGE", "ファイルストレージが未設定です");

  // Gate + start row atomically (users-row FOR UPDATE, same lock as settlement).
  const row = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const balance = await availableBalance(tx, userId);
    if (balance < 0) throw new ImageStartError("INSUFFICIENT_CREDITS", `クレジット残高がありません（現在: ${balance}）。チャージすると生成できます。実費は完了後に精算されます。`, balance);
    if (refIds.length) {
      // Lock the referenced file rows. A permanent delete takes the same row
      // lock before tombstoning, so either this start fails cleanly here or
      // the delete waits and then sees this generation's in-flight row.
      const locked = await tx.select({ id: chatFiles.id }).from(chatFiles)
        .where(and(inArray(chatFiles.id, refIds), eq(chatFiles.projectId, projectId), isNull(chatFiles.deletedAt))).for("update");
      if (locked.length !== refIds.length) throw new ImageStartError("BAD_REFERENCE", "参照画像がこのプロジェクトに見つかりません");
    }
    const [g] = await tx.insert(workflowGenerations).values({
      projectId, userId, type: CHAT_IMAGE_TYPE, provider: "kie", model: valid.kieModel, prompt: input.prompt.trim(),
      inputAssetIds: refIds, state: "generating",
      config: { reservationKey: chargeKey, publicModel: input.model, aspectRatio: input.aspectRatio ?? null, resolution: input.resolution ?? null, outputFormat: input.outputFormat ?? null, toolCallId: input.toolCallId, runId: input.runId ?? null },
    }).returning();
    return g;
  });

  try {
    await openPendingSettlement(userId, projectId, chargeKey, "チャット画像生成の実費精算");
    const refUrls = await Promise.all(refFiles.map((f) => getSignedUrl(st.s3, new GetObjectCommand({ Bucket: st.bucket, Key: f!.storagePath }), { expiresIn: 3600 })));
    const task = buildImageTask(req, refUrls);
    // Debug record: request without signed reference URLs.
    const debugBody = { model: task.model, input: { ...task.input, ...(refUrls.length ? { [valid.def.refField!]: refUrls.map((_, i) => `<reference ${i + 1}: ${refFiles[i]!.filename}>`) } : {}) } };
    await db.update(workflowGenerations).set({ config: { ...(row.config as any), kieRequest: debugBody }, updatedAt: new Date() }).where(eq(workflowGenerations.id, row.id));
    const taskId = await kieCreateTask(task);
    await db.update(workflowGenerations).set({ providerTaskId: taskId, updatedAt: new Date() }).where(eq(workflowGenerations.id, row.id));
    return { generationId: row.id, state: "generating", reused: false };
  } catch (e: any) {
    if (e instanceof KieRejected || e instanceof ImageStartError) {
      // Provider definitely did not accept: nothing to charge.
      await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(e.message).slice(0, 500), updatedAt: new Date() }).where(eq(workflowGenerations.id, row.id));
      await closePending(chargeKey);
      throw new ImageStartError("REJECTED", e.message);
    }
    // Unknown acceptance (timeout/network/5xx): keep row + pending marker; the
    // poller flags it for manual reconciliation. Never auto-resend.
    console.error("CHAT IMAGE START UNCERTAIN - provider may have accepted the task", { generationId: row.id, err: String(e?.message ?? e) });
    return { generationId: row.id, state: "generating", reused: false, uncertain: true };
  }
}

export async function imageGenerationStatus(projectId: string, generationId: string) {
  const [g] = await db.select().from(workflowGenerations).where(and(eq(workflowGenerations.id, generationId), eq(workflowGenerations.projectId, projectId), eq(workflowGenerations.type, CHAT_IMAGE_TYPE)));
  if (!g) return null;
  const cfg: any = g.config ?? {};
  let url: string | null = null, fileId: string | null = null;
  if (g.outputAssetId) {
    const [f] = await db.select().from(chatFiles).where(eq(chatFiles.id, g.outputAssetId));
    const st = storage();
    if (f && !f.deletedAt && st) { fileId = f.id; url = await getSignedUrl(st.s3, new GetObjectCommand({ Bucket: st.bucket, Key: f.storagePath }), { expiresIn: 3600 }); }
  }
  return {
    id: g.id, state: g.state === "complete" ? "complete" : g.state === "failed" ? (cfg.needsReconciliation ? "needs_reconciliation" : "failed") : "generating",
    progress: g.progress, usagePending: !!cfg.usageUnknown, error: g.errorMessage, model: cfg.publicModel ?? g.model, prompt: g.prompt, url, fileId,
  };
}

// DEV debugger: image requests/results for a project (reference URLs redacted).
export async function imageGenerationDebug(projectId: string) {
  const rows = await db.select().from(workflowGenerations).where(and(eq(workflowGenerations.projectId, projectId), eq(workflowGenerations.type, CHAT_IMAGE_TYPE)));
  return rows.map((g) => ({ id: g.id, state: g.state, createdAt: g.createdAt, providerTaskId: g.providerTaskId, request: (g.config as any)?.kieRequest ?? null, result: (g.config as any)?.kieResult ?? null, error: g.errorMessage }));
}

export { imageEstimate };

async function settleTask(wg: any, reservationKey: string, taskCredits: number, description: string) {
  if (!reservationKey || !(taskCredits > 0)) return;
  await settleReservedCredits({
    userId: wg.userId, projectId: wg.projectId, reservationKey: reservationKey + ":task", chargeAmount: billedAppCredits(taskCredits),
    kind: "generation_settlement", description, idempotencyKey: "wf-settle:" + reservationKey + ":task",
  });
}

// Poll in-flight chat image generations. Settlement happens BEFORE the row
// goes terminal and BEFORE the output download, so provider usage is never lost.
export async function pollImageGenerations() {
  const st = storage();
  if (!st) return;
  let active: any[] = [];
  try { active = await db.select().from(workflowGenerations).where(and(eq(workflowGenerations.type, CHAT_IMAGE_TYPE), eq(workflowGenerations.state, "generating"))); }
  catch (e) { console.warn("chat image poll failed", e); return; }
  for (const wg of active) {
    const cfg: any = wg.config ?? {};
    const reservationKey = String(cfg.reservationKey ?? "");
    if (!wg.providerTaskId) {
      if (Date.now() - new Date(wg.createdAt).getTime() > 15 * 60 * 1000) {
        const flagged = await db.update(workflowGenerations).set({
          state: "failed", errorMessage: "生成開始の結果を確認できませんでした。プロバイダ側で受理された可能性があるため、照合が必要です。",
          config: { ...cfg, needsReconciliation: true }, updatedAt: new Date(),
        }).where(and(eq(workflowGenerations.id, wg.id), isNull(workflowGenerations.providerTaskId), eq(workflowGenerations.state, "generating"))).returning({ id: workflowGenerations.id });
        if (flagged.length) {
          await db.insert(creditLedger).values({
            userId: wg.userId, projectId: wg.projectId, amount: 0, kind: "generation_reconciliation_pending", creditBucket: "pack",
            reservationKey: reservationKey ? reservationKey + ":recon" : null,
            description: JSON.stringify({ generationId: wg.id, reason: "provider task acceptance unknown (chat image)" }),
            idempotencyKey: "wf-recon:" + wg.id,
          }).onConflictDoNothing().catch(() => {});
          console.error("CHAT IMAGE START UNRECONCILED - manual usage reconciliation needed; no automatic resend", { generationId: wg.id });
        }
      }
      continue;
    }
    const now = Date.now();
    const claimed = await db.update(workflowGenerations).set({ config: sql`coalesce(${workflowGenerations.config}, '{}'::jsonb) || ${JSON.stringify({ pollClaimAt: now })}::jsonb` })
      .where(and(eq(workflowGenerations.id, wg.id), eq(workflowGenerations.state, "generating"),
        sql`((${workflowGenerations.config}->>'pollClaimAt') is null or (${workflowGenerations.config}->>'pollClaimAt')::bigint < ${now - 60000})`))
      .returning({ id: workflowGenerations.id }).catch(() => []);
    if (!claimed.length) continue;
    try {
      const data = await kieTaskInfo(wg.providerTaskId);
      const state = String(data.state ?? "").toLowerCase();
      const usageKnown = data.creditsConsumed !== undefined && data.creditsConsumed !== null && data.creditsConsumed !== "" && Number.isFinite(Number(data.creditsConsumed));
      const taskCredits = usageKnown ? Number(data.creditsConsumed) : 0;
      const safeResult = { state: data.state, creditsConsumed: data.creditsConsumed ?? null, failMsg: data.failMsg ?? null, hasResult: !!data.resultJson };
      if ((state === "fail" || state === "success") && !usageKnown) {
        // Provider finished but did not report usage: never treat as 0. Keep the pending marker, flag for reconciliation, still deliver output below.
        await db.insert(creditLedger).values({
          userId: wg.userId, projectId: wg.projectId, amount: 0, kind: "generation_reconciliation_pending", creditBucket: "pack",
          reservationKey: reservationKey ? reservationKey + ":recon" : null,
          description: JSON.stringify({ generationId: wg.id, reason: "provider reported no creditsConsumed (chat image)", state }),
          idempotencyKey: "wf-recon-usage:" + wg.id,
        }).onConflictDoNothing().catch(() => {});
        console.error("CHAT IMAGE USAGE MISSING - manual usage reconciliation needed", { generationId: wg.id, state });
        cfg.usageUnknown = true;
      }
      if (state === "fail") {
        if (usageKnown) await settleTask(wg, reservationKey, taskCredits, `失敗した画像生成の実費（Kie ${taskCredits.toFixed(2)} credits）`);
        if (usageKnown) await closePending(reservationKey);
        await db.update(workflowGenerations).set({ state: "failed", errorMessage: String(data.failMsg ?? "generation failed").slice(0, 500), config: { ...cfg, kieResult: safeResult }, updatedAt: new Date() }).where(eq(workflowGenerations.id, wg.id));
        continue;
      }
      if (state !== "success") {
        const reported = Number(data.progress);
        if (Number.isFinite(reported)) {
          const progress = Math.max(Number(wg.progress ?? 0), Math.min(99, Math.max(0, Math.round(reported))));
          if (progress !== Number(wg.progress ?? 0)) await db.update(workflowGenerations).set({ progress, updatedAt: new Date() }).where(eq(workflowGenerations.id, wg.id));
        }
        continue;
      }
      if (usageKnown) {
        await settleTask(wg, reservationKey, taskCredits, `画像生成の実費精算（Kie ${taskCredits.toFixed(2)} credits）`);
        await closePending(reservationKey);
      }
      const url = kieOutputUrl(data);
      if (!url) throw new Error("Kieの生成結果URLがありません");
      let fileId = wg.outputAssetId as string | null;
      if (!fileId) {
        const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
        if (!response.ok) throw new Error(`生成画像の取得に失敗しました (${response.status})`);
        const bytes = Buffer.from(await response.arrayBuffer());
        const contentType = (response.headers.get("content-type") ?? "image/png").split(";")[0];
        const ext = contentType.includes("jpeg") ? "jpg" : contentType.includes("webp") ? "webp" : "png";
        const key = `chat/${wg.projectId}/generated-${wg.id}.${ext}`;
        const [existing] = await db.select().from(chatFiles).where(eq(chatFiles.storagePath, key));
        if (existing) fileId = existing.id;
        else {
          await st.s3.send(new PutObjectCommand({ Bucket: st.bucket, Key: key, Body: bytes, ContentType: contentType }));
          const signed = await getSignedUrl(st.s3, new GetObjectCommand({ Bucket: st.bucket, Key: key }), { expiresIn: 60 * 60 * 24 * 7 });
          const [f] = await db.insert(chatFiles).values({ projectId: wg.projectId, storagePath: key, url: signed, filename: `generated-${randomUUID().slice(0, 8)}.${ext}`, mimeType: contentType, byteSize: bytes.length }).returning();
          fileId = f.id;
        }
        await db.update(workflowGenerations).set({ outputAssetId: fileId, updatedAt: new Date() }).where(eq(workflowGenerations.id, wg.id));
      }
      await db.update(workflowGenerations).set({ state: "complete", progress: 100, outputAssetId: fileId, providerCostUsd: String(taskCredits * Number(process.env.KIE_CREDIT_USD ?? 0.005)), config: { ...cfg, kieResult: safeResult }, updatedAt: new Date() }).where(eq(workflowGenerations.id, wg.id));
    } catch (e) { console.error("chat image processing failed (will retry)", wg.id, e); }
    finally { await db.update(workflowGenerations).set({ config: sql`coalesce(${workflowGenerations.config}, '{}'::jsonb) - 'pollClaimAt'` }).where(eq(workflowGenerations.id, wg.id)).catch(() => {}); }
  }
}

// Retry settlements whose amount is known; alert (never drop) unknown ones.
export async function sweepImageSettlements() {
  let markers: any[] = [];
  try { markers = await db.select().from(creditLedger).where(eq(creditLedger.kind, "generation_settlement_pending")); }
  catch (e) { console.warn("settlement sweep failed", e); return; }
  for (const m of markers) {
    if (!String(m.idempotencyKey).startsWith("wf-settle-pending:chatimg:")) continue;
    let pending: any = null;
    try { pending = JSON.parse(String(m.description ?? "{}")); } catch {}
    const chargeAmount = Number(pending?.chargeAmount);
    const chargeKey = String(pending?.chargeKey ?? "");
    if (Number.isFinite(chargeAmount) && chargeAmount > 0 && chargeKey) {
      try {
        await settleReservedCredits({ userId: m.userId, projectId: m.projectId, reservationKey: chargeKey, chargeAmount, kind: "generation_settlement", description: String(pending.description ?? "画像生成の実費精算"), idempotencyKey: "wf-settle:" + chargeKey });
        await db.delete(creditLedger).where(eq(creditLedger.id, m.id)).catch(() => {});
      } catch (e) { console.error("CHAT IMAGE SETTLE RETRY FAILED", { chargeKey, err: String(e) }); }
    }
  }
}

// Permanent asset deletion outbox. The chat_files tombstone commits first;
// the object delete is attempted here (immediately after the request, then
// every poller cycle) until it succeeds, and only then is the row removed.
// S3/R2 DeleteObject is idempotent, so retries and double-processing are safe.
// Returns true only when every selected row's object is confirmed deleted.
export async function processPendingFileDeletions(targetId?: string): Promise<boolean> {
  const st = storage();
  if (!st) return false;
  let rows: any[] = [];
  try {
    rows = targetId
      ? await db.select().from(pendingFileDeletions).where(eq(pendingFileDeletions.id, targetId)).limit(1)
      : await db.select().from(pendingFileDeletions).orderBy(asc(pendingFileDeletions.createdAt)).limit(10);
  } catch (e) { console.warn("pending file deletion read failed", e); return false; }
  let allGone = rows.length > 0;
  for (const row of rows) {
    try {
      await st.s3.send(new DeleteObjectCommand({ Bucket: st.bucket, Key: row.storagePath }));
      // Object is gone: now drop the file row and the outbox entry atomically.
      // If this fails, the outbox row SURVIVES and the next cycle retries, so
      // the cleanup duty is never lost (S3 delete is idempotent).
      await db.transaction(async (tx) => {
        await tx.delete(chatFiles).where(eq(chatFiles.id, row.fileId));
        await tx.delete(pendingFileDeletions).where(eq(pendingFileDeletions.id, row.id));
      });
    } catch (e: any) {
      allGone = false;
      // Durable failure record: attempts/last_error stay queryable via the
      // DEV chat debug endpoint; retry continues every poller cycle.
      console.error("FILE DELETION RETRY PENDING - object still stored", { fileId: row.fileId, storagePath: row.storagePath, err: String(e?.message ?? e) });
      await db.update(pendingFileDeletions).set({ attempts: row.attempts + 1, lastError: String(e?.message ?? e).slice(0, 500), updatedAt: new Date() }).where(eq(pendingFileDeletions.id, row.id)).catch(() => {});
    }
  }
  return allGone;
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startImagePoller() {
  if (timer) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await pollImageGenerations(); await sweepImageSettlements(); await processPendingFileDeletions(); } finally { running = false; }
  }, 5000);
}

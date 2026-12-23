// Shared annotation save - the SAME logic both interfaces call. Body MOVED
// verbatim from the CURRENT regular annotation-routes.ts (1558 tree, POST
// /api/studio/workflows/:id/nodes/:nodeId/annotations). Multipart parsing
// stays in the adapters: the shared function receives the file descriptor
// (mimetype + fields) and a readBytes() thunk. billing -> deps.billing.
// annotateLimit moves here (one instance shared by both interfaces).
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../../db/node-studio-schema.js";
import { loadWorkflow, requireNotSuspended, type SessionUser } from "../access.js";
import { nodeConfigSnapshot, nodeSemanticHash } from "../graph.js";
import { withStorageQuota } from "../execution.js";
import { inspectMediaBytes } from "../media-metadata.js";
import { publicCapabilityAsset } from "../capability-asset-view.js";
import { deleteObject, putBytes, signedGetUrl } from "../storage.js";
import { StudioError, type StudioGraph } from "../types.js";
import { annotationAcquisition } from "../asset-provenance.js";
import type { StudioAppDeps } from "./deps.js";
import { requireAppSubscription } from "../subscription-access.js";
import { rateLimiter } from "./workflows.js";

const annotateLimit = rateLimiter(30, 60 * 1000); // 30 saves/min/user

const ANN_MAX_BYTES = 30_000_000; // same as the image upload ceiling
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LOOSE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// POST /api/studio/workflows/:id/nodes/:nodeId/annotations
type Q = { select: Function };

const unexpired = () => or(isNull(studioAssets.expiresAt), gt(studioAssets.expiresAt, new Date()));

export async function saveAnnotation(
  user: SessionUser,
  deps: StudioAppDeps,
  id: string,
  nodeId: string,
  file: { mimetype?: unknown; fields?: unknown } | null,
  readBytes: () => Promise<Buffer>,
) {
  await requireAppSubscription(deps.billing, user.id);

  await requireNotSuspended(user.id);
  if (process.env.STUDIO_UPLOADS_ENABLED !== "1")
    throw new StudioError(503, "uploads_disabled", "アップロード機能は現在準備中です。");
  if (!annotateLimit(user.id))
    throw new StudioError(429, "rate_limited", "保存が多すぎます。しばらく待ってからお試しください。");
  const workflow = await loadWorkflow(id);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  // Owner only, matching PUT /workflows: an admin acting here would write
  // rows owned by the admin into the owner's workflow.
  if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
  const graph = workflow.graph as StudioGraph;
  const node = (graph.nodes ?? []).find((n) => n.id === nodeId);
  if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
  const isUploadNode = node.data.kind === "upload";

  if (!file) throw new StudioError(400, "invalid_request", "ファイルが必要です。");
  const field = (name: string) => String((file.fields as any)?.[name]?.value ?? "");
  const sourceAssetId = field("sourceAssetId");
  if (!LOOSE_UUID_RE.test(sourceAssetId)) throw new StudioError(400, "bad_reference", "参照アセットIDが不正です。");
  const expectedRunId = field("expectedRunId");
  const saveToken = field("saveToken").slice(0, 100) || randomUUID();
  const [source] = await db.select().from(studioAssets).where(eq(studioAssets.id, sourceAssetId)).limit(1);
  if (!source || source.kind !== "image") throw new StudioError(400, "bad_reference", "参照アセットが不正です。");
  if (source.stale) throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  if (source.expiresAt && source.expiresAt.getTime() <= Date.now())
    throw new StudioError(400, "source_expired", "元の画像は期限切れです。最新の生成結果から注釈してください。");
  if (!isUploadNode && !source.runId) throw new StudioError(400, "bad_reference", "参照アセットが不正です。");

  const declaredMime = String(file.mimetype ?? "").split(";")[0];
  if (declaredMime !== "image/png") throw new StudioError(400, "unsupported_type", "PNG形式のみ保存できます。");
  const bytes = await readBytes();
  if (!bytes.length) throw new StudioError(400, "invalid_request", "空のファイルは保存できません。");
  if (bytes.length > ANN_MAX_BYTES)
    throw new StudioError(400, "file_too_large", "ファイルサイズが上限を超えています（画像30MB）。");
  if (!PNG_MAGIC.every((b, i) => bytes[i] === b))
    throw new StudioError(400, "unsupported_type", "ファイル内容が宣言された形式と一致しません。");
  // probe_busy fails fast before any probe starts (media-metadata.ts: the
  // admission check precedes activeProbes++ and the 150s timer), so only
  // that reason is retried - "rejected" and slow-outage reasons are not.
  // A 200 still requires the committed write below.
  let mediaMetadata = await inspectMediaBytes(bytes, "image", deps.mediaProbe);
  for (
    let attempt = 0;
    mediaMetadata.status === "unavailable" && mediaMetadata.reason === "probe_busy" && attempt < 2;
    attempt++
  ) {
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    mediaMetadata = await inspectMediaBytes(bytes, "image", deps.mediaProbe);
  }

  if (mediaMetadata.status !== "verified")
    throw new StudioError(
      mediaMetadata.status === "rejected" ? 400 : 503,
      mediaMetadata.status === "rejected" ? "media_probe_rejected" : "media_probe_unavailable",
      "メディアの検証を完了できませんでした。",
    );
  const sha = mediaMetadata.sha256;

  // Fast idempotent replay BEFORE storage/quota: an at-limit retry of a
  // committed save returns the recorded version without a quota check.
  const uploadReplay = async (q: Q) =>
    (
      await (q.select() as any)
        .from(studioAssets)
        .where(
          and(
            eq(studioAssets.userId, user.id),
            eq(studioAssets.copiedFromAssetId, source.id),
            eq(studioAssets.uploadedViaWorkflowId, workflow.id),
            eq(studioAssets.contentSha256, sha),
            unexpired(),
          ),
        )
        .limit(1)
    )[0] as typeof studioAssets.$inferSelect | undefined;
  const generatedReplay = async (q: Q) => {
    const [r] = (await (q.select() as any)
      .from(studioNodeRuns)
      .where(
        and(
          eq(studioNodeRuns.workflowId, workflow.id),
          eq(studioNodeRuns.nodeId, node.id),
          eq(studioNodeRuns.userId, user.id),
          eq(studioNodeRuns.idempotencyKey, saveToken),
          eq(studioNodeRuns.status, "succeeded"),
        ),
      )
      .limit(1)) as (typeof studioNodeRuns.$inferSelect)[];
    if (!r) return null;
    const [a] = await (q.select() as any).from(studioAssets).where(eq(studioAssets.runId, r.id)).limit(1);
    if (!a) return null;
    if (a.contentSha256 && a.contentSha256 !== sha)
      throw new StudioError(
        409,
        "save_conflict",
        "この保存は別の内容で記録されています。ダイアログを開き直してやり直してください。",
      );
    return { runRow: r, assetRow: a as typeof studioAssets.$inferSelect };
  };
  let replay: { runRow: typeof studioNodeRuns.$inferSelect | null; assetRow: typeof studioAssets.$inferSelect } | null =
    null;
  if (isUploadNode) {
    const a = await uploadReplay(db);
    if (a) replay = { runRow: null, assetRow: a };
  } else {
    replay = await generatedReplay(db);
  }

  const assetId = randomUUID();
  // Generated-node assets use the run-scoped key so the same-origin media
  // proxy access rule (view+run capability on the workflow) covers them;
  // upload-node assets use the upload key namespace like any direct upload.
  const runId = isUploadNode ? null : randomUUID();
  const objectKey = isUploadNode
    ? `studio-uploads/${user.id}/${assetId}.png`
    : `studio/${workflow.id}/${runId}/${assetId}.png`;
  const now = new Date();
  const fileName = `${String(source.fileName ?? "image")
    .replace(/\.[^.]+$/, "")
    .slice(0, 180)}-annotated.png`;
  let objectWritten = false;
  let created: {
    runRow: typeof studioNodeRuns.$inferSelect | null;
    assetRow: typeof studioAssets.$inferSelect;
    dedupe?: boolean;
  };
  if (replay) {
    created = { runRow: replay.runRow, assetRow: replay.assetRow, dedupe: true };
  } else {
    await putBytes(objectKey, bytes, "image/png");
    objectWritten = true;
    try {
      created = await withStorageQuota(deps.billing, user.id, bytes.length, async (tx) => {
        // Lock the workflow row, then re-read the persisted graph. Replay is
        // rechecked under the lock BEFORE the currency fence: a retry after
        // a newer generation committed returns its own version, never 409.
        const [wfRow] = await tx
          .select({ graph: studioWorkflows.graph })
          .from(studioWorkflows)
          .where(eq(studioWorkflows.id, workflow.id))
          .for("update")
          .limit(1);
        const liveNode = ((wfRow?.graph as StudioGraph | undefined)?.nodes ?? []).find((n) => n.id === node.id);
        if (!liveNode) throw new StudioError(404, "not_found", "ノードが見つかりません。");
        if (isUploadNode) {
          const dup = await uploadReplay(tx);
          if (dup) return { runRow: null, assetRow: dup, dedupe: true };
        } else {
          const dup = await generatedReplay(tx);
          if (dup) return { runRow: dup.runRow, assetRow: dup.assetRow, dedupe: true };
        }

        const changed = () =>
          new StudioError(409, "reference_changed", "画像が更新されました。最新の状態を読み込み直してください。");
        if (isUploadNode) {
          if (liveNode.data.assetId !== sourceAssetId) throw changed();
          if (source.userId !== user.id) throw new StudioError(403, "forbidden", "このアセットは注釈できません。");
        } else {
          const [srcRun] = await tx
            .select({ id: studioNodeRuns.id })
            .from(studioNodeRuns)
            .where(
              and(
                eq(studioNodeRuns.id, source.runId!),
                eq(studioNodeRuns.workflowId, workflow.id),
                eq(studioNodeRuns.nodeId, node.id),
                eq(studioNodeRuns.status, "succeeded"),
              ),
            )
            .limit(1);
          if (!srcRun)
            throw new StudioError(400, "bad_reference", "参照アセットがこのノードの生成結果ではありません。");
          const selRaw = (liveNode.data as { selectedRunId?: unknown } | undefined)?.selectedRunId;
          const pin = typeof selRaw === "string" && selRaw ? selRaw : null;
          let currentId = pin;
          if (!currentId) {
            const [latest] = await tx
              .select({ id: studioNodeRuns.id })
              .from(studioNodeRuns)
              .where(
                and(
                  eq(studioNodeRuns.workflowId, workflow.id),
                  eq(studioNodeRuns.nodeId, node.id),
                  eq(studioNodeRuns.status, "succeeded"),
                ),
              )
              .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id))
              .limit(1);
            currentId = latest?.id ?? null;
          }

          if (!currentId || currentId !== srcRun.id || currentId !== expectedRunId) throw changed();
          // IMG multi-output: a pinned single-asset pick narrows the fence
          // to that displayed asset.
          const selAsset = (liveNode.data as { selectedAssetId?: unknown } | undefined)?.selectedAssetId;
          if (typeof selAsset === "string" && selAsset && selAsset !== sourceAssetId) throw changed();
        }

        let runRow: typeof studioNodeRuns.$inferSelect | null = null;
        if (!isUploadNode) {
          const [insertedRun] = await tx
            .insert(studioNodeRuns)
            .values({
              id: runId,
              workflowId: workflow.id,
              nodeId: node.id,
              userId: user.id,
              nodeType: node.data.kind,
              modelId: "local/annotation",
              quoteId: null,
              ticketId: null,
              status: "succeeded",
              billingStatus: "none",
              creditsCharged: 0,
              usagePending: false,
              inputHash: null,
              nodeSigHash: nodeSemanticHash(wfRow?.graph as StudioGraph, liveNode),
              requestSnapshot: { annotatedFromAssetId: source.id },
              configSnapshot: nodeConfigSnapshot(liveNode),
              idempotencyKey: saveToken,
            })
            .returning();
          runRow = insertedRun;
        }

        const [assetRow] = await tx
          .insert(studioAssets)
          .values({
            id: assetId,
            workflowId: isUploadNode ? null : workflow.id,
            runId: runRow?.id ?? null,
            userId: user.id,
            kind: "image",
            source: "upload",
            uploadedViaWorkflowId: workflow.id,
            ...annotationAcquisition(source.id, now),
            mediaMetadata,
            contentSha256: sha,
            objectKey,
            fileName,
            contentType: "image/png",
            sizeBytes: bytes.length,
            expiresAt: source.expiresAt,
          })
          .returning();
        return { runRow, assetRow };
      });
    } catch (e) {
      // Commit-ambiguity-safe rollback: delete the object only when the
      // asset row is confirmed ABSENT. A present row (committed despite the
      // error) or an unverifiable database keeps the object - an orphan
      // object reconciles later, a dangling row never self-heals.
      let rowPresent = true;
      try {
        const [r] = await db
          .select({ id: studioAssets.id })
          .from(studioAssets)
          .where(eq(studioAssets.id, assetId))
          .limit(1);
        rowPresent = !!r;
      } catch {
        rowPresent = true;
      }

      if (!rowPresent) await deleteObject(objectKey).catch(() => {});
      throw e;
    }
  }

  // A raced duplicate commit: the replay won, so the fresh object is the
  // orphan - delete exactly it, never the recorded asset.
  if (created.dedupe && objectWritten) await deleteObject(objectKey).catch(() => {});
  // Same-origin media-proxy URL: loads untainted for <img> and canvas under
  // the proxy's existing access rule, regardless of the storage driver.
  const proxyUrl = `/api/studio/media/${created.assetRow.objectKey}`;
  const assetDto = {
    id: created.assetRow.id,
    name: created.assetRow.fileName,
    mimeType: "image/png",
    sizeBytes: created.assetRow.sizeBytes,
    capabilityAsset: publicCapabilityAsset(created.assetRow),
    url: proxyUrl,
    mediaUrl: proxyUrl,
    expiresAt: created.assetRow.expiresAt?.toISOString() ?? null,
  };
  const runDto = created.runRow
    ? {
        id: created.runRow.id,
        workflowId: workflow.id,
        nodeId: node.id,
        nodeType: node.data.kind,
        status: "succeeded" as const,
        stale: false,
        output: {
          assets: [
            {
              id: created.assetRow.id,
              kind: "image",
              name: created.assetRow.fileName,
              mimeType: "image/png",
              sizeBytes: created.assetRow.sizeBytes,
              capabilityAsset: publicCapabilityAsset(created.assetRow),
              stale: false,
              url: proxyUrl,
              mediaUrl: proxyUrl,
              downloadUrl: await signedGetUrl(
                created.assetRow.objectKey,
                3600,
                `asset-${created.assetRow.id.slice(0, 8)}.png`,
              ),
              expiresAt: assetDto.expiresAt,
            },
          ],
        },
        createdAt: created.runRow.createdAt.toISOString(),
        modelId: "local/annotation",
        usagePending: false,
        billingStatus: "none" as const,
        storageBlocked: false,
        composePaused: false,
      }
    : undefined;
  return { asset: assetDto, ...(runDto ? { run: runDto } : {}) };
}

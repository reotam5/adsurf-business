// ANN (ADS-91; user 2026-11-09): save a client-flattened annotated image as a
// new version of a node's media.
//
// Generated nodes: a succeeded run row (modelId "local/annotation") is created
// and the asset links to it, so the existing history strip, version numbering,
// restore-on-reload and downstream input binding all work through the current
// run contracts with no special cases. The original run/asset stay untouched.
//
// Upload nodes: binding is assetId-based (execution resolves the node assetId
// directly, never runs), so only the asset is created; the client switches the
// node's assetId to it and records the previous asset in the node's version
// list. The original upload asset row is retained.
//
// Provenance is honest: the flattened PNG arrives as user-authored content
// (source "upload", acquisitionKind "annotation") with copiedFromAssetId
// lineage to the annotated source asset. It is never labeled AI generation.
// Retention mirrors the source asset's expiry exactly.
//
// Publication fence: the save commits inside a workflow-row-locked transaction
// that re-reads the persisted graph and requires the annotated source to still
// be the node's currently displayed output (pin or latest succeeded run for
// generated nodes, assetId for uploads) and to match the client's
// expectedCurrent; a concurrent generation/pin/upload change fails with 409
// instead of silently versioning a stale source. Lock order matches the
// existing writers: withStorageQuota takes the per-user advisory lock first,
// then this transaction locks the workflow row.
//
// Idempotent retry: the client sends a per-editor saveToken. A committed save
// replays as the recorded version - checked WITHOUT storage/quota first (an
// at-limit retry must not fail on quota), and rechecked inside the lock BEFORE
// the currency fence (a retry after a newer generation committed must still
// return its own version, not 409). Same token + different bytes = 409, never
// a silent content swap; the client rotates the token on any edit after a
// failed save. A raced duplicate commit deletes the fresh object, never the
// recorded one.
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../db/node-studio-schema.js";
import { loadWorkflow, requireNotSuspended, requireUser } from "./access.js";
import { unimplementedBilling, type BillingService } from "./billing-service.js";
import { nodeConfigSnapshot, nodeSemanticHash } from "./graph.js";
import { withStorageQuota } from "./execution.js";
import { inspectMediaBytes, type ContainedMediaProbe } from "./media-metadata.js";
import { publicCapabilityAsset } from "./capability-asset-view.js";
import { deleteObject, putBytes, signedGetUrl } from "./storage.js";
import { StudioError, studioErrorBody, type StudioGraph } from "./types.js";
import { annotationAcquisition } from "./asset-provenance.js";

// Same window/shape as the upload limiter in routes.ts (kept local there).
function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length >= limit) {
      hits.set(key, list);
      return false;
    }

    list.push(now);
    hits.set(key, list);
    return true;
  };
}

const annotateLimit = rateLimiter(30, 60 * 1000); // 30 saves/min/user

const ANN_MAX_BYTES = 30_000_000; // same as the image upload ceiling
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LOOSE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Version lists persisted on upload nodes: bounded like the history strip.
export const ASSET_VERSIONS_MAX = 24;

type Q = { select: Function };

const unexpired = () => or(isNull(studioAssets.expiresAt), gt(studioAssets.expiresAt, new Date()));

/** Server-side validation for client-persisted assetVersionIds on graph save
 *  (runs in the PUT transaction). The current assetId must exist and be owned
 *  by the saver; every other entry must belong to the node's upload lineage.
 *  copiedFromAssetId is intentionally FK-less (schema comment), so a swept or
 *  deleted ancestor ENDS the walk instead of failing the save, and dangling or
 *  foreign entries are PRUNED from the persisted list rather than making the
 *  workflow unsaveable. A MISSING current asset (swept) drops the version list
 *  - pre-ANN PUT did not fail on it either; an UNOWNED current asset still
 *  rejects, matching the create/copy guards.
 *  Eligibility: the pin's ancestor chain (the original upload root and pinned
 *  ancestors of ANY acquisition kind - imported/pinned originals stay listed)
 *  plus submitted candidates that prove membership in THIS workflow's
 *  annotation lineage: owned by the saver, acquisitionKind "annotation",
 *  uploadedViaWorkflowId = this workflow (the annotation route stamps it on
 *  every annotation row, both paths, and keys replay dedupe on it; node
 *  clones drop assetVersionIds, so no supported flow carries a strip across
 *  workflows), and a bounded upward walk whose intermediate rows are all
 *  owned annotations, terminating on the pin chain. workflow_copy /
 *  saved_output / generation candidates and bridges are NOT admitted. No
 *  breadth descendant enumeration.
 *  Lookups: one batched query for all current assets, one batched query for
 *  all submitted candidates (lists are capped at 24 UUIDs by validateGraph),
 *  then bounded (<=24 deep) sequential walks sharing one memo of fetched
 *  ancestor rows across candidates and nodes. */
export async function validateAssetVersionIds(
  tx: any,
  userId: string,
  workflowId: string,
  nodes: StudioGraph["nodes"],
): Promise<void> {
  const bad = () => new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  const versioned = (nodes ?? []).filter((n) => {
    const d = n.data as { kind?: string; assetVersionIds?: unknown };
    return d?.kind === "upload" && Array.isArray(d.assetVersionIds) && d.assetVersionIds.length;
  });
  if (!versioned.length) return;
  const currentIds = [...new Set(versioned.map((n) => String((n.data as { assetId?: unknown }).assetId ?? "")))];
  if (currentIds.some((id) => !LOOSE_UUID_RE.test(id))) throw bad();
  type RowLite = { userId: string; copiedFromAssetId: string | null; acquisitionKind: string | null };
  // One memo of fetched asset rows shared by every walk below, so ancestors
  // repeated across candidates or nodes never cost a second query.
  const rowMemo = new Map<string, RowLite | null>();
  const loadRow = async (id: string): Promise<RowLite | null> => {
    if (rowMemo.has(id)) return rowMemo.get(id) ?? null;
    const [r] = await tx
      .select({
        userId: studioAssets.userId,
        copiedFromAssetId: studioAssets.copiedFromAssetId,
        acquisitionKind: studioAssets.acquisitionKind,
      })
      .from(studioAssets)
      .where(eq(studioAssets.id, id))
      .limit(1);
    const row = (r ?? null) as RowLite | null;
    rowMemo.set(id, row);
    return row;
  };
  const currentRows = await tx
    .select({
      id: studioAssets.id,
      userId: studioAssets.userId,
      copiedFromAssetId: studioAssets.copiedFromAssetId,
      acquisitionKind: studioAssets.acquisitionKind,
    })
    .from(studioAssets)
    .where(inArray(studioAssets.id, currentIds));
  const byId = new Map<string, RowLite>(currentRows.map((r: any) => [r.id as string, r as RowLite]));
  for (const r of currentRows as any[]) rowMemo.set(r.id as string, r as RowLite);
  // One batched query for every submitted candidate across all versioned nodes.
  const candIds = [
    ...new Set(
      versioned.flatMap((n) =>
        ((n.data as { assetVersionIds?: unknown }).assetVersionIds as unknown[]).filter(
          (x): x is string => typeof x === "string" && LOOSE_UUID_RE.test(x),
        ),
      ),
    ),
  ];
  type CandRow = RowLite & { uploadedViaWorkflowId: string | null };
  const candRows = candIds.length
    ? await tx
        .select({
          id: studioAssets.id,
          userId: studioAssets.userId,
          copiedFromAssetId: studioAssets.copiedFromAssetId,
          acquisitionKind: studioAssets.acquisitionKind,
          uploadedViaWorkflowId: studioAssets.uploadedViaWorkflowId,
        })
        .from(studioAssets)
        .where(inArray(studioAssets.id, candIds))
    : [];
  const candById = new Map<string, CandRow>(candRows.map((r: any) => [r.id as string, r as CandRow]));
  for (const r of candRows as any[]) rowMemo.set(r.id as string, r as CandRow);
  for (const n of versioned) {
    const d = n.data as { assetId?: unknown; assetVersionIds?: unknown };
    const assetId = String(d.assetId ?? "");
    const cur = byId.get(assetId);
    if (!cur) {
      delete (n.data as { assetVersionIds?: unknown }).assetVersionIds;
      continue;
    } // swept current: drop the list, keep pre-ANN saveability

    if (cur.userId !== userId) throw bad(); // unowned stays a hard reject (no foreign exposure)
    const ids = [
      ...new Set(
        (d.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string" && LOOSE_UUID_RE.test(x)),
      ),
    ];
    const chain = new Set<string>([assetId]);
    let next: string | null = cur.copiedFromAssetId;
    for (let depth = 0; next && depth < ASSET_VERSIONS_MAX; depth++) {
      if (chain.has(next) || !LOOSE_UUID_RE.test(next)) break;
      const r = await loadRow(next);
      if (!r || r.userId !== userId) break; // swept/deleted/foreign ancestor ends the chain
      chain.add(next);
      next = r.copiedFromAssetId;
    }

    const allowed = new Set<string>([...chain]);
    for (const id of ids) {
      if (allowed.has(id)) continue; // pin-chain member (original/pin), already admitted
      const row = candById.get(id);
      if (!row || row.userId !== userId) continue; // unknown/foreign pruned
      if (row.acquisitionKind !== "annotation") continue; // copies/saved_output/generations are not versions
      if (row.uploadedViaWorkflowId !== workflowId) continue; // another workflow's annotation history
      let ancestor = row.copiedFromAssetId;
      const seen = new Set<string>([id]);
      for (let depth = 0; ancestor && depth < ASSET_VERSIONS_MAX; depth++) {
        if (chain.has(ancestor)) {
          allowed.add(id);
          break;
        } // reaches the pin lineage

        if (seen.has(ancestor) || !LOOSE_UUID_RE.test(ancestor)) break;
        seen.add(ancestor);
        const a = await loadRow(ancestor);
        if (!a || a.userId !== userId || a.acquisitionKind !== "annotation") break; // swept/foreign/non-annotation bridge ends the walk
        ancestor = a.copiedFromAssetId;
      }
    }

    (d as { assetVersionIds?: string[] }).assetVersionIds = ids.filter((id) => allowed.has(id));
  }
}

/** Create/import path: version lists may only reference the creator's own
 *  assets (PUT is strictly validated instead). Foreign or unknown entries are
 *  pruned; an entirely foreign/empty list is dropped. */
export async function pruneForeignAssetVersionIds(tx: any, userId: string, nodes: StudioGraph["nodes"]): Promise<void> {
  const versioned = (nodes ?? []).filter((n) => {
    const d = n.data as { kind?: string; assetVersionIds?: unknown };
    return d?.kind === "upload" && Array.isArray(d.assetVersionIds) && (d.assetVersionIds as unknown[]).length;
  });
  if (!versioned.length) return;
  const ids = [
    ...new Set(
      versioned.flatMap((n) =>
        ((n.data as { assetVersionIds?: unknown }).assetVersionIds as unknown[]).filter(
          (x): x is string => typeof x === "string" && LOOSE_UUID_RE.test(x),
        ),
      ),
    ),
  ];
  const owned = ids.length
    ? new Set(
        (
          await tx
            .select({ id: studioAssets.id })
            .from(studioAssets)
            .where(and(eq(studioAssets.userId, userId), inArray(studioAssets.id, ids)))
        ).map((r: { id: string }) => r.id),
      )
    : new Set<string>();
  for (const n of versioned) {
    const d = n.data as { assetId?: unknown; assetVersionIds?: unknown };
    const kept = (d.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string" && owned.has(x));
    if (kept.length && typeof d.assetId === "string" && owned.has(d.assetId))
      (d as { assetVersionIds?: string[] }).assetVersionIds = kept;
    else delete (d as { assetVersionIds?: string[] }).assetVersionIds;
  }
}

export function registerAnnotationRoutes(
  app: FastifyInstance,
  deps: { billing?: BillingService; mediaProbe?: ContainedMediaProbe } = {},
) {
  const billing = deps.billing ?? unimplementedBilling;
  app.post("/api/studio/workflows/:id/nodes/:nodeId/annotations", async (req: any, reply: FastifyReply) => {
    try {
      const user = await requireUser(req);
      await requireNotSuspended(user.id);
      if (process.env.STUDIO_UPLOADS_ENABLED !== "1")
        throw new StudioError(503, "uploads_disabled", "アップロード機能は現在準備中です。");
      if (!annotateLimit(user.id))
        throw new StudioError(429, "rate_limited", "保存が多すぎます。しばらく待ってからお試しください。");
      const workflow = await loadWorkflow(req.params.id);
      if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      // Owner only, matching PUT /workflows: an admin acting here would write
      // rows owned by the admin into the owner's workflow.
      if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
      const graph = workflow.graph as StudioGraph;
      const node = (graph.nodes ?? []).find((n) => n.id === req.params.nodeId);
      if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
      const isUploadNode = node.data.kind === "upload";

      const file = await req.file();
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
      const bytes = await file.toBuffer();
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
      let replay: {
        runRow: typeof studioNodeRuns.$inferSelect | null;
        assetRow: typeof studioAssets.$inferSelect;
      } | null = null;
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
          created = await withStorageQuota(billing, user.id, bytes.length, async (tx) => {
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
    } catch (e) {
      if (e instanceof StudioError) return reply.code(e.statusCode).send(studioErrorBody(e));
      throw e;
    }
  });
}

// Shared asset/Files application functions - upload store, library list,
// references, download URL, delete, reuse, save-to-files. Bodies MOVED
// verbatim from the CURRENT regular sources (1558 tree): routes.ts
// (SHA ff106c4d, POST /api/studio/uploads), asset-library-routes.ts,
// asset-delete-routes.ts, asset-reuse-routes.ts. Transport concerns stay in
// the interface adapters: multipart parse (the adapter passes the file
// descriptor + a readBytes() thunk), Cache-Control/Vary headers, and the 302
// redirect (the shared function returns { url }; the HTTP adapter redirects).
// Mechanical substitutions only: requireUser drop, req.params.id->assetId,
// req.query->queryRaw, req.body->body param, billing->deps.billing. Rate
// limiter instances are preserved exactly as in regular (the library read
// limiter and the delete/download read limiter are SEPARATE instances there,
// and stay separate here).
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioAssets, studioNodeRuns, studioWorkflows } from "../../db/node-studio-schema.js";
import { requireNotSuspended, type SessionUser } from "../access.js";
import { filesGeneratedOnly, filesReuseEnabled } from "../files-gates.js";
import { libraryAcquisitionScope } from "../asset-provenance-query.js";
import {
  graphAssetIds,
  currentGeneratedReferences,
  lockGraphAssetReferences,
  vedOwnerAssetIdsByWorkflow,
} from "../graph-asset-references.js";
import { guardOwnedAssetReferences } from "../asset-reference-guard.js";
import { acquisitionEligibleForLibrary, savedOutputAcquisition, uploadAcquisition } from "../asset-provenance.js";
import { assetMediaMetadata, inspectMediaBytes, type MediaKind } from "../media-metadata.js";
import { currentLibraryGeneratedAssets } from "../asset-library-currency.js";
import { ASSET_LIBRARY_PAGE_SIZE, assetLibraryPage, parseAssetLibraryQuery } from "../asset-library.js";
import { convertMediaBytes } from "../media-convert.js";
import { publicCapabilityAsset } from "../capability-asset-view.js";
import { previewUrlFor } from "../media-admission.js";
import { NORMALIZATION_TARGETS } from "../media-normalization.js";
import { copyObject, deleteObject, putBytes, signedGetUrl } from "../storage.js";
import { withStorageQuota } from "../execution.js";
import { canReadKey } from "../asset-media-route.js";
import { StudioError, type StudioGraph } from "../types.js";
import type { StudioAppDeps } from "./deps.js";
import { requireAppSubscription } from "../subscription-access.js";
import { rateLimiter } from "./workflows.js";

const uploadLimit = rateLimiter(30, 60 * 1000); // 30 uploads/min/user

// ---- upload type/magic tables + verifier, MOVED verbatim from routes.ts ----
function matchesMagicBytes(bytes: Buffer, mimeType: string): boolean {
  const b = bytes;
  const has = (sig: number[], offset = 0) => sig.every((v, i) => b.length > offset + i && b[offset + i] === v);
  switch (mimeType) {
    case "image/png":
      return has([0x89, 0x50, 0x4e, 0x47]);
    case "image/jpeg":
      return has([0xff, 0xd8, 0xff]);
    case "image/webp":
      return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x45, 0x42, 0x50], 8);
    case "image/gif":
      return has([0x47, 0x49, 0x46, 0x38]);
    // ISO-BMFF family (mp4/m4a/mov share the ftyp box); the contained probe
    // re-validates the actual streams, so the brand is not pinned here.
    case "video/mp4":
    case "video/quicktime":
    case "audio/mp4":
    case "audio/x-m4a":
    case "audio/m4a":
      return has([0x66, 0x74, 0x79, 0x70], 4);
    // EBML header covers Matroska and WebM (WebM is an EBML subset).
    case "video/x-matroska":
    case "video/webm":
      return has([0x1a, 0x45, 0xdf, 0xa3]);
    case "audio/mpeg":
      return has([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "audio/wav":
    case "audio/x-wav":
    case "audio/wave":
      return has([0x52, 0x49, 0x46, 0x46]) && has([0x57, 0x41, 0x56, 0x45], 8);
    case "audio/ogg":
    case "audio/oga":
      return has([0x4f, 0x67, 0x67, 0x53]);
    case "audio/aac":
      return has([0x41, 0x44, 0x49, 0x46]) || (b[0] === 0xff && (b[1] & 0xf6) === 0xf0);
    // HEIF stills are ISO-BMFF too (ftyp); heic/heif/avif brands are separated
    // by the contained probe via libheif. FLAC has its own stream marker.
    case "image/heic":
    case "image/heif":
    case "image/avif":
      return has([0x66, 0x74, 0x79, 0x70], 4);
    case "audio/flac":
    case "audio/x-flac":
      return has([0x66, 0x4c, 0x61, 0x43]);
    case "application/pdf":
      return has([0x25, 0x50, 0x44, 0x46]); // %PDF
    default:
      return false;
  }
}

// Admitted upload types -> media kind. Only containers the contained probe
// (ffprobe worker) can actually parse are listed for image/video/audio; it
// re-verifies bytes. Documents (PDF) skip the contained probe entirely - an
// ffprobe pass is meaningless for them - and are admitted on the declared
// type plus the %PDF magic-bytes check, stored with a direct byte sha256
// (HIS boundary 2026-11-09: a document path must never masquerade as
// image/video/audio or ride the ffprobe pipeline).
const UPLOAD_TYPES: Record<string, string> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/webp": "image",
  "image/gif": "image",
  "video/mp4": "video",
  "video/quicktime": "video",
  "video/x-matroska": "video",
  "video/webm": "video",
  "audio/mpeg": "audio",
  "audio/wav": "audio",
  "audio/x-wav": "audio",
  "audio/wave": "audio",
  "audio/ogg": "audio",
  "audio/oga": "audio",
  "audio/aac": "audio",
  "audio/mp4": "audio",
  "audio/x-m4a": "audio",
  "audio/m4a": "audio",
  // Containers no model slot consumes directly: admitted, stored as-is and
  // transcoded behind the scenes (media-normalization.ts).
  "image/heic": "image",
  "image/heif": "image",
  "image/avif": "image",
  "audio/flac": "audio",
  "audio/x-flac": "audio",
  // Documents (PDF only): the documented document input type on the
  // gemini chat endpoints (docs.kie.ai/market/gemini/*, fetched 2026-11-09).
  "application/pdf": "document",
};

// m4a aliases share the mp4 container; wav/oga aliases share the canonical
// container types the provider input rules (execution.ts MEDIA_RULES) match.
const CANONICAL_UPLOAD_TYPE: Record<string, string> = {
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/oga": "audio/ogg",
  "audio/x-flac": "audio/flac",
};

// Per-kind upload caps mirror the largest provider input limits (MEDIA_RULES:
// seedance frames 30MB, reference audio 15MB, reference video 200MB).
// document: 32MiB is APP policy (matches the LLM image per-file app bound);
// the exact-endpoint docs state no document size limit, so no provider
// number is claimed here.
const UPLOAD_KIND_MAX_BYTES: Record<string, number> = {
  image: 30_000_000,
  audio: 15_000_000,
  video: 200_000_000,
  document: 33_554_432,
};

const UPLOAD_EXT: Record<string, string> = { "video/quicktime": "mov", "video/x-matroska": "mkv", "audio/mp4": "m4a" };

// ---- per-user rate limiters + asset row helpers, MOVED verbatim from asset-library-routes.ts / asset-delete-routes.ts ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Per-user read limiter for downloads, same shape as the library read limiter.
const readHits = new Map<string, number[]>();

function readAllowed(key: string): boolean {
  const now = Date.now();
  const hits = (readHits.get(key) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= 30) {
    readHits.set(key, hits);
    return false;
  }

  if (readHits.size > 10000) for (const [k, v] of readHits) if (!v.some((t) => now - t < 60000)) readHits.delete(k);
  readHits.set(key, [...hits, now]);
  return true;
}

// Per-user write limiter, same shape as the library read limiter.
const writeHits = new Map<string, number[]>();

function writeAllowed(key: string): boolean {
  const now = Date.now();
  const hits = (writeHits.get(key) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= 10) {
    writeHits.set(key, hits);
    return false;
  }

  if (writeHits.size > 10000) for (const [k, v] of writeHits) if (!v.some((t) => now - t < 60000)) writeHits.delete(k);
  writeHits.set(key, [...hits, now]);
  return true;
}

type AssetRow = typeof studioAssets.$inferSelect;

// The asset plus its internal upload-normalization derivatives (hidden from the
// library on their own; they share the original's upload context).
type Querier = { select: typeof db.select };

async function loadWithDerivatives(q: Querier, userId: string, assetId: string): Promise<AssetRow[]> {
  return q
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.userId, userId),
        or(eq(studioAssets.id, assetId), eq(studioAssets.normalizedFromAssetId, assetId)),
      ),
    );
}

// Owner-scoped, ACTIVE workflows whose saved graph references any of the ids.
// Actual references only; never used to claim an upload's origin.
async function referencingWorkflows(
  q: Querier,
  userId: string,
  assetIds: string[],
): Promise<{ workflowId: string; name: string }[]> {
  if (!assetIds.length) return [];
  const wanted = new Set(assetIds);
  const workflows = await q
    .select({ id: studioWorkflows.id, name: studioWorkflows.name, graph: studioWorkflows.graph })
    .from(studioWorkflows)
    .where(and(eq(studioWorkflows.ownerId, userId), eq(studioWorkflows.status, "active")));
  const vedRefs = await vedOwnerAssetIdsByWorkflow(q, userId);
  return workflows
    .filter(
      (w: { id: string; name: string; graph: unknown }) =>
        graphAssetIds(w.graph as StudioGraph).some((id) => wanted.has(id)) ||
        [...(vedRefs.get(w.id) ?? [])].some((id) => wanted.has(id)),
    )
    .map((w: { id: string; name: string }) => ({ workflowId: w.id, name: w.name }));
}

function loadOwned(rows: AssetRow[], assetId: string): AssetRow {
  const asset = rows.find((r) => r.id === assetId);
  if (
    !asset ||
    asset.normalizedFromAssetId ||
    !["image", "video", "audio", "document"].includes(asset.kind) ||
    !["upload", "generated"].includes(asset.source)
  )
    throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  return asset;
}

// POST /api/studio/uploads
export async function receiveUploadedAsset(
  user: SessionUser,
  deps: StudioAppDeps,
  file: { filename?: unknown; mimetype?: unknown; fields?: unknown } | null,
  readBytes: () => Promise<Buffer>,
) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  // Uploaded/copied media follow generated media retention (owner Nov 5):
  // free/credit-only 30 days, active subscription within its storage quota.
  if (process.env.STUDIO_UPLOADS_ENABLED !== "1")
    throw new StudioError(503, "uploads_disabled", "アップロード機能は現在準備中です。");
  if (!uploadLimit(user.id))
    throw new StudioError(429, "rate_limited", "アップロードが多すぎます。しばらく待ってからお試しください。");
  if (!file) throw new StudioError(400, "invalid_request", "ファイルが必要です。");

  // FIL (user 2026-11-08): explicit owning-workflow context for the Files
  // panel. Optional; validated against the caller's own ACTIVE workflows.
  const wfField = (file.fields as any)?.workflowId;
  const wfFieldValue = Array.isArray(wfField) ? wfField[0]?.value : wfField?.value;
  let uploadedViaWorkflowId: string | null = null;
  if (wfFieldValue !== undefined && wfFieldValue !== null && wfFieldValue !== "") {
    if (
      typeof wfFieldValue !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wfFieldValue)
    )
      throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
    const [wf] = await db
      .select({ id: studioWorkflows.id })
      .from(studioWorkflows)
      .where(
        and(
          eq(studioWorkflows.id, wfFieldValue),
          eq(studioWorkflows.ownerId, user.id),
          eq(studioWorkflows.status, "active"),
        ),
      )
      .limit(1);
    if (!wf) throw new StudioError(400, "invalid_request", "ワークフローが不正です。");
    uploadedViaWorkflowId = wf.id;
  }

  const declaredMime = String(file.mimetype ?? "").split(";")[0];
  const kind = UPLOAD_TYPES[declaredMime];
  if (!kind)
    throw new StudioError(
      400,
      "unsupported_type",
      "対応するファイル形式は画像（PNG/JPEG/WebP/GIF/HEIC/AVIF）・動画（MP4/MOV/MKV/WebM）・音声（MP3/WAV/M4A/AAC/OGG/FLAC）・ドキュメント（PDF）です。",
    );
  const bytes = await readBytes();
  if (!bytes.length) throw new StudioError(400, "invalid_request", "空のファイルはアップロードできません。");
  if (bytes.length > UPLOAD_KIND_MAX_BYTES[kind])
    throw new StudioError(
      400,
      "file_too_large",
      "ファイルサイズが上限を超えています（画像30MB・音声15MB・動画200MB・ドキュメント32MB）。",
    );
  if (!matchesMagicBytes(bytes, declaredMime))
    throw new StudioError(400, "unsupported_type", "ファイル内容が宣言された形式と一致しません。");
  const mimeType = CANONICAL_UPLOAD_TYPE[declaredMime] ?? declaredMime;
  const uploadPlan = await deps.billing.getPlanState(user.id);
  const uploadExpiresAt = uploadPlan?.planKey ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await withStorageQuota(deps.billing, user.id, bytes.length, async () => undefined);
  // Documents never enter the contained ffprobe pipeline: identity is the
  // direct sha256 of the admitted bytes (magic-checked above); media
  // metadata stays null and assetMediaMetadata honestly reports null.
  const mediaMetadata = kind === "document" ? null : await inspectMediaBytes(bytes, kind as MediaKind, deps.mediaProbe);
  if (mediaMetadata && mediaMetadata.status !== "verified")
    throw new StudioError(
      mediaMetadata.status === "rejected" ? 400 : 503,
      mediaMetadata.status === "rejected" ? "media_probe_rejected" : "media_probe_unavailable",
      "メディアの検証を完了できませんでした。",
    );
  const contentSha256 =
    mediaMetadata?.status === "verified" ? mediaMetadata.sha256 : createHash("sha256").update(bytes).digest("hex");
  const ext = UPLOAD_EXT[mimeType] ?? mimeType.split("/")[1].replace("jpeg", "jpg");
  const id = randomUUID();
  const objectKey = `studio-uploads/${user.id}/${id}.${ext}`;
  await putBytes(objectKey, bytes, mimeType);
  let row: typeof studioAssets.$inferSelect;
  try {
    row = await withStorageQuota(deps.billing, user.id, bytes.length, async (tx) => {
      const [inserted] = await tx
        .insert(studioAssets)
        .values({
          workflowId: null,
          runId: null,
          userId: user.id,
          kind,
          source: "upload",
          uploadedViaWorkflowId,
          ...uploadAcquisition(new Date()),
          mediaMetadata,
          contentSha256,
          objectKey,
          fileName: String(file.filename ?? `upload.${ext}`).slice(0, 200),
          contentType: mimeType,
          sizeBytes: bytes.length,
          expiresAt: uploadExpiresAt,
        })
        .returning();
      return inserted;
    });
  } catch (e) {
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
    else
      try {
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
              const dRow = await withStorageQuota(deps.billing, user.id, conv.bytes.length, async (tx) => {
                const [inserted] = await tx
                  .insert(studioAssets)
                  .values({
                    workflowId: null,
                    runId: null,
                    userId: user.id,
                    kind,
                    source: "upload",
                    uploadedViaWorkflowId,
                    ...uploadAcquisition(new Date()),
                    normalizedFromAssetId: row.id,
                    mediaMetadata: dMeta,
                    contentSha256: dMeta.sha256,
                    objectKey: dKey,
                    fileName:
                      String(file.filename ?? `upload.${normTarget.ext}`)
                        .replace(/\.[^.]+$/, "")
                        .slice(0, 190) +
                      "." +
                      normTarget.ext,
                    contentType: normTarget.contentType,
                    sizeBytes: conv.bytes.length,
                    expiresAt: uploadExpiresAt,
                  })
                  .returning();
                return inserted;
              });
              normalization = { status: "ready", assetId: dRow.id };
            } catch (e) {
              await deleteObject(dKey).catch(() => {});
              throw e;
            }
          }
        }
      } catch {
        normalization = normalization ?? { status: "failed" };
      }
  }

  return {
    asset: {
      capabilityAsset: publicCapabilityAsset(row),
      id: row.id,
      name: row.fileName,
      mimeType: row.contentType,
      sizeBytes: row.sizeBytes,
      kind: row.kind,
      url: previewUrlFor(row, await signedGetUrl(row.objectKey, 7 * 24 * 3600)),
      mediaUrl: `/api/studio/media/${row.objectKey}`,
      expiresAt: row.expiresAt?.toISOString() ?? null,
    },
    ...(normalization ? { normalization } : {}),
  };
}

// GET /api/studio/assets
export async function listAssets(user: SessionUser, deps: StudioAppDeps, queryRaw: unknown) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (process.env.STUDIO_FILES_LIBRARY_ENABLED !== "1")
    throw new StudioError(503, "files_library_disabled", "ファイル一覧は現在確認中です。");
  if (!readAllowed(user.id))
    throw new StudioError(429, "too_many_requests", "しばらく待ってからファイル一覧を更新してください。");
  const query = parseAssetLibraryQuery(queryRaw ?? {});
  const now = new Date();
  // UUID cursor resolves through the SAME owner + source + lifetime scope.
  // Compare DB timestamps directly: JS millisecond truncation must not skip
  // same-millisecond records whose DB creation times have microseconds.
  const scope = and(
    libraryAcquisitionScope(filesGeneratedOnly()),
    eq(studioAssets.userId, user.id),
    inArray(studioAssets.kind, ["image", "video", "audio", "document"]),
    inArray(studioAssets.source, ["upload", "generated"]),
    or(isNull(studioAssets.expiresAt), gt(studioAssets.expiresAt, now)),
    isNull(studioAssets.normalizedFromAssetId),
    query.source ? eq(studioAssets.source, query.source) : undefined,
  );
  if (query.cursor) {
    const [cursor] = await db
      .select({ id: studioAssets.id })
      .from(studioAssets)
      .where(and(scope, eq(studioAssets.id, query.cursor)))
      .limit(1);
    if (!cursor) throw new StudioError(400, "invalid_asset_query", "ファイル一覧を更新してください。");
  }

  const rows = await db
    .select({
      acquisitionKind: studioAssets.acquisitionKind,
      acquisitionRecordedAt: studioAssets.acquisitionRecordedAt,
      copiedFromAssetId: studioAssets.copiedFromAssetId,
      copiedViaWorkflowId: studioAssets.copiedViaWorkflowId,
      runId: studioAssets.runId,
      workflowId: studioAssets.workflowId,
      uploadedViaWorkflowId: studioAssets.uploadedViaWorkflowId,
      id: studioAssets.id,
      userId: studioAssets.userId,
      kind: studioAssets.kind,
      source: studioAssets.source,
      objectKey: studioAssets.objectKey,
      fileName: studioAssets.fileName,
      contentType: studioAssets.contentType,
      sizeBytes: studioAssets.sizeBytes,
      stale: studioAssets.stale,
      contentSha256: studioAssets.contentSha256,
      mediaMetadata: studioAssets.mediaMetadata,
      createdAt: studioAssets.createdAt,
      expiresAt: studioAssets.expiresAt,
    })
    .from(studioAssets)
    .where(
      and(
        scope,
        query.cursor
          ? sql`(${studioAssets.createdAt}, ${studioAssets.id}) < (select created_at, id from studio_assets where id = ${query.cursor}::uuid and user_id = ${user.id})`
          : undefined,
      ),
    )
    .orderBy(desc(studioAssets.createdAt), desc(studioAssets.id))
    .limit(ASSET_LIBRARY_PAGE_SIZE + 1);
  const current = await currentLibraryGeneratedAssets(
    user.id,
    rows
      .slice(0, ASSET_LIBRARY_PAGE_SIZE)
      .filter((r) => r.source === "generated")
      .map((r) => r.id),
  );
  // FIL: an upload row without an owning workflow id groups under a workflow
  // ONLY when exactly one active owner workflow actually references it. Zero or
  // multiple references stay unfiled - a shared file's origin is never guessed.
  const unfiledUploads = new Set(
    rows
      .slice(0, ASSET_LIBRARY_PAGE_SIZE)
      .filter((r) => r.source === "upload" && !r.workflowId && !r.uploadedViaWorkflowId)
      .map((r) => r.id),
  );
  const referencedFolder = new Map<string, string>();
  if (unfiledUploads.size) {
    const referencing = new Map<string, string[]>();
    const workflows = await db
      .select({ id: studioWorkflows.id, graph: studioWorkflows.graph })
      .from(studioWorkflows)
      .where(and(eq(studioWorkflows.ownerId, user.id), eq(studioWorkflows.status, "active")));
    for (const w of workflows)
      for (const assetId of graphAssetIds(w.graph as StudioGraph)) {
        if (unfiledUploads.has(assetId)) referencing.set(assetId, [...(referencing.get(assetId) ?? []), w.id]);
      }
    for (const [assetId, workflowIds] of referencing)
      if (workflowIds.length === 1) referencedFolder.set(assetId, workflowIds[0]);
  }

  return await assetLibraryPage(
    rows,
    user.id,
    now,
    signedGetUrl,
    async (id) => current.has(id),
    undefined,
    (id) => referencedFolder.get(id) ?? null,
  );
}

// GET /api/studio/assets/:id/references
export async function getAssetReferences(user: SessionUser, deps: StudioAppDeps, assetId: string) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!UUID.test(assetId)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  const rows = await loadWithDerivatives(db, user.id, assetId);
  loadOwned(rows, assetId);
  return {
    references: await referencingWorkflows(
      db,
      user.id,
      rows.map((r) => r.id),
    ),
  };
}

// GET /api/studio/assets/:id/download
export async function getAssetDownloadUrl(
  user: SessionUser,
  deps: StudioAppDeps,
  assetId: string,
): Promise<{ url: string }> {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!UUID.test(assetId)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  if (!readAllowed(user.id)) throw new StudioError(429, "too_many_requests", "しばらく待ってからお試しください。");
  const rows = await loadWithDerivatives(db, user.id, assetId);
  const asset = loadOwned(rows, assetId);
  if (asset.expiresAt && asset.expiresAt.getTime() <= Date.now())
    throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  const url = await signedGetUrl(asset.objectKey, 300, asset.fileName);
  return { url }; // HTTP adapter answers reply.redirect(url, 302)
}

// DELETE /api/studio/assets/:id
export async function deleteAsset(user: SessionUser, deps: StudioAppDeps, assetId: string) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!UUID.test(assetId)) throw new StudioError(404, "not_found", "ファイルが見つかりません。");
  if (!writeAllowed(user.id)) throw new StudioError(429, "too_many_requests", "しばらく待ってからお試しください。");
  const rows = await loadWithDerivatives(db, user.id, assetId);
  loadOwned(rows, assetId);
  const ids = rows.map((r) => r.id);
  const keys = rows.map((r) => r.objectKey);
  await db.transaction(async (tx) => {
    // Same lock ordering as the graph-save path, then the reference scan is
    // re-checked under it so a concurrent save cannot slip a reference in.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
    const references = await referencingWorkflows(tx as unknown as Querier, user.id, ids);
    if (references.length)
      throw new StudioError(
        409,
        "asset_in_use",
        "このファイルはワークフローで使用されているため削除できません。先にワークフロー内のノードから削除してください。",
      );
    await tx.delete(studioAssets).where(inArray(studioAssets.id, ids));
  });
  const results = await Promise.allSettled(keys.map((k) => deleteObject(k)));
  const storageFailures = results.filter((r) => r.status === "rejected").length;
  return { ok: true, deleted: ids, ...(storageFailures ? { storageFailures } : {}) };
}

// POST /api/studio/assets/:id/reuse
export async function reuseAsset(user: SessionUser, deps: StudioAppDeps, assetId: string, body: unknown) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!filesReuseEnabled()) throw new StudioError(503, "files_reuse_disabled", "ファイルの再利用は現在確認中です。");
  const b: any = body;
  if (
    !UUID.test(assetId) ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof b.workflowId !== "string" ||
    !UUID.test(b.workflowId)
  )
    throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  const row = await db.transaction(async (tx) => {
    await lockGraphAssetReferences(tx, user.id, b.workflowId, [assetId]);
    const [target] = await tx
      .select()
      .from(studioWorkflows)
      .where(and(eq(studioWorkflows.id, b.workflowId), eq(studioWorkflows.ownerId, user.id)))
      .limit(1);
    if (!target || target.status !== "active")
      throw new StudioError(403, "forbidden", "このワークフローには追加できません。");
    const rows = await tx
      .select()
      .from(studioAssets)
      .where(and(eq(studioAssets.id, assetId), eq(studioAssets.userId, user.id)))
      .for("share");
    const asset = rows[0];
    if (
      !asset ||
      (filesGeneratedOnly() && asset.source !== "generated") ||
      !acquisitionEligibleForLibrary(asset) ||
      !["image", "video", "audio", "document"].includes(asset.kind)
    )
      throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
    await guardOwnedAssetReferences(user.id, [asset.id], {
      loadAssets: async () => rows,
      generatedCurrent: (assets) => currentGeneratedReferences(tx, user.id, assets),
    });
    return asset;
  });
  const now = Date.now();
  const ttl = Math.min(300, row.expiresAt ? Math.floor((row.expiresAt.getTime() - now) / 1000) : 300);
  if (ttl < 1) throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  const url = await signedGetUrl(row.objectKey, ttl);
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now())
    throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  return {
    asset: {
      id: row.id,
      name: row.fileName,
      kind: row.kind,
      mimeType: row.contentType,
      sizeBytes: row.sizeBytes,
      mediaMetadata: assetMediaMetadata(row),
      capabilityAsset: publicCapabilityAsset(row),
      url,
      mediaUrl: `/api/studio/media/${row.objectKey}?workflow=${b.workflowId}`,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      previewExpiresAt: new Date(Math.min(now + ttl * 1000, row.expiresAt?.getTime() ?? Infinity)).toISOString(),
    },
  };
}

// POST /api/studio/assets/:id/save-to-files
export async function saveAssetToFiles(user: SessionUser, deps: StudioAppDeps, assetId: string, body: unknown) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!filesReuseEnabled()) throw new StudioError(503, "files_reuse_disabled", "ファイルの再利用は現在確認中です。");
  if (
    !UUID.test(assetId) ||
    (body !== undefined &&
      (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 0))
  )
    throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  const load = async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
    const rows = await tx
      .select()
      .from(studioAssets)
      .where(and(eq(studioAssets.id, assetId), eq(studioAssets.userId, user.id)))
      .for("share");
    const asset = rows[0];
    if (
      !asset ||
      asset.source !== "generated" ||
      !acquisitionEligibleForLibrary(asset) ||
      !["image", "video", "audio", "document"].includes(asset.kind) ||
      (asset.expiresAt && asset.expiresAt.getTime() <= Date.now())
    )
      throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
    const runRows = asset.runId
      ? await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id, asset.runId)).limit(1)
      : [];
    const run = runRows[0];
    if (!run || run.userId !== user.id || run.status !== "succeeded")
      throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
    const dupes = await tx
      .select()
      .from(studioAssets)
      .where(
        and(
          eq(studioAssets.userId, user.id),
          eq(studioAssets.acquisitionKind, "saved_output"),
          eq(studioAssets.copiedFromAssetId, asset.id),
        ),
      )
      .limit(1);
    return { asset, existing: dupes[0] };
  };
  const first = await db.transaction(load);
  let row: typeof studioAssets.$inferSelect | undefined = first.existing;
  let deduplicated = !!first.existing;
  if (!row) {
    const source = first.asset;
    const ext = (source.contentType.split("/")[1] ?? "bin").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "bin";
    const objectKey = `studio-uploads/${user.id}/${randomUUID()}.${ext}`;
    await copyObject(source.objectKey, objectKey);
    let inserted;
    try {
      inserted = await withStorageQuota(deps.billing, user.id, source.sizeBytes, async (tx: any) => {
        const recheck = await load(tx);
        if (recheck.existing) return recheck.existing;
        const [created] = await tx
          .insert(studioAssets)
          .values({
            workflowId: null,
            runId: null,
            userId: user.id,
            kind: source.kind,
            source: "upload",
            ...savedOutputAcquisition(source.id, new Date()),
            objectKey,
            fileName: source.fileName,
            contentType: source.contentType,
            sizeBytes: source.sizeBytes,
            contentSha256: source.contentSha256,
            mediaMetadata: source.mediaMetadata,
            stale: false,
            expiresAt: source.expiresAt,
          })
          .returning();
        return created;
      });
    } catch (error) {
      await deleteObject(objectKey).catch(() => {});
      throw error;
    }

    if (inserted.objectKey !== objectKey) {
      await deleteObject(objectKey).catch(() => {});
      deduplicated = true;
    }

    row = inserted;
  }

  if (!row) throw new Error("save-to-files invariant: row unset after insert");
  const now = Date.now();
  const ttl = Math.min(300, row.expiresAt ? Math.floor((row.expiresAt.getTime() - now) / 1000) : 300);
  if (ttl < 1) throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  const url = await signedGetUrl(row.objectKey, ttl);
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now())
    throw new StudioError(400, "bad_reference", "参照アセットが利用できません。");
  return {
    asset: {
      id: row.id,
      name: row.fileName,
      kind: row.kind,
      mimeType: row.contentType,
      sizeBytes: row.sizeBytes,
      mediaMetadata: assetMediaMetadata(row),
      capabilityAsset: publicCapabilityAsset(row),
      url,
      mediaUrl: `/api/studio/media/${row.objectKey}`,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      previewExpiresAt: new Date(Math.min(now + ttl * 1000, row.expiresAt?.getTime() ?? Infinity)).toISOString(),
    },
    savedFromAssetId: assetId,
    deduplicated,
  };
}

// GET /api/studio/media/* (asset-media-route.ts) - NEW-CAPABILITY composition:
// the regular route streams bytes (HTTP-only); this tool returns the metadata
// DTO under the SAME ACL (canReadKey, imported - one implementation, no copy).
// No probe/format enhancement is claimed: mediaMetadata is the stored verified
// fact or null.
export async function getMediaInfo(user: SessionUser, deps: StudioAppDeps, key: string, viaWorkflowId?: string) {
  await requireAppSubscription(deps.billing, user.id);
  await requireNotSuspended(user.id);
  if (!(await canReadKey(user, deps.billing, key, viaWorkflowId)))
    throw new StudioError(404, "not_found", "メディアが見つかりません。");
  const [row] = await db.select().from(studioAssets).where(eq(studioAssets.objectKey, key)).limit(1);
  if (!row) throw new StudioError(404, "not_found", "メディアが見つかりません。");
  return { contentType: row.contentType, sizeBytes: row.sizeBytes, mediaMetadata: assetMediaMetadata(row) };
}

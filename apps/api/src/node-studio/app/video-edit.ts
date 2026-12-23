import { fenceVedAccountMutation } from "../ved-account-deletion-fence.js";
// app/video-edit.ts - video-edit node application functions (DSN spec v3 sec.7).
// v3 (2026-11-15 3:40): applies HIS's v2 source review.
//   1. Node kind is read from node.data.kind (the actual graph field), same
//      literal as the frontend VideoEditNodeDefinition ("video_edit").
//   2. Transaction-bound fencing: access gates run first; inside the
//      mutation tx the workflow row is locked via the house
//      lockWorkflowForOutput (SELECT ... FOR UPDATE, execution.ts) and node
//      kind/status are re-derived from the LOCKED graph - no global helper
//      calls standing in for transactional checks.
//   3. validateDocument is a real structural schema (ids, type enums, finite
//      non-negative timing, trim bounds, media reference resolution), not
//      just counts/depth. Op payloads are validated against the shared zod
//      schemas in opencut-core/platform/op-schemas.ts.
//   4. Explicit media model: document.mediaAssets maps fork media ids to
//      OWNED AdSurf asset UUIDs. Guards collect ids ONLY from that map;
//      element mediaIds must resolve through it.
//   5. Clone is fail-closed: any reference missing from the copy's id maps
//      aborts the copy transaction; only actually-copied nodes get cloned
//      project rows; copied graph references are rewritten.
//   6. render/frame queue server work: they use the WRITE gate (owner-only,
//      mirroring saveWorkflow), not view access.
// v2 review verified against: access.ts, app/workflows.ts (saveWorkflow lock
// order), execution.ts (lockWorkflowForOutput), asset-reference-guard.ts,
// subscription-access.ts, 3139 endpoint.ts. Not compiled/tested against the
// canonical tree; HIS integrates.
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  studioAssets,
  studioNodeRuns,
  studioVedHistoryHolds,
  studioVedHistoryStates,
  studioVedRenderJobs,
  studioVideoEditProjects,
  studioWorkflows,
  type StudioVideoEditProject,
  type StudioVedHistoryState,
} from "../../db/node-studio-schema.js";
import {
  accessError,
  accessFor,
  canRun,
  canView,
  isAdminUser,
  loadWorkflow,
  requireNotSuspended,
  type SessionUser,
  type WorkflowRow,
} from "../access.js";
import { parseNamedOutputHandle } from "../named-output.js";
import { normalizeVedSoundSources } from "./ved-sound-provenance.js";
import { assetMediaMetadata } from "../media-metadata.js";
import { previewUrlFor } from "../media-admission.js";
import { signedGetUrl } from "../storage.js";
import { lockWorkflowForOutput, bindableRunAsset, bindableNamedRunAsset } from "../execution.js";
import {
  bindCopiedVedFontRefs,
  normalizeCandidateFontNotices,
  pinVedFontsForRenderJob,
  syncSavedVedFontRefs,
  verifyOwnedFontPins,
} from "./ved-fonts.js";
import { guardOwnedAssetReferences } from "../asset-reference-guard.js"; // canonical module (3162)
import { currentGeneratedReferences, lockGraphAssetReferences } from "../graph-asset-references.js";
import { requireAppSubscription } from "../subscription-access.js";
import { StudioError, type StudioGraph } from "../types.js";
import type { StudioAppDeps } from "./deps.js";
// Shared op semantics + payload schemas (HIS-SEAM: integrated package path).
import { getVideoEditorCatalog } from "opencut-core/platform/editor-catalog";
import { applyVideoEditOps, DocumentOpError } from "opencut-core/platform/document-ops";
import { VIDEO_EDIT_OPS, validateOpPayload } from "opencut-core/platform/op-schemas";
import { buildEmptyVedDocument } from "opencut-core/platform/project-document";
import {
  fencedVedRenderAuthorization,
  vedRenderBoundViolation,
  vedEffectiveFpsOf,
  normalizeVedDocumentFps,
} from "../ved-render-authorization.js";
import {
  vedDocumentAssetIds as scanDocumentAssetIds,
  vedProjectKeyOf,
  type VedNodeDocument,
} from "../ved-document-refs.js";
// VED logical history (issue #5): settled-action admission, undo/redo steps,
// window reads. Lock order unchanged: user advisory -> workflow -> project
// row -> history state row, all inside the one save transaction.
import {
  HISTORY_OPS,
  MAX_HISTORY_ENVELOPE_BYTES,
  admitSettledAction,
  findRetainedActionByActionId,
  historyActionsSummary,
  historyConflict,
  historyHeadOf,
  historyWindowOf,
  loadCursorNeighborhood,
  lockHistoryState,
  parseExpectedHistoryHead,
  parseSuppliedAction,
  normalizeFormatVersion,
  readHistoryState,
  repairCurrentSceneId,
  requestDigest,
  selectHistoryStep,
  historyUnavailable,
  unknownDocumentRootKeys,
  type SuppliedAction,
} from "../ved-history.js";
import { publishedWorkflow } from "../marketplace-publications.js";

// The graph node kind literal; MUST equal the frontend VideoEditNodeDefinition
// kind (node-definition.ts). Kind lives in node.data.kind (StudioNodeData).
export const VIDEO_EDIT_NODE_KIND = "video_edit";

function bad(msg: string): never {
  throw new StudioError(400, "invalid_request", msg);
}

// ---------------------------------------------------------------------------
// Complete edit revision: sha256 over a stable canonical serialization of the
// WHOLE document - text, trims, volumes, transitions, filters, keyframes,
// timing, order, asset refs all contribute. Combined with the monotonic
// entity version, callers get (version, editRevision).
// ---------------------------------------------------------------------------
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) bad("数値が不正です。");
    if (typeof value === "string" && (value === "__proto__" || value === "constructor" || value === "prototype"))
      return JSON.stringify(value);
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([k]) => k !== "__proto__" && k !== "constructor" && k !== "prototype")
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function editRevisionOf(document: unknown): string {
  return createHash("sha256").update(stableStringify(document)).digest("hex").slice(0, 32);
}

// Base shape only: every reader/writer binds the entity's stable identity
// (vedProjectKeyOf) before use - a shared 'ved-empty' id breaks StorageService
// keying and clone identity (HIS v5 review point 1).
const EMPTY_DOCUMENT_BASE = buildEmptyVedDocument({ id: "ved-empty" });

function emptyDocumentFor(workflowId: string, nodeId: string): unknown {
  // Canonical server-only no-row seed. Shared/local project creation stays random.
  // JSON tuple avoids separator ambiguity; domains keep scene/track distinct.
  const entity = vedProjectKeyOf(workflowId, nodeId);
  const seed = (domain: string) =>
    createHash("sha256")
      .update(JSON.stringify(["ved-empty-v1", domain, workflowId, nodeId]))
      .digest("hex");
  const sceneId = `scene-${seed("scene")}`;
  const trackId = `track-${seed("main-track")}`;
  const doc = JSON.parse(JSON.stringify(EMPTY_DOCUMENT_BASE)) as any;
  doc.metadata = { ...(doc.metadata ?? {}), id: entity, name: "Untitled Project" };
  doc.scenes[0].id = sceneId;
  doc.scenes[0].name = "メインシーン";
  doc.scenes[0].tracks.main.id = trackId;
  doc.scenes[0].tracks.main.name = "Main Track";
  doc.currentSceneId = sceneId;
  return doc;
}

function bindDocumentIdentity(doc: unknown, workflowId: string, nodeId: string): unknown {
  const d = doc as { metadata?: Record<string, unknown> };
  if (d && typeof d === "object") d.metadata = { ...(d.metadata ?? {}), id: vedProjectKeyOf(workflowId, nodeId) };
  return doc;
}

// ---------------------------------------------------------------------------
// Explicit media model: fork elements reference media by their fork mediaId;
// the document's mediaAssets table maps each to an OWNED AdSurf asset UUID.
// Guards, clones and validation resolve ONLY through this map - a bare
// element mediaId is never assumed to be an AdSurf asset id.
// ---------------------------------------------------------------------------
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_ASSET_KINDS = new Set(["video", "image", "audio"]);

type MediaAssetRef = { id: string; assetId: string; kind?: string; name?: string };

// Strict: the mediaAssets list itself is validated (array of well-formed
// entries, UNIQUE fork id and UNIQUE asset binding) - malformed entries are
// rejected, never silently dropped (a dropped entry would orphan the
// element's media reference at render time).
function mediaAssetMapOf(doc: unknown): Map<string, string> {
  const list = (doc as { mediaAssets?: unknown })?.mediaAssets;
  const map = new Map<string, string>();
  if (list === undefined || list === null) return map;
  if (!Array.isArray(list)) bad("メディア参照が不正です。");
  const boundAssets = new Set<string>();
  for (const entry of list) {
    const e = entry as Partial<MediaAssetRef> | null;
    if (!e || typeof e !== "object") bad("メディア参照が不正です。");
    if (!isId(e.id) || map.has(e.id)) bad("メディア参照IDが不正です。");
    if (typeof e.assetId !== "string" || !UUID_RE.test(e.assetId) || boundAssets.has(e.assetId))
      bad("メディア参照のアセットが不正です。");
    if (e.kind !== undefined && (typeof e.kind !== "string" || !MEDIA_ASSET_KINDS.has(e.kind)))
      bad("メディア参照の種別が不正です。");
    map.set(e.id, e.assetId);
    boundAssets.add(e.assetId);
  }

  return map;
}

function collectDocumentAssetIds(doc: unknown): string[] {
  return [...new Set([...mediaAssetMapOf(doc).values()])];
}

// Host inventory seam (3153 source packet via main, 3:49): the durable VED
// reference model is the
// studio_video_edit_projects row set. This extractor is THE shared typed
// reader of a document's asset references - graph-asset-references.ts
// re-exports/uses it so delete/retention/copy/publication/media-ACL all see
// the same refs (no shadow collection). Lenient by design for SCANNERS: it
// reads the mediaAssets map without throwing (validated documents are
// well-formed; a malformed stored row contributes nothing rather than
// breaking the owner's whole inventory scan).
// Re-exported for host scanners (delete/retention/copy/publication/media-ACL
// all read through the NEUTRAL ved-document-refs module - same refs, no cycle).
export const vedDocumentAssetIds = scanDocumentAssetIds;

// ---------------------------------------------------------------------------
// Limits + structural schema validation of the resulting document.
// ---------------------------------------------------------------------------
const MAX_OPS = 200;
const MAX_OP_BYTES = 1_000_000;
const MAX_DOC_BYTES = 4_000_000;
const MAX_TRACKS = 64;
const MAX_ELEMENTS = 5_000;
const MAX_DEPTH = 24;
const MAX_MEDIA_ASSETS = 500;
const MAX_DECLARED_FONTS = 200;
const MAX_FONT_SUBSETS = 32;
// Declared font binaries are OWNED storage (HIS arch B): the asset URL is
// the server's own bytes route and the durable identity is contentId +
// server-computed sha256. Legacy gstatic pins (pre-arch-B documents) are
// still accepted by shape so old documents load, but the worker renders
// only owned contentIds. Neither shape can become a fetch-anything oracle:
// owned ids resolve server-side against studio_ved_font_contents, and the
// worker bridge serves bytes only for a verified owned row.
const FONT_ASSET_URL_ALLOWLIST = /^https:\/\/fonts\.gstatic\.com\//;
const OWNED_FONT_URL_RE = /^\/api\/studio\/ved-fonts\/([0-9a-fA-F-]{36})\/bytes$/;

// 409 with the CURRENT version attached: the endpoint serializer (HIS seam,
// 3139 idiom) must add error.currentVersion when this class surfaces - the
// persistence client reads it to reload exactly once, never blindly.
export class VedVersionConflictError extends StudioError {
  constructor(public readonly currentVersion: number) {
    super(409, "version_conflict", "他の変更と競合しました。最新の状態を取得してから再度お試しください。");
  }
}

function conflict(currentVersion: number): never {
  throw new VedVersionConflictError(currentVersion);
}

function depthOf(root: unknown): number {
  // Iterative, early-bounded: a large flat object must not hit the JS
  // argument-spread limit before the depth cap does.
  let max = 0;
  const stack: Array<[unknown, number]> = [[root, 0]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (d > max) max = d;
    if (max > MAX_DEPTH) return max;
    if (v === null || typeof v !== "object") continue;
    for (const val of Object.values(v)) stack.push([val, d + 1]);
  }

  return max;
}

function checkFinite(v: unknown): void {
  if (typeof v === "number" && !Number.isFinite(v)) bad("数値が不正です。");
  else if (Array.isArray(v)) v.forEach(checkFinite);
  else if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") bad("プロパティが不正です。");
      checkFinite(val);
    }
  }
}

const ELEMENT_TYPES = new Set(["video", "image", "text", "audio", "sticker", "graphic", "effect"]);
const TRACK_TYPES = new Set(["video", "text", "audio", "graphic", "effect"]);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;

function validateElement(el: unknown, mediaMap: Map<string, string>): void {
  if (!el || typeof el !== "object") bad("要素が不正です。");
  const e = el as Record<string, unknown>;
  if (!isId(e.id)) bad("要素IDが不正です。");
  if (typeof e.type !== "string" || !ELEMENT_TYPES.has(e.type)) bad("要素タイプが不正です。");
  // Timing is MediaTime: integer ticks, finite, non-negative. trimStart and
  // trimEnd are AMOUNTS trimmed off each end of the source (grounded in
  // timeline/update-pipeline.ts: visible span = sourceDuration - trimStart -
  // trimEnd) - they are NOT absolute endpoints and never compared to each
  // other; their SUM is bounded by sourceDuration when known.
  for (const k of ["startTime", "duration", "trimStart", "trimEnd"] as const) {
    if (!isNum(e[k]) || (e[k] as number) < 0 || !Number.isInteger(e[k])) bad(`要素の ${k} が不正です。`);
  }

  if (e.sourceDuration !== undefined) {
    if (!isNum(e.sourceDuration) || e.sourceDuration <= 0) bad("ソース長が不正です。");
    if ((e.trimStart as number) + (e.trimEnd as number) > e.sourceDuration) bad("トリム範囲が不正です。");
  }

  // Media-bearing elements REQUIRE a mediaId that resolves through the
  // explicit mediaAssets map - never treated as an AdSurf asset id directly.
  if (e.type === "video" || e.type === "image" || e.type === "audio") {
    if (typeof e.mediaId !== "string" || !mediaMap.has(e.mediaId)) bad("メディア参照を解決できません。");
  }

  if (e.transitionIn !== undefined && e.transitionIn !== null) {
    const t = e.transitionIn as Record<string, unknown>;
    if (
      !t ||
      typeof t !== "object" ||
      !isId(t.id) ||
      typeof t.type !== "string" ||
      !isNum(t.duration) ||
      (t.duration as number) <= 0 ||
      (t.duration as number) > (e.duration as number)
    ) {
      bad("トランジションが不正です。");
    }
  }

  if (e.filters !== undefined) {
    if (!Array.isArray(e.filters) || e.filters.length > 32) bad("フィルターが不正です。");
    for (const f of e.filters as unknown[]) {
      const fl = f as Record<string, unknown>;
      if (
        !fl ||
        typeof fl !== "object" ||
        !isId(fl.id) ||
        typeof fl.type !== "string" ||
        typeof fl.enabled !== "boolean"
      )
        bad("フィルターが不正です。");
    }
  }

  if (e.params !== undefined && (typeof e.params !== "object" || e.params === null || Array.isArray(e.params)))
    bad("パラメータが不正です。");
}

// Strict structural document schema (ids, enums, finite timing, trim bounds,
// media ref resolution). Publish runs this over every LOCKED VED row before
// snapshotting (HIS v9 host remainder) - an invalid document never enters an
// immutable publication.
export function validateDocument(doc: unknown): void {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) bad("プロジェクトが不正です。");
  const bytes = Buffer.byteLength(JSON.stringify(doc), "utf8");
  if (bytes > MAX_DOC_BYTES) bad("プロジェクトが大きすぎます。");
  if (depthOf(doc) > MAX_DEPTH) bad("プロジェクトが深すぎます。");
  checkFinite(doc);
  const history = (doc as { autoAppendedAssetIds?: unknown }).autoAppendedAssetIds;
  if (
    history !== undefined &&
    (!Array.isArray(history) ||
      history.length > 5000 ||
      history.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) ||
      new Set(history).size !== history.length)
  )
    bad("自動取り込み履歴が不正です。");
  const mediaMap = mediaAssetMapOf(doc);
  if (mediaMap.size > MAX_MEDIA_ASSETS) bad("メディア参照の上限を超えています。");
  // Declared font faces (HIS font parity + v13 area 1): durable identity
  // pinned by EXACT asset URL + sha256; every surface verifies the digest
  // before registering the face. Well-formed entries only; the URL
  // allowlist keeps the durable store from becoming a fetch-anything
  // oracle (the worker's font bridge only fetches these URLs).
  const fonts = (doc as { fonts?: unknown }).fonts;
  if (fonts !== undefined) {
    if (!Array.isArray(fonts) || fonts.length > MAX_DECLARED_FONTS) bad("フォント宣言が不正です。");
    for (const f of fonts as unknown[]) {
      const ff = f as { family?: unknown; weight?: unknown; style?: unknown; assets?: unknown };
      if (!ff || typeof ff !== "object" || typeof ff.family !== "string" || !ff.family || ff.family.length > 200)
        bad("フォント宣言が不正です。");
      if (typeof ff.weight !== "number" || !Number.isFinite(ff.weight) || ff.weight <= 0)
        bad("フォント宣言が不正です。");
      if (ff.style !== "normal" && ff.style !== "italic") bad("フォント宣言が不正です。");
      if (!Array.isArray(ff.assets) || ff.assets.length === 0 || ff.assets.length > MAX_FONT_SUBSETS)
        bad("フォント宣言が不正です。");
      for (const a of ff.assets as unknown[]) {
        const asset = a as {
          url?: unknown;
          sha256?: unknown;
          unicodeRange?: unknown;
          contentId?: unknown;
          subset?: unknown;
        };
        if (!asset || typeof asset !== "object") bad("フォント宣言が不正です。");
        if (typeof asset.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(asset.sha256)) bad("フォント宣言が不正です。");
        // Two well-formed shapes: OWNED (contentId + the server bytes route
        // whose path id must equal contentId) or LEGACY provider URL.
        const ownedUrl = typeof asset.url === "string" ? OWNED_FONT_URL_RE.exec(asset.url) : null;
        if (asset.contentId !== undefined) {
          if (typeof asset.contentId !== "string" || !/^[0-9a-fA-F-]{36}$/.test(asset.contentId))
            bad("フォント宣言が不正です。");
          if (!ownedUrl || ownedUrl[1].toLowerCase() !== asset.contentId.toLowerCase()) bad("フォント宣言が不正です。");
        } else if (
          typeof asset.url !== "string" ||
          asset.url.length > 1000 ||
          !FONT_ASSET_URL_ALLOWLIST.test(asset.url)
        ) {
          bad("フォント宣言が不正です。");
        }

        if (asset.subset !== undefined && (typeof asset.subset !== "string" || asset.subset.length > 64))
          bad("フォント宣言が不正です。");
        if (
          asset.unicodeRange !== undefined &&
          (typeof asset.unicodeRange !== "string" || asset.unicodeRange.length > 500)
        )
          bad("フォント宣言が不正です。");
      }
    }
  }

  // Full document shape (HIS v5 review point 6): not just tracks.
  const d = doc as { metadata?: unknown; settings?: unknown; currentSceneId?: unknown; scenes?: unknown };
  const meta = d.metadata as { id?: unknown; name?: unknown } | undefined;
  if (!meta || typeof meta !== "object" || typeof meta.id !== "string" || !meta.id)
    bad("プロジェクトのメタデータが不正です。");
  if (meta.name !== undefined && typeof meta.name !== "string") bad("プロジェクト名が不正です。");
  const settings = d.settings as { fps?: unknown; canvasSize?: { width?: unknown; height?: unknown } } | undefined;
  if (!settings || typeof settings !== "object") bad("プロジェクト設定が不正です。");
  // Native rational FrameRate (HIS v12 area 2): a legacy scalar is
  // NORMALIZED to n/1 here - before storage - so the renderer never receives
  // a scalar document fps. Invalid values reject the save.
  const fpsNorm = normalizeVedDocumentFps(settings.fps);
  if (!fpsNorm) bad("FPSが不正です。");
  settings.fps = fpsNorm;
  const fpsEff = fpsNorm.numerator / fpsNorm.denominator;
  const cs = settings.canvasSize;
  if (!cs || typeof cs.width !== "number" || typeof cs.height !== "number" || cs.width <= 0 || cs.height <= 0)
    bad("キャンバスサイズが不正です。");
  const scenesRaw = d.scenes;
  if (!Array.isArray(scenesRaw) || !scenesRaw.length) bad("シーンが不正です。");
  const scenes: unknown[] = scenesRaw;
  const sceneIds = new Set<string>();
  for (const scene of scenes) {
    const sid = (scene as { id?: unknown })?.id;
    if (!isId(sid) || sceneIds.has(sid)) bad("シーンIDが不正です。");
    sceneIds.add(sid);
  }

  if (d.currentSceneId !== undefined && (typeof d.currentSceneId !== "string" || !sceneIds.has(d.currentSceneId)))
    bad("カレントシーンが不正です。");
  // View-only state (issue #5 closed root policy): timelineViewState is a
  // legitimate serializer field (TTimelineViewState), persisted verbatim,
  // excluded from history - validate its exact shape, never prune it.
  const tvs = (d as { timelineViewState?: unknown }).timelineViewState;
  if (tvs !== undefined) {
    const v = tvs as { zoomLevel?: unknown; scrollLeft?: unknown; playheadTime?: unknown };
    if (!v || typeof v !== "object" || Array.isArray(v)) bad("タイムラインビュー状態が不正です。");
    for (const k of ["zoomLevel", "scrollLeft", "playheadTime"] as const) {
      if (typeof v[k] !== "number" || !Number.isFinite(v[k])) bad("タイムラインビュー状態が不正です。");
    }
  }

  let tracks = 0;
  let elements = 0;
  const seenTrackIds = new Set<string>();
  const seenElementIds = new Set<string>();
  for (const scene of scenes) {
    const t = (scene as { tracks?: { main?: unknown; overlay?: unknown; audio?: unknown } })?.tracks;
    if (!t || typeof t !== "object") bad("トラックが不正です。");
    const tt = t as { main?: unknown; overlay?: unknown; audio?: unknown };
    const overlay: unknown[] = Array.isArray(tt.overlay) ? tt.overlay : [];
    const audio: unknown[] = Array.isArray(tt.audio) ? tt.audio : [];
    const all = [tt.main, ...overlay, ...audio].filter(Boolean);
    for (const track of all) {
      const tr = track as Record<string, unknown>;
      if (!isId(tr.id) || seenTrackIds.has(tr.id)) bad("トラックIDが不正です。");
      seenTrackIds.add(tr.id);
      if (typeof tr.type !== "string" || !TRACK_TYPES.has(tr.type)) bad("トラックタイプが不正です。");
      if (!Array.isArray(tr.elements)) bad("要素が不正です。");
      const els: unknown[] = tr.elements;
      tracks++;
      for (const el of els) {
        const eid = (el as { id?: unknown })?.id;
        if (typeof eid === "string" && seenElementIds.has(eid)) bad("要素IDが重複しています。");
        if (typeof eid === "string") seenElementIds.add(eid);
        validateElement(el, mediaMap);
        elements++;
      }
    }
  }

  if (tracks > MAX_TRACKS || elements > MAX_ELEMENTS) bad("プロジェクトの上限を超えています。");
}

// ---------------------------------------------------------------------------
// Op envelope: registered vocabulary + per-op zod payload schema (shared
// op-schemas module), then byte/depth/finite bounds.
// ---------------------------------------------------------------------------
function readOps(raw: unknown): Array<{ op: string } & Record<string, unknown>> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_OPS) bad("ops が不正です。");
  const bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (bytes > MAX_OP_BYTES) bad("編集内容が大きすぎます。");
  if (depthOf(raw) > MAX_DEPTH) bad("編集内容が深すぎます。");
  checkFinite(raw);
  const list = raw as unknown[];
  for (const op of list) {
    if (!op || typeof op !== "object" || typeof (op as { op?: unknown }).op !== "string") bad("ops が不正です。");
    const name = (op as { op: string }).op;
    // document.undo/document.redo are server-route history ops (not in the
    // shared client vocabulary); exclusivity is enforced by editVideoEdit.
    if (!VIDEO_EDIT_OPS.has(name) && !HISTORY_OPS.has(name)) {
      throw new StudioError(400, "unsupported_op", `未対応の編集操作です: ${name}`);
    }

    const issue = validateOpPayload(name, op as Record<string, unknown>);
    if (issue) bad(issue);
  }

  return list as Array<{ op: string } & Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// Gates (run BEFORE the transaction, mirroring saveWorkflow):
// subscription, suspension, workflow 404, owner-only writes, status active.
// Reads allow canView; writes are owner-only (saveWorkflow semantics).
// ---------------------------------------------------------------------------
// Gate: subscription (caller), then load + access/owner/suspension/status,
// THEN node lifecycle from the loaded graph (existence + kind) - reads bind
// the node's current lifecycle too. Writes additionally fence entitlement:
// same discipline as saveWorkflow (pre-tx purchase check; the tx re-checks
// under the advisory lock, see editVideoEdit).
export async function gateVideoEdit(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  forWrite: boolean,
): Promise<WorkflowRow> {
  const workflow = await loadWorkflow(workflowId);
  if (!workflow) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  if (forWrite) {
    if (workflow.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
    await requireNotSuspended(user.id);
    if (workflow.status !== "active")
      throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
    if (
      workflow.entitlementWorkflowId &&
      !(await deps.billing.hasWorkflowPurchase(user.id, workflow.entitlementWorkflowId))
    )
      throw accessError("none");
  } else {
    const access = await accessFor(user, workflow, deps.billing);
    if (!canView(access)) throw accessError(access);
    if (workflow.ownerId !== user.id) {
      // Non-owner: gate the PUBLISHED graph, not the seller's current draft
      // (HIS v7 blocker 4 - a seller deleting/re-kind­ing the draft node must
      // not 404/400 a buyer reading the immutable published node). The
      // VERIFIED listing+workflow pair travels back to the caller; nothing
      // re-reads the listing by workflow id downstream.
      const published = await publishedWorkflow(workflow);
      if (!published) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      checkNodeInGraph((published.graph as StudioGraph) ?? { nodes: [], edges: [] }, nodeId);
      return published;
    }
  }

  checkNodeInGraph((workflow.graph as StudioGraph) ?? { nodes: [], edges: [] }, nodeId);
  return workflow;
}

function checkNodeInGraph(graph: StudioGraph, nodeId: string): void {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) throw new StudioError(404, "not_found", "ノードが見つかりません。");
  if (node.data?.kind !== VIDEO_EDIT_NODE_KIND) bad("このノードは動画編集ノードではありません。");
}

// In-transaction fencing, mirroring saveWorkflow's order:
//   1. entitlement advisory lock + purchase re-check (revocation mid-edit
//      blocks the write),
//   2. per-user asset reference fence (lockGraphAssetReferences) over the
//      VED asset ids - BEFORE the workflow row lock,
//   3. workflow row lock (lockWorkflowForOutput); node checks are re-derived
//      from the LOCKED graph, not from pre-tx reads.
async function fenceEntitlement(tx: any, user: SessionUser, deps: StudioAppDeps, workflow: WorkflowRow): Promise<void> {
  if (!workflow.entitlementWorkflowId) return;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${user.id + ":" + workflow.entitlementWorkflowId},0))`,
  );
  if (!(await deps.billing.hasWorkflowPurchase(user.id, workflow.entitlementWorkflowId))) throw accessError("none");
}

async function lockAndCheckNode(tx: any, workflowId: string, nodeId: string): Promise<void> {
  const graph = await lockWorkflowForOutput(tx, workflowId);
  if (!graph) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
  checkNodeInGraph(graph as StudioGraph, nodeId);
}

async function getRow(workflowId: string, nodeId: string): Promise<StudioVideoEditProject | null> {
  const [row] = await db
    .select()
    .from(studioVideoEditProjects)
    .where(and(eq(studioVideoEditProjects.workflowId, workflowId), eq(studioVideoEditProjects.nodeId, nodeId)));
  return row ?? null;
}

// --- get_video_edit --------------------------------------------------------
// Resolved document media entry (HIS v9 point 2): the server resolves each
// document mediaAssets ref through the SAME ACL rule getWorkflow applies to
// graph upload refs - the caller's own asset, or the workflow owner's
// referenced asset; stale/expired/foreign rows and non-current generated rows
// never resolve; signed/proxy URLs only for run-capable viewers. The client
// never guesses an asset URL from an id.
export interface VedResolvedMedia {
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  mediaMetadata?: unknown;
  url?: string;
  mediaUrl?: string;
}

async function resolveDocumentMedia(
  user: SessionUser,
  deps: StudioAppDeps,
  workflow: WorkflowRow,
  document: unknown,
): Promise<Record<string, VedResolvedMedia>> {
  const refs = (document as { mediaAssets?: Array<{ assetId?: unknown }> } | null)?.mediaAssets;
  const ids = [
    ...new Set((refs ?? []).map((r) => r?.assetId).filter((v): v is string => typeof v === "string" && v.length > 0)),
  ];
  if (!ids.length) return {};
  const rows = await db.select().from(studioAssets).where(inArray(studioAssets.id, ids));
  // Generated assets: the same currency filter getWorkflow applies (a
  // generated row no longer referenced by a current run resolves nothing).
  const currentByOwner = new Map<string, Set<string>>();
  for (const owner of new Set(rows.filter((a) => a.source === "generated").map((a) => a.userId))) {
    currentByOwner.set(
      owner,
      await currentGeneratedReferences(
        db,
        owner,
        rows.filter((a) => a.userId === owner && a.source === "generated"),
        workflow.id,
        isAdminUser(user),
      ),
    );
  }

  const access = await accessFor(user, workflow, deps.billing);
  const runnable = canRun(access); // mirrors getWorkflow: URLs only for run-capable viewers
  const out: Record<string, VedResolvedMedia> = {};
  for (const a of rows) {
    if (a.stale || (a.expiresAt && a.expiresAt.getTime() <= Date.now())) continue;
    if (a.source === "generated" && !currentByOwner.get(a.userId)?.has(a.id)) continue;
    if (a.userId !== user.id && a.userId !== workflow.ownerId) continue;
    out[a.id] = {
      id: a.id,
      kind: a.kind,
      name: a.fileName,
      mimeType: a.contentType,
      mediaMetadata: assetMediaMetadata(a),
      ...(runnable
        ? {
            url: previewUrlFor(a, await signedGetUrl(a.objectKey, 3600)),
            mediaUrl: `/api/studio/media/${a.objectKey}?workflow=${workflow.id}`,
          }
        : {}),
    };
  }

  return out;
}

export async function getVideoEdit(user: SessionUser, deps: StudioAppDeps, workflowId: string, nodeId: string) {
  await requireAppSubscription(deps.billing, user.id);
  const workflow = await gateVideoEdit(user, deps, workflowId, nodeId, false);
  if (workflow.ownerId !== user.id) {
    // Non-owner reads the IMMUTABLE publication snapshot: gateVideoEdit
    // already returned the verified listing+workflow pair (HIS v7 blocker 4),
    // so this row IS the authorized publication - no second listing read.
    const docs = ((workflow as { videoEdits?: VedNodeDocument[] | null }).videoEdits ?? []) as VedNodeDocument[];
    const snap = docs.find((d) => d && d.nodeId === nodeId)?.document;
    if (!snap) {
      const empty = emptyDocumentFor(workflowId, nodeId);
      return {
        catalog: getVideoEditorCatalog(),
        document: empty,
        version: 0,
        editRevision: editRevisionOf(empty),
        resolvedMedia: {},
      };
    }

    return {
      catalog: getVideoEditorCatalog(),
      document: snap,
      version: 0,
      editRevision: editRevisionOf(snap),
      resolvedMedia: await resolveDocumentMedia(user, deps, workflow, snap),
    }; // snapshot is read-only: version 0 = not editable
  }

  const row = await getRow(workflowId, nodeId);
  if (!row) {
    const empty = emptyDocumentFor(workflowId, nodeId);
    return {
      catalog: getVideoEditorCatalog(),
      document: empty,
      version: 0,
      editRevision: editRevisionOf(empty),
      resolvedMedia: {},
      historyHead: 0,
      historyCursor: 0,
      retainedFromSeq: 0,
      canUndo: false,
      canRedo: false,
      historyActions: [],
    };
  }

  const state = await readHistoryState(db, row.id);
  const window = await historyWindowOf(db, row.id, state);
  const historyActions = await historyActionsSummary(db, row.id);
  return {
    catalog: getVideoEditorCatalog(),
    document: row.document,
    version: row.version,
    editRevision: row.editRevision,
    resolvedMedia: await resolveDocumentMedia(user, deps, workflow, row.document),
    ...window,
    historyActions,
  };
}

// --- edit_video_edit -------------------------------------------------------
// Two shapes, exactly one per call:
//   { ops, expectedVersion }      - canonical 48-op list through the reducer
//   { document, expectedVersion } - full document replace (saveWorkflow idiom)
export async function editVideoEdit(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  body: {
    ops?: unknown;
    document?: unknown;
    expectedVersion?: unknown;
    expectedWorkflowVersion?: unknown;
    expectedConnectedSources?: unknown;
    expectedHistoryHead?: unknown;
    action?: unknown;
  },
  transactionHooks?: {
    before: (tx: any, row: StudioVideoEditProject | null) => Promise<void>;
    after: (tx: any) => Promise<void>;
  },
) {
  await requireAppSubscription(deps.billing, user.id);
  // History save envelope (issue #5): 10 MiB including bounded metadata,
  // BELOW the existing 12 MiB ordinary transport; checked pre-mutation.
  if (Buffer.byteLength(JSON.stringify(body ?? {}), "utf8") > MAX_HISTORY_ENVELOPE_BYTES) {
    throw new StudioError(400, "history_envelope_too_large", "保存内容が大きすぎます。変更を小分けにしてください。");
  }

  // Exactly one payload property, regardless of either payload's validity.
  const hasOps = body?.ops !== undefined;
  const hasDoc = body?.document !== undefined;
  if (hasOps === hasDoc) bad("ops または document のどちらか一方を指定してください。");
  const replaceMode = hasDoc;
  const ops = replaceMode ? null : readOps(body?.ops);
  // document.undo/document.redo are EXCLUSIVE single-operation history
  // requests through this same route: never mixed with other ops, a
  // document, or an action envelope (issue #5 command boundaries).
  const historyOp =
    !replaceMode && ops!.length === 1 && HISTORY_OPS.has(ops![0].op)
      ? ops![0].op === "document.undo"
        ? ("undo" as const)
        : ("redo" as const)
      : null;
  if (!replaceMode && ops!.some((op) => HISTORY_OPS.has(op.op)) && !historyOp) {
    bad("document.undo/redo は単独でのみ指定できます。");
  }

  const suppliedAction: SuppliedAction | null = body?.action !== undefined ? parseSuppliedAction(body.action) : null;
  if (historyOp && suppliedAction) bad("document.undo/redo に action は指定できません。");
  // Shape-validated now; whether the fence is REQUIRED is decided under the
  // project-row lock (required for action/undo/redo or whenever the node
  // already has a history state row).
  const expectedHistoryHead = parseExpectedHistoryHead(body?.expectedHistoryHead, false);
  if (
    typeof body?.expectedVersion !== "number" ||
    !Number.isSafeInteger(body.expectedVersion) ||
    body.expectedVersion < 0
  ) {
    bad("expectedVersion が不正です。");
  }

  const expectedVersion = body.expectedVersion;
  if (
    body.expectedWorkflowVersion !== undefined &&
    (typeof body.expectedWorkflowVersion !== "number" ||
      !Number.isSafeInteger(body.expectedWorkflowVersion) ||
      body.expectedWorkflowVersion < 0)
  )
    bad("ワークフローバージョンが不正です。");
  const autoOps = (ops ?? []).filter((op: any) => op.op === "media.add_asset" && op.autoAppend === true);
  type ExpectedSource = { edgeId: string; sourceNodeId: string; runId?: string; assetId: string };
  let expectedSources: ExpectedSource[] = [];
  if (autoOps.length || body.expectedConnectedSources !== undefined) {
    if (
      replaceMode ||
      body.expectedWorkflowVersion === undefined ||
      !Array.isArray(body.expectedConnectedSources) ||
      body.expectedConnectedSources.length !== autoOps.length ||
      autoOps.length > 500
    )
      bad("接続元の識別情報が必要です。");
    expectedSources = body.expectedConnectedSources as ExpectedSource[];
    if (
      expectedSources.some(
        (x) =>
          !x ||
          typeof x !== "object" ||
          !isId(x.edgeId) ||
          !isId(x.sourceNodeId) ||
          typeof x.assetId !== "string" ||
          !UUID_RE.test(x.assetId) ||
          (x.runId !== undefined && (typeof x.runId !== "string" || !UUID_RE.test(x.runId))),
      ) ||
      new Set(expectedSources.map((x) => x.assetId)).size !== expectedSources.length ||
      new Set(autoOps.map((op) => op.assetId)).size !== autoOps.length ||
      autoOps.some((op) => !expectedSources.some((x) => x.assetId === op.assetId)) ||
      expectedSources.some((x) => !autoOps.some((op) => op.assetId === x.assetId))
    )
      bad("接続元の識別情報が不正です。");
  }

  const computeNext = (base: unknown): unknown => {
    if (replaceMode) {
      // Validate the incoming shape before iterating its history field.
      validateDocument(body.document);
      // Closed root coverage (issue #5): every persisted root key must be a
      // classified one, so no omitted root bypasses history delta coverage.
      // Unknown roots REJECT with an explicit diagnostic (never silent
      // erasure of what a newer client serializer may have written).
      const unknownRoots = unknownDocumentRootKeys(body.document);
      if (unknownRoots.length > 0) {
        throw new StudioError(
          400,
          "unknown_document_root",
          `未対応のドキュメントルートキーです: ${unknownRoots.join(", ")}`,
        );
      }

      const admitted = normalizeFormatVersion(body.document) as Record<string, unknown>;
      return {
        ...admitted,
        autoAppendedAssetIds: [
          ...new Set([
            ...((base as { autoAppendedAssetIds?: string[] })?.autoAppendedAssetIds ?? []),
            ...((admitted.autoAppendedAssetIds as string[]) ?? []),
          ]),
        ],
      };
    }

    try {
      return applyVideoEditOps(base, ops!);
    } catch (e) {
      if (e instanceof DocumentOpError) throw new StudioError(e.code === "not_found" ? 404 : 400, e.code, e.message);
      throw e;
    }
  };
  const workflow = await gateVideoEdit(user, deps, workflowId, nodeId, true);

  // Candidate document from the pre-tx row: the asset id set to fence is the
  // UNION of current + next references (the reducer is deterministic, so the
  // locked recompute below yields the same set when the version matches).
  const baseRow = await getRow(workflowId, nodeId);
  let candidate: unknown = null;
  let fenceIds: string[];
  if (historyOp) {
    // Undo/redo fragments come from authoritative retained rows under the
    // lock, so no pre-tx candidate exists. Fence the current document's ids
    // PLUS every asset id the retained history still holds: any record an
    // undo/redo could restore is hold-protected, and the locked admission
    // below re-guards the exact restored set.
    const heldRows = baseRow
      ? await db
          .select({ refId: studioVedHistoryHolds.refId })
          .from(studioVedHistoryHolds)
          .where(and(eq(studioVedHistoryHolds.projectId, baseRow.id), eq(studioVedHistoryHolds.kind, "asset")))
      : [];
    const held = heldRows.map((r) => r.refId);
    fenceIds = [
      ...new Set([...collectDocumentAssetIds(baseRow?.document ?? emptyDocumentFor(workflowId, nodeId)), ...held]),
    ];
  } else {
    candidate = bindDocumentIdentity(
      computeNext(baseRow?.document ?? emptyDocumentFor(workflowId, nodeId)),
      workflowId,
      nodeId,
    );
    fenceIds = [
      ...new Set([
        ...collectDocumentAssetIds(baseRow?.document ?? emptyDocumentFor(workflowId, nodeId)),
        ...collectDocumentAssetIds(candidate),
      ]),
    ];
  }

  return await db.transaction(async (tx) => {
    await fenceVedAccountMutation(tx, user.id);
    // House order (saveWorkflow): entitlement advisory fence, then the
    // per-user asset fence, THEN the workflow row lock. The asset fence is
    // UNCONDITIONAL (HIS finding relayed by main agent_message 3:49 with the
    // 3153 source packet): lockGraphAssetReferences always takes the
    // per-user advisory lock and the sorted target/source workflow locks even
    // for an empty id list - skipping it would break the lock ordering every
    // other writer relies on.
    await fenceEntitlement(tx, user, deps, workflow);
    await lockGraphAssetReferences(tx, user.id, workflowId, fenceIds);
    await lockAndCheckNode(tx, workflowId, nodeId);
    // Locked-facts recheck (HIS finding, same relay): the fence above locked this
    // workflow row FOR UPDATE (targetId leg), so re-read it and re-verify
    // owner/status/entitlement from the LOCKED row - the pre-tx load is
    // stale by now. An entitlementWorkflowId change races the advisory key
    // above, so it is a 409 (retry re-reads and re-fences).
    {
      const [locked] = await tx.select().from(studioWorkflows).where(eq(studioWorkflows.id, workflowId));
      if (!locked) throw new StudioError(404, "not_found", "ワークフローが見つかりません。");
      if (locked.ownerId !== user.id) throw new StudioError(403, "forbidden", "自分のワークフローのみ編集できます。");
      if (body.expectedWorkflowVersion !== undefined && locked.version !== body.expectedWorkflowVersion)
        throw new StudioError(409, "reference_changed", "接続が更新されました。再試行してください。");
      if (locked.status !== "active")
        throw new StudioError(403, "workflow_suspended", "このワークフローは運営により非公開化されています。");
      // Lock order across the WHOLE batch: workflow -> selected runs sorted
      // by ID -> union of source/run assets sorted by ID. Never asset first.
      const changed = (): never => {
        throw new StudioError(409, "reference_changed", "接続元の出力が更新されました。再試行してください。");
      };
      const graph = locked.graph as StudioGraph;
      const bindings = [];
      for (const expected of expectedSources) {
        const edge = graph.edges.find(
          (e) => e.id === expected.edgeId && e.target === nodeId && e.source === expected.sourceNodeId,
        );
        const source = graph.nodes.find((n) => n.id === expected.sourceNodeId);
        if (!edge || !source) changed();
        let runId: string | undefined;
        if (source!.data.kind === "upload") {
          if (expected.runId !== undefined || source!.data.assetId !== expected.assetId) changed();
        } else {
          const selection = (source!.data as { selectedRunId?: unknown }).selectedRunId;
          // Workflow lock prevents a new success/annotation publication.
          // Run-only invalidation is rechecked after locking selected rows.
          const rows = await tx
            .select({ id: studioNodeRuns.id })
            .from(studioNodeRuns)
            .where(
              and(
                eq(studioNodeRuns.workflowId, workflowId),
                eq(studioNodeRuns.userId, user.id),
                eq(studioNodeRuns.nodeId, source!.id),
                eq(studioNodeRuns.status, "succeeded"),
                ...(typeof selection === "string" && selection ? [eq(studioNodeRuns.id, selection)] : []),
              ),
            )
            .orderBy(desc(studioNodeRuns.createdAt), desc(studioNodeRuns.id))
            .limit(1);
          runId = rows[0]?.id;
          if (!runId || runId !== expected.runId) changed();
        }

        bindings.push({ expected, edge: edge!, source: source!, runId });
      }

      const selectedRunIds = [...new Set(bindings.flatMap((x) => (x.runId ? [x.runId] : [])))].sort();
      const selectedRuns = selectedRunIds.length
        ? await tx
            .select()
            .from(studioNodeRuns)
            .where(inArray(studioNodeRuns.id, selectedRunIds))
            .orderBy(studioNodeRuns.id)
            .for("share")
        : [];
      for (const binding of bindings) {
        if (!binding.runId) continue;
        const run = selectedRuns.find((r) => r.id === binding.runId);
        if (
          !run ||
          run.status !== "succeeded" ||
          run.outputInvalidated ||
          run.workflowId !== workflowId ||
          run.userId !== user.id ||
          run.nodeId !== binding.source.id
        )
          changed();
      }

      const expectedAssetIds = expectedSources.map((x) => x.assetId).sort();
      const lockedAssets = expectedAssetIds.length
        ? await tx
            .select()
            .from(studioAssets)
            .where(
              or(
                inArray(studioAssets.id, expectedAssetIds),
                ...(selectedRunIds.length ? [inArray(studioAssets.runId, selectedRunIds)] : []),
              ),
            )
            .orderBy(studioAssets.id)
            .for("share")
        : [];
      for (const { expected, edge, source, runId } of bindings) {
        const asset = lockedAssets.find((a) => a.id === expected.assetId);
        if (
          !asset ||
          asset.userId !== user.id ||
          asset.stale ||
          (asset.expiresAt && asset.expiresAt.getTime() <= Date.now()) ||
          !["video", "image", "audio"].includes(asset.kind)
        )
          changed();
        if (!runId) continue;
        const run = selectedRuns.find((r) => r.id === runId)!;
        if (asset!.runId !== run.id || asset!.workflowId !== workflowId) changed();
        const runAssets = lockedAssets.filter((a) => a.runId === run.id);
        const named = parseNamedOutputHandle(edge.sourceHandle);
        let selected: typeof asset;
        try {
          selected = named ? bindableNamedRunAsset(run, runAssets, named) : bindableRunAsset(source, run, runAssets);
        } catch {
          changed();
        }

        if (!selected || selected.id !== expected.assetId) changed();
      }

      if ((locked.entitlementWorkflowId ?? null) !== (workflow.entitlementWorkflowId ?? null)) {
        throw new StudioError(409, "reference_changed", "参照が更新されました。再読み込みしてください。");
      }
    }

    const rows = await tx
      .select()
      .from(studioVideoEditProjects)
      .where(and(eq(studioVideoEditProjects.workflowId, workflowId), eq(studioVideoEditProjects.nodeId, nodeId)))
      .for("update");
    const row = rows[0] ?? null;

    // Idempotent replay BEFORE the fences: a byte-identical retry of a
    // settled action returns its settled acknowledgement despite the
    // now-stale expectedVersion/expectedHistoryHead (issue #5); changed
    // reuse of a retained actionId rejects; an evicted actionId falls
    // through to the fences and fails closed there.
    if (row && suppliedAction) {
      const prior = await findRetainedActionByActionId(tx, row.id, suppliedAction.actionId);
      if (prior) {
        const digest = requestDigest({
          actionId: suppliedAction.actionId,
          kind: suppliedAction.kind,
          afterFragments: suppliedAction.afterFragments,
          payload: replaceMode ? body.document : ops,
        });
        if (digest !== prior.requestDigest) {
          throw new StudioError(409, "action_id_conflict", "この actionId は別の内容で使用されています。");
        }

        const state = await readHistoryState(tx, row.id);
        const window = await historyWindowOf(tx, row.id, state);
        // Identity acknowledgement: the CURRENT document with the CURRENT
        // scalars and window (coherent response; replayed:true marks the
        // idempotent retry). Never pair a current document with a
        // historical version label. When this settled action was the latest
        // action (the normal retry), current scalars ARE its result.
        return {
          document: row.document,
          version: row.version,
          editRevision: row.editRevision,
          ...window,
          replayed: true,
        };
      }
    }

    const currentVersion = row?.version ?? 0;
    if (currentVersion !== expectedVersion) conflict(currentVersion);
    await transactionHooks?.before(tx, row);

    // History tip fence inside the same lock/tx as the version fence.
    // Required for action/undo/redo requests and whenever the node already
    // has history; 0 = empty history on a never-historied node.
    const historyRequired = !!suppliedAction || !!historyOp;
    let historyState: StudioVedHistoryState | null = row ? await readHistoryState(tx, row.id) : null;
    if (historyRequired || historyState) {
      if (expectedHistoryHead === null) bad("expectedHistoryHead が必要です。");
      const head = historyState ? await historyHeadOf(tx, row!.id) : 0;
      if (expectedHistoryHead !== head) historyConflict(head);
    }

    if (historyRequired && row) historyState = await lockHistoryState(tx, row);

    // Recompute under the lock (identical to candidate when the row held).
    // Undo/redo instead select the authoritative retained record under the
    // same lock and apply its inverse/forward fragments to the CURRENT
    // document - never a client-supplied historical replacement.
    let historyStepCursor: number | null = null;
    let nextDocument: unknown;
    if (historyOp) {
      if (!row || !historyState) historyUnavailable("このノードには履歴がありません。");
      const neighborhood = await loadCursorNeighborhood(tx, row.id, historyState);
      const step = selectHistoryStep(historyState, neighborhood, historyOp, row.document);
      historyStepCursor = step.nextCursor;
      nextDocument = bindDocumentIdentity(repairCurrentSceneId(step.nextDocument), workflowId, nodeId);
    } else {
      nextDocument = bindDocumentIdentity(
        computeNext(row?.document ?? emptyDocumentFor(workflowId, nodeId)),
        workflowId,
        nodeId,
      );
    }

    validateDocument(nextDocument);
    // Owned font pins resolve against the saver's ACTIVE owned contents
    // under this same lock - a forged contentId/digest never persists.
    // Legacy provider-URL declarations are refused at SAVE (HIS v16 group
    // 5): the worker cannot render them, so persisting one would be an
    // apparently-valid edit that cannot render. The editor's open-time
    // migration re-pins legacy declarations onto owned content; any other
    // writer must do the same before saving.
    for (const face of (nextDocument as { fonts?: Array<{ family?: string; assets?: Array<{ contentId?: string }> }> })
      .fonts ?? []) {
      for (const asset of face.assets ?? []) {
        if (!asset?.contentId) {
          throw new StudioError(
            409,
            "font_reacquire_required",
            `フォント「${face.family ?? "?"}」は所有コンテンツへの再取得が必要です。エディターで開き直すと自動で移行されます。`,
          );
        }
      }
    }

    // Returns the document with every font notice REWRITTEN from the owned
    // content rows (LIC integration): the normalized value is what persists
    // and what every downstream consumer (refs, assets, render snapshot,
    // copy, publication) derives from.
    let normalizedDocument = await verifyOwnedFontPins(tx, user.id, nextDocument);
    // POST-NORMALIZATION admission (HIS v20 integrated finding 3): notice
    // normalization rewrites/expands license text, so the 4MB admission on
    // the pre-normalization candidate is not the document that persists.
    // Re-validate the EXACT normalized document before refs/revision/persist
    // - a save that would exceed the schema limit fails HERE with the
    // standard validation error, never leaving an impossible-to-publish row.
    validateDocument(normalizedDocument);
    // Authoritative ref binding (HIS v17 defect 4): the saved document IS
    // the declaration of which owned content this node uses. Synchronize
    // studio_ved_font_refs to it inside this transaction - a same-owner
    // node that saves a contentId acquires a durable ref, declarations the
    // save removed are pruned, and pruned content with no remaining
    // refs/pins is tombstoned under the fencing this transaction already
    // holds (hashtext(user.id) via lockGraphAssetReferences + the workflow
    // row lock). Deleting another node's ref can then never tombstone
    // bytes a saved document still names.
    await syncSavedVedFontRefs(tx, user.id, workflowId, nodeId, normalizedDocument);

    // Guard every mapped asset: ownership, staleness, expiry, generated
    // currency - reads now covered by the asset fence above.
    const assetIds = collectDocumentAssetIds(normalizedDocument);
    if (assetIds.length) {
      const assets = await tx.select().from(studioAssets).where(inArray(studioAssets.id, assetIds));
      await guardOwnedAssetReferences(user.id, assetIds, {
        loadAssets: async () => assets,
        generatedCurrent: (gen: Parameters<typeof currentGeneratedReferences>[2]) =>
          currentGeneratedReferences(tx, user.id, gen, workflowId, isAdminUser(user)),
      });
      normalizedDocument = normalizeVedSoundSources(normalizedDocument, user.id, assets);
    } else {
      normalizedDocument = normalizeVedSoundSources(normalizedDocument, user.id, []);
    }

    validateDocument(normalizedDocument);

    const editRevision = editRevisionOf(normalizedDocument);
    const beforeDocument = row?.document ?? emptyDocumentFor(workflowId, nodeId);
    let saved: StudioVideoEditProject;
    if (!row) {
      const [created] = await tx
        .insert(studioVideoEditProjects)
        .values({
          ownerId: user.id,
          workflowId,
          nodeId,
          document: normalizedDocument,
          version: 1,
          editRevision,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) conflict(0); // concurrent first-write won
      saved = created;
    } else {
      const [updated] = await tx
        .update(studioVideoEditProjects)
        .set({ document: normalizedDocument, editRevision, version: row.version + 1, updatedAt: new Date() })
        .where(
          and(
            eq(studioVideoEditProjects.id, row.id),
            eq(studioVideoEditProjects.version, row.version),
            eq(studioVideoEditProjects.ownerId, user.id),
            eq(studioVideoEditProjects.workflowId, workflowId),
            eq(studioVideoEditProjects.nodeId, nodeId),
          ),
        )
        .returning();
      if (!updated) conflict(row.version);
      saved = updated;
    }

    // History commit in the SAME transaction: undo/redo move only the
    // cursor (no action row, version already bumped); saves admit exactly
    // one settled action (supplied envelope, or server-derived for
    // ops-mode callers) with truncation/holds/eviction atomically.
    if (historyStepCursor !== null) {
      await tx
        .update(studioVedHistoryStates)
        .set({ cursorSeq: historyStepCursor, updatedAt: new Date() })
        .where(eq(studioVedHistoryStates.projectId, saved.id));
    } else {
      const state = historyState ?? (await lockHistoryState(tx, saved));
      await admitSettledAction(tx, {
        project: saved,
        state,
        mode: replaceMode ? "document" : "ops",
        beforeDoc: beforeDocument,
        candidateDoc: candidate,
        finalDoc: normalizedDocument,
        supplied: suppliedAction,
        ops,
        payloadForDigest: replaceMode ? body.document : ops,
        resultVersion: saved.version,
        resultEditRevision: saved.editRevision,
      });
    }

    await transactionHooks?.after(tx);
    const finalState = await readHistoryState(tx, saved.id);
    const window = await historyWindowOf(tx, saved.id, finalState);
    return { document: saved.document, version: saved.version, editRevision: saved.editRevision, ...window };
  });
}

// --- render jobs -------------------------------------------------------------
// The API validates + enqueues with a PINNED input snapshot (document +
// guarded asset descriptors); the ved-render worker (apps/api/src/
// ved-render-worker.ts) claims and renders the snapshot, never the live row.
// WRITE gate (owner-only) for enqueue: render queues server work, it is not
// view access. Pricing seam is NOT settled here (product decision via main).

const RENDER_FORMATS = new Set(["mp4", "webm"]);
const RENDER_QUALITIES = new Set(["low", "medium", "high"]);
const FRAME_DIMENSION_MAX = 4096;

function renderIdempotencyKey(
  userId: string,
  workflowId: string,
  nodeId: string,
  kind: "export" | "frame",
  version: number,
  params: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(["ved-render", userId, workflowId, nodeId, kind, String(version), stableStringify(params)].join("|"))
    .digest("hex");
}

function normalizeExportParams(body: {
  format?: unknown;
  quality?: unknown;
  fps?: unknown;
  includeAudio?: unknown;
}): Record<string, unknown> {
  const format = body.format == null ? "mp4" : String(body.format);
  if (!RENDER_FORMATS.has(format))
    throw new StudioError(400, "invalid_params", `format must be one of ${[...RENDER_FORMATS].join("/")}`);
  const quality = body.quality == null ? "medium" : String(body.quality);
  if (!RENDER_QUALITIES.has(quality))
    throw new StudioError(400, "invalid_params", `quality must be one of ${[...RENDER_QUALITIES].join("/")}`);
  let fps: number | undefined;
  if (body.fps != null) {
    fps = Number(body.fps);
    if (!Number.isInteger(fps) || fps < 1 || fps > 120)
      throw new StudioError(400, "invalid_params", "fps must be an integer 1-120");
  }

  // Rational fps end to end (HIS v11 follow-through): SceneExporter reads
  // ExportOptions.fps as FrameRate {numerator, denominator}; a scalar would
  // break the exporter contract. Scalar integer input is normalized to n/1.
  return {
    format,
    quality,
    ...(fps != null ? { fps: { numerator: fps, denominator: 1 } } : {}),
    includeAudio: Boolean(body.includeAudio),
  };
}

function normalizeFrameParams(body: {
  timeSeconds?: unknown;
  width?: unknown;
  height?: unknown;
}): Record<string, unknown> {
  const timeSeconds = Number(body.timeSeconds ?? 0);
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0)
    throw new StudioError(400, "invalid_params", "timeSeconds must be a non-negative number");
  const params: Record<string, unknown> = { timeSeconds };
  for (const key of ["width", "height"] as const) {
    const raw = body[key];
    if (raw == null) continue;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > FRAME_DIMENSION_MAX) {
      throw new StudioError(400, "invalid_params", `${key} must be an integer 1-${FRAME_DIMENSION_MAX}`);
    }

    params[key] = value;
  }

  return params;
}

type VedRenderJobRow = typeof studioVedRenderJobs.$inferSelect;

/** Pin the job input INSIDE the enqueue tx (HIS worker review point 1):
 *  the entity fence (user advisory + sorted workflow locks + workflow row +
 *  project row FOR UPDATE) is held while the document and every referenced
 *  asset are read, so the snapshot can never be assembled from rows a
 *  concurrent edit is already replacing. Fail-closed: a referenced asset row
 *  that vanished aborts the enqueue. */
export async function buildRenderSnapshot(tx: any, user: SessionUser, row: StudioVideoEditProject) {
  const assetIds = collectDocumentAssetIds(row.document);
  const assets = assetIds.length ? await tx.select().from(studioAssets).where(inArray(studioAssets.id, assetIds)) : [];
  if (assetIds.length) {
    if (assets.length !== new Set(assetIds).size) {
      throw new StudioError(409, "asset_unavailable", "参照されているメディアの一部が見つかりません。");
    }
  }

  return {
    document: row.document,
    version: row.version,
    assets: assets.map((a: any) => ({
      assetId: a.id,
      objectKey: a.objectKey,
      contentSha256: a.contentSha256,
      contentType: a.contentType,
      fileName: a.fileName,
      sizeBytes: a.sizeBytes,
      mediaMetadata: a.mediaMetadata,
    })),
  };
}

// Queue bounds (HIS worker review point 4): while the render resource policy
// is unsettled, enqueue is gated on the worker being ENABLED at all, and each
// owner holds at most a small number of open jobs.
const MAX_OPEN_RENDER_JOBS_PER_USER = 5;

async function enqueueVedRenderJob(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  kind: "export" | "frame",
  params: Record<string, unknown>,
): Promise<{ job: VedRenderJobRow; created: boolean }> {
  if (process.env.STUDIO_VED_RENDER_ENABLED !== "1") {
    throw new StudioError(503, "render_unavailable", "レンダリングは現在準備中です。"); // OFF gates enqueue too, while policy is unsettled
  }

  return db.transaction(async (tx: any) => {
    // Stable discovery/retry discipline (HIS v10 point 5): the fence is
    // sized from an UNLOCKED pre-read, taken ONCE (user advisory + sorted
    // workflow locks + full guard), and the LOCKED VED row's refs must
    // EQUAL the fenced set. Extending a held fence with newly discovered
    // refs could lock a workflow that sorts BEFORE an already-held one
    // (order inversion), so a drift fails the tx with reference_changed and
    // the caller retries the whole transaction, re-discovering.
    const preRow = await getRow(workflowId, nodeId);
    const preRefIds = preRow ? collectDocumentAssetIds(preRow.document) : [];
    await fencedVedRenderAuthorization(tx, deps, { userId: user.id, workflowId, nodeId, assetIds: preRefIds });
    const rows = await tx
      .select()
      .from(studioVideoEditProjects)
      .where(and(eq(studioVideoEditProjects.workflowId, workflowId), eq(studioVideoEditProjects.nodeId, nodeId)))
      .for("update");
    const row = rows[0] ?? null;
    if (!row) throw new StudioError(404, "not_found", "編集プロジェクトが見つかりません。");
    const refIds = collectDocumentAssetIds(row.document); // authoritative: the LOCKED row
    const sameRefs = refIds.length === preRefIds.length && refIds.every((r) => preRefIds.includes(r));
    if (!sameRefs) {
      throw new StudioError(409, "reference_changed", "参照が更新されました。再読み込みしてください。");
    }

    // Open-job bound INSIDE the user fence (HIS v9 point 6): the count and
    // the insert serialize on the same user advisory lock.
    const openJobs = await tx
      .select({ id: studioVedRenderJobs.id })
      .from(studioVedRenderJobs)
      .where(
        and(
          eq(studioVedRenderJobs.userId, user.id),
          inArray(studioVedRenderJobs.status, ["queued", "leased", "running", "cancel_requested"]),
        ),
      );
    if (openJobs.length >= MAX_OPEN_RENDER_JOBS_PER_USER) {
      throw new StudioError(
        429,
        "render_queue_full",
        "同時に実行できるレンダリング数の上限に達しています。完了を待ってから再試行してください。",
      );
    }

    const inputSnapshot = await buildRenderSnapshot(tx, user, row);
    // Notice completeness of the CARRIED candidate (HIS v21 remaining
    // finding): the row gate alone cannot prove a previously-saved
    // document's notice text is the complete artifact (re-acquire migrates
    // the row; the saved document keeps its old text until a normalized
    // save). The render snapshot is a NEW artifact, never history, so its
    // notices are normalized from the authoritative owned rows HERE and the
    // exact normalized document is size-admitted before it persists with
    // the job. A legacy/incomplete row fails closed (409) instead of
    // snapshotting incomplete notices.
    const snapshotDocument = await normalizeCandidateFontNotices(tx, user.id, inputSnapshot.document);
    validateDocument(snapshotDocument);
    inputSnapshot.document = snapshotDocument as typeof inputSnapshot.document;
    // Resource bounds at enqueue (HIS v9 point 9): the SAME pure check the
    // worker re-runs at claim - fail fast instead of queueing a job the
    // worker can only reject. Runs against the EXACT persisted document.
    const boundViolation = vedRenderBoundViolation({
      document: inputSnapshot.document,
      assets: inputSnapshot.assets,
      params,
    });
    if (boundViolation) {
      throw new StudioError(400, boundViolation, "レンダリングの入力がリソース上限を超えています。");
    }

    // Retention rule input computed where billing lives (HIS worker review
    // point 3): the worker applies it at publish without guessing plan state.
    const plan = await deps.billing.getPlanState(user.id).catch(() => null);
    const outputRetention = plan?.planKey ? "plan" : "free30d";
    const idempotencyKey = renderIdempotencyKey(user.id, row.workflowId, row.nodeId, kind, row.version, params);
    const [created] = await tx
      .insert(studioVedRenderJobs)
      .values({
        userId: user.id,
        workflowId: row.workflowId,
        nodeId: row.nodeId,
        projectVersion: row.version,
        inputSnapshot,
        kind,
        params: { ...params, outputRetention },
        idempotencyKey,
      })
      .onConflictDoNothing({ target: studioVedRenderJobs.idempotencyKey })
      .returning();
    if (created) {
      // Font lease pins (HIS arch B): every owned-font content this node's
      // declarations name is pinned to the job in the SAME transaction, so
      // queued/running work and the retained input snapshot keep their bytes
      // until the job row's own retention purge.
      await pinVedFontsForRenderJob(tx, created.id, user.id, row.workflowId, row.nodeId, inputSnapshot);
      return { job: created, created: true };
    }

    const [existing] = await tx
      .select()
      .from(studioVedRenderJobs)
      .where(eq(studioVedRenderJobs.idempotencyKey, idempotencyKey));
    if (!existing) throw new StudioError(500, "job_lookup_failed", "レンダリングジョブの取得に失敗しました。");
    return { job: existing, created: false };
  });
}

/** Owner-fenced job read: job id + caller + entity must all match. */
async function readOwnedRenderJob(
  user: SessionUser,
  workflowId: string,
  nodeId: string,
  jobId: string,
  kind?: "export" | "frame",
): Promise<VedRenderJobRow> {
  const conditions = [
    eq(studioVedRenderJobs.id, jobId),
    eq(studioVedRenderJobs.userId, user.id),
    eq(studioVedRenderJobs.workflowId, workflowId),
    eq(studioVedRenderJobs.nodeId, nodeId),
  ];
  if (kind) conditions.push(eq(studioVedRenderJobs.kind, kind));
  const [job] = await db
    .select()
    .from(studioVedRenderJobs)
    .where(and(...conditions));
  if (!job) throw new StudioError(404, "not_found", "レンダリングジョブが見つかりません。");
  return job;
}

function renderJobStatus(job: VedRenderJobRow) {
  return {
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    projectVersion: job.projectVersion,
    outputAssetId: job.outputAssetId ?? null,
    outputRunId: job.outputRunId ?? null, // the published studioNodeRuns row (UI publishes it to the node output - HIS v13 area 5)
    errorCode: job.errorCode ?? null,
    errorMessage: job.errorMessage ?? null,
    attempts: job.attempts,
    createdAt: job.createdAt,
    startedAt: job.startedAt ?? null,
    finishedAt: job.finishedAt ?? null,
  };
}

/** renderJobStatus + a usable output media reference when the job settled
 *  succeeded (HIS v11 area 2): the MCP layer inlines frame images natively
 *  and render polls carry a signed downloadUrl; without this the status DTO
 *  was metadata-only. */
async function renderJobStatusWithOutput(job: VedRenderJobRow) {
  const base = renderJobStatus(job);
  if (job.status !== "succeeded" || !job.outputAssetId) return { ...base, output: null };
  const [asset] = await db.select().from(studioAssets).where(eq(studioAssets.id, job.outputAssetId));
  if (!asset || asset.stale || (asset.expiresAt && asset.expiresAt.getTime() <= Date.now()))
    return { ...base, output: null };
  return {
    ...base,
    output: {
      assetId: asset.id,
      kind: asset.kind,
      name: asset.fileName,
      mimeType: asset.contentType,
      sizeBytes: asset.sizeBytes,
      downloadUrl: await signedGetUrl(asset.objectKey, 3600),
      mediaUrl: `/api/studio/media/${asset.objectKey}?workflow=${job.workflowId}`,
    },
  };
}

// --- render_video_edit ---------------------------------------------------------
export async function renderVideoEdit(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  body: { format?: unknown; quality?: unknown; fps?: unknown; includeAudio?: unknown },
) {
  await requireAppSubscription(deps.billing, user.id);
  await gateVideoEdit(user, deps, workflowId, nodeId, true);
  const row = await getRow(workflowId, nodeId);
  if (!row) throw new StudioError(404, "not_found", "編集プロジェクトが見つかりません。");
  const params = normalizeExportParams(body);
  const { job, created } = await enqueueVedRenderJob(user, deps, workflowId, nodeId, "export", params);
  return { ...renderJobStatus(job), created };
}

// --- cancel_video_edit_render -------------------------------------------------
// Real cancel (HIS worker review point 2): owner-fenced; queued settles
// TERMINAL canceled immediately, leased/running becomes cancel_requested and
// the leased worker acknowledges on its cancel poll (its fenced settle
// decides); the orphan sweeper makes an unacknowledged cancel_requested
// TERMINAL canceled at lease expiry - never a requeue.
export async function cancelVideoEditRender(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  jobId: string,
) {
  await requireAppSubscription(deps.billing, user.id);
  await gateVideoEdit(user, deps, workflowId, nodeId, true); // WRITE gate: cancel mutates server work
  await readOwnedRenderJob(user, workflowId, nodeId, jobId); // owner fence
  // Atomic status CAS (HIS v9 point 5): the transition applies ONLY to the
  // non-terminal states it names, in ONE statement - a concurrent succeeded
  // is never overwritten with cancel_requested, and a queued->canceled can
  // never clear a live lease's fence.
  const [queuedCancel] = await db
    .update(studioVedRenderJobs)
    .set({
      status: "canceled",
      errorCode: "canceled",
      errorMessage: "Canceled by user.",
      finishedAt: new Date(),
      leaseOwner: null,
      claimToken: null,
      leaseExpiresAt: null,
    })
    .where(
      and(
        eq(studioVedRenderJobs.id, jobId),
        eq(studioVedRenderJobs.userId, user.id),
        eq(studioVedRenderJobs.status, "queued"),
      ),
    )
    .returning();
  if (queuedCancel) return renderJobStatus(queuedCancel);
  const [leaseCancel] = await db
    .update(studioVedRenderJobs)
    .set({ status: "cancel_requested" })
    .where(
      and(
        eq(studioVedRenderJobs.id, jobId),
        eq(studioVedRenderJobs.userId, user.id),
        inArray(studioVedRenderJobs.status, ["leased", "running"]),
      ),
    )
    .returning();
  if (leaseCancel) return renderJobStatus(leaseCancel);
  const current = await readOwnedRenderJob(user, workflowId, nodeId, jobId); // terminal: idempotent readback
  return renderJobStatus(current);
}

// --- get_video_edit_render (poll) ---------------------------------------------
export async function getVideoEditRender(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  jobId: string,
) {
  await requireAppSubscription(deps.billing, user.id);
  await gateVideoEdit(user, deps, workflowId, nodeId, false);
  const job = await readOwnedRenderJob(user, workflowId, nodeId, jobId); // any kind: export AND frame polls share this read
  return renderJobStatusWithOutput(job);
}

// --- get_video_edit_frame -------------------------------------------------------
// Frame render for AI visual verification: enqueue (no jobId) or poll (jobId).
// WRITE gate on enqueue - it queues server work; poll reads the caller's own
// job. The MCP layer attaches the finished frame via withInlineImages (native
// image block, 3139 idiom), never base64-in-JSON.
export async function getVideoEditFrame(
  user: SessionUser,
  deps: StudioAppDeps,
  workflowId: string,
  nodeId: string,
  body: { timeSeconds?: unknown; width?: unknown; height?: unknown; jobId?: unknown },
) {
  await requireAppSubscription(deps.billing, user.id);
  const pollId = body.jobId == null ? null : String(body.jobId);
  if (pollId) {
    await gateVideoEdit(user, deps, workflowId, nodeId, false);
    const job = await readOwnedRenderJob(user, workflowId, nodeId, pollId, "frame");
    return renderJobStatusWithOutput(job);
  }

  await gateVideoEdit(user, deps, workflowId, nodeId, true);
  const row = await getRow(workflowId, nodeId);
  if (!row) throw new StudioError(404, "not_found", "編集プロジェクトが見つかりません。");
  const params = normalizeFrameParams(body);
  const { job, created } = await enqueueVedRenderJob(user, deps, workflowId, nodeId, "frame", params);
  return { ...renderJobStatus(job), created };
}

// --- copy hook --------------------------------------------------------------
// Unified clone contract, called INSIDE copyWorkflow's db.transaction so the
// copy is atomic, in the same tx as the graph update.
//
// Grounded in app/workflows.ts copyWorkflow: node ids are STABLE across copy
// (the graph is deep-copied as-is; only node.data.assetId is rewritten in
// place). Therefore no nodeIdMap and no copied-graph ref update is needed -
// the project key is (workflowId, nodeId) and the document references media
// only through its mediaAssets map. Only rows whose nodeId still exists in
// the COPIED graph are cloned (a node deleted before copy must not resurrect
// its project).
//
// FAIL-CLOSED: any media reference missing from assetIdMap aborts the whole
// copy (no silent source-owner retention); copyWorkflow's contract is that
// assetIdMap is COMPLETE for every asset reference in the copied graph AND
// in these project documents (identity entries for copier-owned assets).
//
// Returns the explicit old -> new project mapping for copyWorkflow's own
// bookkeeping/audit; the same mapping drives any future graph-side rewrites.
export interface VedCloneMapping {
  sourceProjectId: string;
  targetProjectId: string;
  nodeId: string; // stable across copy
}

export async function cloneVideoEditProjectsForCopy(
  tx: any,
  copier: SessionUser,
  sourceWorkflowId: string,
  targetWorkflowId: string,
  copiedGraph: StudioGraph,
  assetIdMap: Map<string, string>,
): Promise<VedCloneMapping[]> {
  // Only rows whose copied-graph node is STILL a video_edit node: membership
  // alone is wrong (same-id kind change must not carry the project over).
  const copiedNodeIds = new Set(
    (copiedGraph?.nodes ?? []).filter((n) => n.data?.kind === VIDEO_EDIT_NODE_KIND).map((n) => n.id),
  );
  const rows = await tx
    .select()
    .from(studioVideoEditProjects)
    .where(eq(studioVideoEditProjects.workflowId, sourceWorkflowId));
  const mappings: VedCloneMapping[] = [];
  for (const row of rows) {
    if (!copiedNodeIds.has(row.nodeId)) continue; // node not part of the copied graph
    const document = bindDocumentIdentity(remapDocumentAssets(row.document, assetIdMap), targetWorkflowId, row.nodeId); // throws on unmapped refs
    validateDocument(document); // the copied document must pass the same schema
    // NEW-candidate notice normalization (HIS v21 remaining finding): the
    // copied document is a NEW artifact, so its notices are rewritten from
    // the authoritative copier-owned rows and the exact normalized result
    // is size-admitted before persist. A legacy/incomplete row fails the
    // copy closed (409) instead of carrying stale notice text.
    const fontNormalized = await normalizeCandidateFontNotices(tx, copier.id, document);
    const soundAssetIds = collectDocumentAssetIds(fontNormalized);
    const soundAssets = soundAssetIds.length
      ? await tx.select().from(studioAssets).where(inArray(studioAssets.id, soundAssetIds))
      : [];
    const normalized = normalizeVedSoundSources(fontNormalized, copier.id, soundAssets);
    validateDocument(normalized);
    // Owned-font refs (HIS arch B): same-owner copies name the SAME content
    // (never cascade-deleted with either workflow); a foreign-owned contentId
    // fails the copy closed - never a silent cross-user grant.
    await bindCopiedVedFontRefs(tx, copier, targetWorkflowId, row.nodeId, normalized);
    const [created] = await tx
      .insert(studioVideoEditProjects)
      .values({
        ownerId: copier.id,
        workflowId: targetWorkflowId,
        nodeId: row.nodeId,
        document: normalized,
        version: 1,
        editRevision: editRevisionOf(normalized),
      })
      .returning();
    mappings.push({ sourceProjectId: row.id, targetProjectId: created.id, nodeId: row.nodeId });
  }

  return mappings;
}

// Clone from EXPLICIT documents (marketplace copies: the immutable
// publication snapshot, never the seller's live rows - HIS v5 review point 7).
export async function cloneVideoEditDocumentsForCopy(
  tx: any,
  copier: SessionUser,
  targetWorkflowId: string,
  docs: VedNodeDocument[],
  assetIdMap: Map<string, string>,
  activeNodeIds: Set<string>, // video_edit nodes in the TARGET graph (kind filter, HIS v6 blocker 3)
  fontContentIdMap?: Map<string, string>, // source font content -> copier-owned content (HIS arch B copy ruling)
): Promise<void> {
  for (const { nodeId, document: source } of docs) {
    if (!activeNodeIds.has(nodeId)) continue; // deleted/re-kinded node's rows never carry over
    const document = bindDocumentIdentity(
      remapDocumentFonts(remapDocumentAssets(source, assetIdMap), fontContentIdMap),
      targetWorkflowId,
      nodeId,
    );
    validateDocument(document);
    // NEW-candidate notice normalization (HIS v21 remaining finding): an
    // immutable PUBLICATION snapshot stays untouched - the NEW copied
    // document's notices are rewritten from the authoritative copier-owned
    // rows and the exact normalized result is size-admitted before persist.
    const fontNormalized = await normalizeCandidateFontNotices(tx, copier.id, document);
    const soundAssetIds = collectDocumentAssetIds(fontNormalized);
    const soundAssets = soundAssetIds.length
      ? await tx.select().from(studioAssets).where(inArray(studioAssets.id, soundAssetIds))
      : [];
    const normalized = normalizeVedSoundSources(fontNormalized, copier.id, soundAssets);
    validateDocument(normalized);
    await bindCopiedVedFontRefs(tx, copier, targetWorkflowId, nodeId, normalized);
    await tx.insert(studioVideoEditProjects).values({
      ownerId: copier.id,
      workflowId: targetWorkflowId,
      nodeId,
      document: normalized,
      version: 1,
      editRevision: editRevisionOf(normalized),
    });
  }
}

// Rewrites every fonts[].assets[].contentId through the copy's font content
// map (HIS arch B copy ruling): cross-owner clones name the COPIER-OWNED
// content, never the source owner's row. Same-owner copies pass no map and
// keep their own content ids. An unmapped foreign id is NOT an error here -
// bindCopiedVedFontRefs fails closed on any id the copier does not own.
function remapDocumentFonts(doc: unknown, fontContentIdMap?: Map<string, string>): unknown {
  if (!fontContentIdMap || fontContentIdMap.size === 0 || !doc || typeof doc !== "object") return doc;
  const fonts = (doc as { fonts?: Array<{ assets?: Array<{ contentId?: string }> }> }).fonts;
  if (!Array.isArray(fonts)) return doc;
  for (const face of fonts) {
    for (const asset of face?.assets ?? []) {
      const mapped = asset?.contentId ? fontContentIdMap.get(asset.contentId) : undefined;
      if (mapped && asset) {
        asset.contentId = mapped;
        // The bytes route is keyed by content id: a remapped id without a
        // remapped URL would leave the copy reading the SELLER's route
        // (HIS v15: complete the remap, both fields).
        (asset as { url?: string }).url = `/api/studio/ved-fonts/${mapped}/bytes`;
      }
    }
  }

  return doc;
}

// Rewrites every mediaAssets.assetId through the copy's asset map. Contract:
// assetIdMap is COMPLETE for every asset reference in the copied graph -
// copyWorkflow adds identity entries (id -> id) for assets the copier already
// owns and therefore did not clone. A truly missing entry is a fail-closed
// error: the copied document must never retain a source-owner reference.
function remapDocumentAssets(doc: unknown, assetIdMap: Map<string, string>): unknown {
  const clone = JSON.parse(JSON.stringify(doc)) as { mediaAssets?: MediaAssetRef[]; autoAppendedAssetIds?: string[] };
  for (const entry of clone.mediaAssets ?? []) {
    const mapped = assetIdMap.get(entry.assetId);
    if (!mapped) {
      throw new StudioError(400, "copy_refs_unavailable", "コピーできないメディア参照があるため中断しました。");
    }

    entry.assetId = mapped;
  }

  clone.autoAppendedAssetIds = [
    ...new Set(
      (clone.autoAppendedAssetIds ?? []).flatMap((id) => {
        const mapped = assetIdMap.get(id);
        return mapped ? [mapped] : [];
      }),
    ),
  ];
  return clone;
}

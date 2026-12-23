// video-edit-intake.ts - VED media intake bridge (web half, REAL wiring).
//
// Flow: the compact node derives the video_edit node's wired media sources
// from the graph + workflow uploadAssets; the editor shell fetches each
// source's bytes through the house media proxy (ACL'd, workflow-bound),
// registers the File in the fork MediaManager IN MEMORY ONLY (persistence is
// the server document's mediaAssets map), and merges the bindings into the
// entity adapter so the next save carries them. Deterministic media ids make
// re-intake idempotent.
import type { EditorCore } from "opencut-core/core/index.js";
import type { EntityProjectsAdapter } from "opencut-core/platform/entity-projects-adapter.js";
import type { VedMediaAssetRef } from "opencut-core/platform/project-document.js";
import { vedMediaUrlFor, vedApiBase } from "./video-edit-entity.js";

export interface VedIntakeSource {
  assetId: string; // studio asset UUID
  appendSelection?: { edgeId: string; sourceNodeId: string; runId?: string; assetId: string };
  connected?: boolean; // true only for current graph inputs, never document-only rehydration
  mediaId?: string; // saved document media id, distinct from the storage asset
  objectKey?: string; // preferred: builds the ACL'd proxy URL
  url?: string; // fallback: pre-resolved URL (e.g. workflow uploadAssets url)
  kind: "video" | "image" | "audio";
  name: string;
  mimeType: string;
  duration?: number;
  width?: number;
  height?: number;
}

export function vedMediaIdFor(assetId: string): string {
  return `ved-${assetId}`;
}

// --- Real-envelope intake derivation (HIS v9 point 2) ----------------------
// Grounded in the canonical 3162 sources, not an assumed DTO:
//  - GET /api/studio/workflows/:id returns { workflow (persisted graph: nodes
//    + edges, NO portInputs, NO videoEdits), uploadAssets (Record keyed by
//    ASSET id: upload-node assetIds + assetVersionIds + capabilityInputs
//    assetIds), missingAssets? } (routes.ts:209-299).
//  - GET /api/studio/workflows/:id/runs returns { runs: RunDto[] } whose
//    output.assets carry { id, kind, index, outputName?, outputIndex?, url,
//    mediaUrl, expiresAt, stale } (run-dto.ts:29-84). Generated-node sources
//    resolve ONLY through these run DTOs - the persisted graph has no runs.
//  - GET .../video-edit/:nodeId returns { document, version, editRevision,
//    resolvedMedia } - the server-resolved project-entity media map for
//    document refs (unwired-but-on-timeline media included).
// Asset-pick semantics mirror the canonical client helpers:
//  named handle `result:<name>:<index>` -> assets.find(outputName/index)
//  (named-output.ts edgeOutputAsset); otherwise the node's selectedAssetId
//  pin, else canonical index 0 (retained-output.ts resolveSelectedAsset);
//  expired assets are unavailable (model-ports.ts usableMedia).

export interface VedGraphNode {
  id: string;
  data?: {
    kind?: string;
    assetId?: string;
    assetVersionIds?: string[];
    selectedAssetId?: string;
    selectedRunId?: string;
  };
}

export interface VedGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface VedUploadAssetEntry {
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  mediaMetadata?: { durationSeconds?: number | null; duration?: number; width?: number | null; height?: number | null };
  url?: string;
  mediaUrl?: string;
}

export interface VedRunAsset {
  id: string;
  kind: string;
  index?: number;
  outputName?: string;
  outputIndex?: number;
  name?: string;
  mimeType?: string;
  mediaMetadata?: { durationSeconds?: number | null; duration?: number; width?: number | null; height?: number | null };
  stale?: boolean;
  url?: string;
  mediaUrl?: string;
  expiresAt?: string | null;
}

export interface VedRunEntry {
  id: string;
  nodeId: string;
  status: string;
  stale?: boolean;
  output?: { assets?: VedRunAsset[]; capabilityVersion?: number };
}

export interface VedDocumentRef {
  id?: string;
  assetId?: string;
  kind?: string;
  name?: string;
  sourceDuration?: number;
}

const NAMED_OUTPUT_RE = /^result:([A-Za-z0-9][A-Za-z0-9_-]{0,49}):([0-9]{1,3})$/; // canonical named-output.ts:21
const MEDIA_KINDS = new Set(["video", "image", "audio"]);

function assetExpired(expiresAt: string | null | undefined, now: number): boolean {
  if (!expiresAt) return false;
  const t = Date.parse(expiresAt);
  return !Number.isFinite(t) || t <= now; // mirrors editor.tsx: unparseable expiry = unavailable
}

/** The run a source node's output resolves through: the pinned history run
 *  when the node pins one, else the newest succeeded run (callers pass runs
 *  newest-first, the /runs route order). */
function pickSourceRun(node: VedGraphNode, runs: VedRunEntry[]): VedRunEntry | undefined {
  const mine = runs.filter((r) => r.nodeId === node.id && r.status === "succeeded");
  const pinned = node.data?.selectedRunId;
  if (pinned) {
    const hit = mine.find((r) => r.id === pinned);
    return hit;
  }

  return mine[0];
}

/** The asset a wired edge consumes, mirroring edgeOutputAsset +
 *  resolveSelectedAsset. */
function pickSourceAsset(
  node: VedGraphNode,
  edge: VedGraphEdge,
  run: VedRunEntry,
  now: number,
): VedRunAsset | undefined {
  const assets = run.output?.assets ?? [];
  const named = typeof edge.sourceHandle === "string" ? NAMED_OUTPUT_RE.exec(edge.sourceHandle) : null;
  let asset: VedRunAsset | undefined;
  if (named) {
    asset = assets.find((a) => a.outputName === named[1] && (a.outputIndex ?? 0) === Number(named[2]));
  } else {
    const pin = node.data?.selectedAssetId;
    asset = pin ? assets.find((a) => a.id === pin) : assets.find((a) => (a.index ?? 0) === 0);
  }

  if (!asset || assetExpired(asset.expiresAt, now)) return undefined;
  return asset;
}

export function collectVedIntakeSources({
  graph,
  nodeId,
  uploadAssets,
  missingAssets = [],
  runs = [],
  documentRefs = [],
  resolvedMedia = {},
  now = Date.now(),
}: {
  graph: { nodes?: VedGraphNode[]; edges?: VedGraphEdge[] };
  nodeId: string;
  uploadAssets: Record<string, VedUploadAssetEntry>;
  missingAssets?: string[];
  runs?: VedRunEntry[];
  documentRefs?: VedDocumentRef[];
  resolvedMedia?: Record<string, VedUploadAssetEntry>;
  now?: number;
}): VedIntakeSource[] {
  const sources: VedIntakeSource[] = [];
  const seen = new Set<string>();
  const missing = new Set(missingAssets);
  const nodeById = new Map((graph.nodes ?? []).map((n) => [n.id, n]));
  const push = (
    assetId: string,
    url: string | undefined,
    kind: string | undefined,
    name: string,
    mimeType: string,
    meta?: { durationSeconds?: number | null; duration?: number; width?: number | null; height?: number | null },
    sourceDuration?: number,
    connected = false,
    appendSelection?: VedIntakeSource["appendSelection"],
  ) => {
    if (!url || !MEDIA_KINDS.has(kind ?? "") || seen.has(assetId)) return;
    seen.add(assetId);
    sources.push({
      assetId,
      connected,
      appendSelection,
      url,
      kind: kind as VedIntakeSource["kind"],
      name,
      mimeType,
      duration: sourceDuration ?? meta?.durationSeconds ?? meta?.duration,
      width: meta?.width ?? undefined,
      height: meta?.height ?? undefined,
    });
  };

  // 1) Wired inputs: persisted incoming edges to this node, in graph edge
  // order (the exact order the house editor's portInputs projection uses).
  for (const edge of (graph.edges ?? []).filter((e) => e.target === nodeId)) {
    const source = nodeById.get(edge.source);
    if (!source) continue;
    if (source.data?.kind === "upload") {
      // Upload nodes: asset id from node data, resolved through the
      // server-built uploadAssets map (ACL + stale/expiry already
      // applied server-side); missingAssets marks evicted rows.
      const assetId = source.data.assetId;
      if (!assetId || missing.has(assetId)) continue;
      const entry = uploadAssets[assetId];
      if (!entry) continue;
      push(
        assetId,
        entry.mediaUrl ?? entry.url,
        entry.kind,
        entry.name,
        entry.mimeType,
        entry.mediaMetadata,
        undefined,
        true,
        { edgeId: edge.id, sourceNodeId: source.id, assetId },
      );
    } else {
      // Generated nodes: resolve through the run DTO list. A named
      // output handle selects its named asset; otherwise the node's
      // selectedAssetId pin, else canonical index 0.
      const run = pickSourceRun(source, runs);
      if (!run) continue;
      const asset = pickSourceAsset(source, edge, run, now);
      if (!asset) continue;
      push(
        asset.id,
        asset.mediaUrl ?? asset.url,
        asset.kind,
        asset.name ?? asset.id,
        asset.mimeType ?? "",
        asset.mediaMetadata,
        undefined,
        true,
        { edgeId: edge.id, sourceNodeId: source.id, runId: run.id, assetId: asset.id },
      );
    }
  }

  // 2) Document rehydration: bindings saved in the document's mediaAssets
  // map (unwired but still on the timeline). Graph-referenced ids resolve
  // through uploadAssets; everything else through the video-edit GET's
  // server-resolved resolvedMedia map - never a client-built URL.
  for (const ref of documentRefs) {
    if (!ref.assetId || seen.has(ref.assetId) || missing.has(ref.assetId)) continue;
    const entry = uploadAssets[ref.assetId] ?? resolvedMedia[ref.assetId];
    if (!entry) continue;
    const kind = ref.kind ?? entry.kind;
    push(
      ref.assetId,
      entry.mediaUrl ?? entry.url,
      kind,
      ref.name ?? entry.name,
      entry.mimeType,
      entry.mediaMetadata,
      ref.sourceDuration,
    );
  }

  // One storage asset may appear under multiple real document ids. Preserve
  // every reference; deduplicating the download must never rename timeline ids.
  return sources.flatMap((source) => {
    const matches = documentRefs.filter((ref) => ref.assetId === source.assetId && ref.id);
    return matches.length ? matches.map((ref) => ({ ...source, mediaId: ref.id })) : [source];
  });
}

/** Fetch + register every source into the editor session and bind it in the
 *  document's media map through the adapter. */
export async function intakeVedSources({
  sources,
  workflowId,
  adapter,
  editor,
  apiBase = vedApiBase,
  fetchFn,
  alive,
}: {
  sources: VedIntakeSource[];
  workflowId: string;
  adapter: EntityProjectsAdapter;
  editor: EditorCore;
  apiBase?: string;
  fetchFn: typeof fetch;
  /** Liveness probe checked between source registrations (HIS v8 blocker
   *  7): a closed/reloaded editor cancels the remaining intake. */
  alive?: () => boolean;
}): Promise<VedMediaAssetRef[]> {
  const refs: VedMediaAssetRef[] = [];
  for (const src of sources) {
    if (alive && !alive()) return refs; // cancelled: close/reload superseded this intake
    const mediaId = src.mediaId ?? vedMediaIdFor(src.assetId);
    refs.push({ id: mediaId, assetId: src.assetId, kind: src.kind, name: src.name } as VedMediaAssetRef);
    if (editor.media.getAssets().some((a) => a.id === mediaId)) continue; // already in the store
    const url = src.objectKey ? vedMediaUrlFor(src.objectKey, workflowId, apiBase) : src.url;
    if (!url) continue; // unresolvable source: binding still recorded for the server ops path
    const res = await fetchFn(url);
    if (alive && !alive()) return refs; // superseded mid-fetch: no further mutation
    if (!res.ok) throw new Error(`VED media intake failed (${res.status}) for ${src.name}`);
    const blob = await res.blob();
    if (alive && !alive()) return refs; // superseded during download
    const file = new File([blob], src.name, { type: src.mimeType || blob.type });
    editor.media.registerServerMediaAsset({
      asset: {
        id: mediaId,
        name: src.name,
        type: src.kind,
        file,
        url,
        duration: src.duration,
        width: src.width,
        height: src.height,
        // Server-backed does not mean transient UI media. Native MediaView
        // hides ephemeral assets; durability is the entity binding below,
        // not this display flag or the local scratch media store.
        ephemeral: false,
      },
    });
  }

  if (alive && !alive()) return refs; // superseded: never merge into a torn-down session
  adapter.mergeMediaAssets(refs);
  return refs;
}

/** Metadata only: never invent a five-second video/audio. Fetch through the
 * already ACL-qualified media URL when server DTO metadata is unavailable. */
export async function resolveConnectedDurations(
  sources: VedIntakeSource[],
  alive: () => boolean,
): Promise<VedIntakeSource[]> {
  const result: VedIntakeSource[] = [];
  for (const source of sources) {
    if (!alive()) throw new Error("Connected intake superseded");
    if (source.kind === "image" || (source.duration && source.duration > 0)) {
      result.push(source);
      continue;
    }

    if (!source.url) throw new Error(`Media URL is unavailable: ${source.name}`);
    const duration = await new Promise<number>((resolve, reject) => {
      const media = document.createElement(source.kind === "video" ? "video" : "audio");
      const cleanup = () => {
        clearTimeout(timer);
        media.onloadedmetadata = null;
        media.onerror = null;
        media.removeAttribute("src");
        media.load();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Media metadata timed out: ${source.name}`));
      }, 15000);
      media.preload = "metadata";
      media.onloadedmetadata = () => {
        const value = media.duration;
        cleanup();
        Number.isFinite(value) && value > 0
          ? resolve(value)
          : reject(new Error(`Media duration is unavailable: ${source.name}`));
      };
      media.onerror = () => {
        cleanup();
        reject(new Error(`Media metadata failed: ${source.name}`));
      };
      media.src = source.url!;
    });
    if (!alive()) throw new Error("Connected intake superseded");
    result.push({ ...source, duration });
  }

  return result;
}

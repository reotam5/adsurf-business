// Browser-safe shared logical-history codec. No server, Node or platform imports.
// ved-history-fragments.ts - PURE typed-fragment core for VED logical history
// (issue #5 logical-history contract). No DB or Node imports:
// the SAME module backs the server history module and can be exercised by a
// no-mock source harness.
//
// Contract points implemented here:
// - Stable typed document scopes: settings/metadata, scene/track/element
//   records, media binding + font declarations, marker sets. Coalescing of
//   fine-grained changes into a whole typed parent scope is deterministic
//   (COALESCE_MAX_ELEMENT_FRAGMENTS), never both ancestor and descendant.
// - The server derives BEFORE fragments by projecting the LOCKED current
//   document and stores AFTER fragments projected from the EXACT persisted
//   (normalized) document, so undo/redo replay is byte-faithful.
// - Supplied client afterFragments must exactly COVER the actual canonical
//   delta (computed against the pre-normalization candidate the client can
//   predict); uncovered or stray fragments reject with
//   history_fragment_mismatch before any durable mutation. Registered system
//   normalization (fps normalize, font notice rewrite, sound source
//   normalization) may add scopes beyond the supplied set; those scopes are
//   server-derived into the stored record.
// - requestDigest is deterministic over the parsed action envelope + payload
//   (never the version/head fences), so a byte-identical retry of a settled
//   action acknowledges the SAME action despite an originally stale version.

// --- bounds (issue #5 selected values) --------------------------------------
export const MAX_HISTORY_ENVELOPE_BYTES = 10 * 1024 * 1024; // 10 MiB save envelope incl. metadata
export const MAX_HISTORY_RECORD_BYTES = 8_100_000; // stored before+after fragments + record metadata
export const MAX_HISTORY_FRAGMENTS = 2048;
export const MAX_ACTION_LABEL_BYTES = 200;
export const RETAINED_ACTIONS_PER_NODE = 100; // sliding window, action 101 evicts oldest
// Deterministic coalescing: more than this many changed elements in one track
// collapses to a whole-track fragment (less stored overhead).
export const COALESCE_MAX_ELEMENT_FRAGMENTS = 4;

// --- canonical serialization (same semantics as app/video-edit.ts stableStringify) ---
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("non-finite number in canonical value");
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([k]) => k !== "__proto__" && k !== "constructor" && k !== "prototype")
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
}

export function canonicalClone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function canonEq(a: unknown, b: unknown): boolean {
  return canonicalStringify(a) === canonicalStringify(b);
}

const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;

// --- fragment model ----------------------------------------------------------
export type FragmentLane = "main" | "overlay" | "audio";

export type Fragment =
  | { scope: "settings"; value: unknown }
  | { scope: "metadata"; value: unknown } // the metadata OBJECT (audit keys compared stripped, stored full)
  | { scope: "autoAppends"; value: unknown } // string[]
  | { scope: "scene"; sceneId: string; index?: number; value: unknown } // whole scene record | null
  | { scope: "markers"; sceneId: string; value: unknown } // scene bookmarks array
  | { scope: "track"; sceneId: string; trackId: string; lane?: FragmentLane; index?: number; value: unknown } // whole track record | null
  | { scope: "element"; sceneId: string; trackId: string; elementId: string; index?: number; value: unknown } // whole element record | null
  | { scope: "mediaBinding"; mediaId: string; index?: number; value: unknown } // mediaAssets entry | null
  | {
      scope: "fontDeclaration";
      family: string;
      weight: number;
      style: string;
      contentId: string;
      subset: string;
      value: unknown;
    }; // { family, weight, style, license?, asset } | null

export const HISTORY_OPS = new Set(["document.undo", "document.redo"]);

// Registered action-kind -> group mapping (issue #5: action-kind/group mapping).
export const ACTION_KIND_TO_GROUP: Record<string, string> = {
  edit: "timeline",
  batch: "timeline",
  delete: "timeline",
  scene: "timeline",
  audio: "timeline",
  import: "media",
  media: "media",
  settings: "project",
  text: "text",
  subtitle: "text",
  effect: "effects",
  mask: "effects",
};

export function actionGroupForKind(kind: string): string | null {
  return ACTION_KIND_TO_GROUP[kind] ?? null;
}

const ID_MAX = 128;

function isFragId(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= ID_MAX;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Address identity for dedup/overlap checks. Parent scopes list the child
// scopes they cover: scene > (track | element | markers), track > element.
function addressKey(f: Fragment): string {
  switch (f.scope) {
    case "settings":
      return "settings";
    case "metadata":
      return "metadata";
    case "autoAppends":
      return "autoAppends";
    case "scene":
      return `scene:${f.sceneId}`;
    case "markers":
      return `markers:${f.sceneId}`;
    case "track":
      return `track:${f.sceneId}/${f.trackId}`;
    case "element":
      return `element:${f.sceneId}/${f.trackId}/${f.elementId}`;
    case "mediaBinding":
      return `media:${f.mediaId}`;
    case "fontDeclaration":
      return `font:${f.family}/${f.weight}/${f.style}/${f.contentId}/${f.subset}`;
  }
}

function isAncestor(ancestor: Fragment, descendant: Fragment): boolean {
  if (ancestor.scope === "scene") {
    const sid = (ancestor as { sceneId: string }).sceneId;
    return (
      (descendant.scope === "track" || descendant.scope === "element" || descendant.scope === "markers") &&
      (descendant as { sceneId: string }).sceneId === sid
    );
  }

  if (ancestor.scope === "track" && descendant.scope === "element") {
    const a = ancestor as { sceneId: string; trackId: string };
    const d = descendant as { sceneId: string; trackId: string };
    return a.sceneId === d.sceneId && a.trackId === d.trackId;
  }

  return false;
}

// --- closed root coverage policy (issue #5) ------------------------------------
// The admitted canonical document has a CLOSED root key set, exactly the
// fork serializer's TProject/VedProjectDocument shape
// (packages/opencut-core/src/project/types.ts,
//  services/storage/types.ts SerializedProject,
//  platform/project-document.ts VedProjectDocument). Every root is either
// covered by a fragment scope or explicitly excluded as server-owned /
// view-only:
//   metadata            covered by `metadata` (audit keys compared stripped)
//   settings            covered by `settings`
//   scenes              covered by scene/track/element/markers
//   mediaAssets         covered by `mediaBinding`
//   fonts               covered by `fontDeclaration`
//   autoAppendedAssetIds covered by `autoAppends`
//   currentSceneId      EXCLUDED: view-only navigation state, never an undo
//                       action; repaired deterministically after undo/redo
//   timelineViewState   EXCLUDED: view-only {zoomLevel, scrollLeft,
//                       playheadTime} (project/types.ts TTimelineViewState),
//                       preserved verbatim, never diffed or undo-restored
//   version             EXCLUDED: server-owned format marker
//                       (CURRENT_PROJECT_VERSION 31), never diffed
// Anything else is an unknown root: admission REJECTS it with an explicit
// diagnostic (unknown_document_root) rather than silently erasing what a
// newer client serializer may have written - extending the contract means
// classifying the new root here first.
export const CLOSED_DOCUMENT_ROOT_KEYS = [
  "metadata",
  "settings",
  "scenes",
  "currentSceneId",
  "timelineViewState",
  "version",
  "mediaAssets",
  "fonts",
  "autoAppendedAssetIds",
] as const;

export const HISTORY_DOC_FORMAT_VERSION = 31; // mirrors CURRENT_PROJECT_VERSION (opencut-core project-document.ts)

export function unknownDocumentRootKeys(doc: unknown): string[] {
  const d = docOf(doc);
  return Object.keys(d).filter((k) => !(CLOSED_DOCUMENT_ROOT_KEYS as readonly string[]).includes(k));
}

export function normalizeFormatVersion(doc: unknown): unknown {
  const d = canonicalClone(docOf(doc));
  if (typeof d.version !== "number") d.version = HISTORY_DOC_FORMAT_VERSION;
  return d;
}

// After undo/redo, the current scene may have been removed: rebind
// navigation deterministically (main scene, else first scene).
export function repairCurrentSceneId(doc: unknown): unknown {
  const d = docOf(doc);
  if (d.currentSceneId === undefined) return doc;
  const scenes = scenesOf(d);
  if (scenes.some((s) => s?.id === d.currentSceneId)) return doc;
  const fallback = scenes.find((s) => s?.isMain) ?? scenes[0];
  const out = canonicalClone(d);
  if (!fallback) delete out.currentSceneId;
  else out.currentSceneId = fallback.id;
  return out;
}

// Server/client audit fields: timestamps and derived display metadata are
// normalized under explicit server policy - compared stripped, so an
// autosave that only bumps metadata.updatedAt / scene updatedAt never
// creates a bogus action and never fails first hydration; stored fragments
// keep FULL values so replay is faithful.
const META_AUDIT_KEYS = ["createdAt", "updatedAt", "duration", "thumbnail"];
const SCENE_AUDIT_KEYS = ["createdAt", "updatedAt"];

function stripAuditKeys(value: unknown, keys: string[]): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Doc = {};
  for (const [k, v] of Object.entries(value as Doc)) if (!keys.includes(k)) out[k] = v;
  return out;
}

// --- shape validation ---------------------------------------------------------
// Returns an error message, or null when the fragment set is well-formed:
// closed scope vocabulary, valid ids, no duplicate addresses and no
// ancestor+descendant duplication (issue #5: do not duplicate both).
export function validateFragmentSet(fragments: unknown): string | null {
  if (!Array.isArray(fragments) || fragments.length === 0 || fragments.length > MAX_HISTORY_FRAGMENTS) {
    return "fragments must be a non-empty array within bounds";
  }

  const seen = new Set<string>();
  const list: Fragment[] = [];
  for (const raw of fragments) {
    const f = raw as Fragment;
    if (!f || typeof f !== "object" || typeof (f as { scope?: unknown }).scope !== "string")
      return "fragment is not an object";
    switch (f.scope) {
      case "settings":
      case "metadata":
      case "autoAppends":
        break;
      case "scene":
      case "markers":
        if (!isFragId((f as { sceneId?: unknown }).sceneId)) return `${f.scope}: bad sceneId`;
        break;
      case "track": {
        const t = f as { sceneId?: unknown; trackId?: unknown; lane?: unknown; index?: unknown };
        if (!isFragId(t.sceneId) || !isFragId(t.trackId)) return "track: bad ids";
        if (t.lane !== undefined && t.lane !== "main" && t.lane !== "overlay" && t.lane !== "audio")
          return "track: bad lane";
        break;
      }
      case "element": {
        const e = f as { sceneId?: unknown; trackId?: unknown; elementId?: unknown };
        if (!isFragId(e.sceneId) || !isFragId(e.trackId) || !isFragId(e.elementId)) return "element: bad ids";
        break;
      }
      case "mediaBinding":
        if (!isFragId((f as { mediaId?: unknown }).mediaId)) return "mediaBinding: bad mediaId";
        break;
      case "fontDeclaration": {
        const d = f as { family?: unknown; weight?: unknown; style?: unknown; contentId?: unknown; subset?: unknown };
        if (typeof d.family !== "string" || !d.family || d.family.length > 200) return "fontDeclaration: bad family";
        if (typeof d.weight !== "number" || !Number.isFinite(d.weight) || d.weight <= 0)
          return "fontDeclaration: bad weight";
        if (d.style !== "normal" && d.style !== "italic") return "fontDeclaration: bad style";
        if (typeof d.contentId !== "string" || !UUID_RE.test(d.contentId)) return "fontDeclaration: bad contentId";
        if (typeof d.subset !== "string" || !d.subset || d.subset.length > 64) return "fontDeclaration: bad subset";
        break;
      }
      default:
        return `unknown fragment scope: ${(f as { scope: string }).scope}`;
    }

    const idx = (f as { index?: unknown }).index;
    if (idx !== undefined && (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0))
      return `${f.scope}: bad index`;
    const key = addressKey(f);
    if (seen.has(key)) return `duplicate fragment address: ${key}`;
    seen.add(key);
    list.push(f);
  }

  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < list.length; j++) {
      if (i !== j && isAncestor(list[i], list[j]))
        return `fragment overlap: ${addressKey(list[i])} also covers ${addressKey(list[j])}`;
    }
  }

  return null;
}

// --- document access helpers ---------------------------------------------------
type Doc = Record<string, unknown>;

type Scene = Record<string, unknown> & {
  tracks?: { main?: unknown; overlay?: unknown; audio?: unknown };
  bookmarks?: unknown;
};

const docOf = (d: unknown): Doc => (d && typeof d === "object" ? (d as Doc) : {});

const scenesOf = (doc: unknown): Scene[] => {
  const s = docOf(doc).scenes;
  return Array.isArray(s) ? (s as Scene[]) : [];
};

function sceneById(doc: unknown, sceneId: string): Scene | null {
  return scenesOf(doc).find((s) => s?.id === sceneId) ?? null;
}

function trackLanes(scene: Scene | null): { lane: FragmentLane; track: Record<string, unknown>; index: number }[] {
  if (!scene) return [];
  const t = scene.tracks ?? {};
  const out: { lane: FragmentLane; track: Record<string, unknown>; index: number }[] = [];
  if (t.main && typeof t.main === "object")
    out.push({ lane: "main", track: t.main as Record<string, unknown>, index: 0 });
  for (const [lane, arr] of [
    ["overlay", t.overlay],
    ["audio", t.audio],
  ] as const) {
    if (Array.isArray(arr))
      arr.forEach((track, index) => {
        if (track && typeof track === "object") out.push({ lane, track: track as Record<string, unknown>, index });
      });
  }

  return out;
}

function findTrack(
  doc: unknown,
  sceneId: string,
  trackId: string,
): { lane: FragmentLane; track: Record<string, unknown>; index: number } | null {
  return trackLanes(sceneById(doc, sceneId)).find((t) => t.track.id === trackId) ?? null;
}

function findElement(
  doc: unknown,
  sceneId: string,
  trackId: string,
  elementId: string,
): { element: Record<string, unknown>; index: number } | null {
  const found = findTrack(doc, sceneId, trackId);
  if (!found) return null;
  const els = Array.isArray(found.track.elements) ? (found.track.elements as Record<string, unknown>[]) : [];
  const index = els.findIndex((e) => e?.id === elementId);
  return index < 0 ? null : { element: els[index], index };
}

const mediaAssetsOf = (doc: unknown): Record<string, unknown>[] => {
  const m = docOf(doc).mediaAssets;
  return Array.isArray(m) ? (m as Record<string, unknown>[]) : [];
};

const fontsOf = (doc: unknown): Record<string, unknown>[] => {
  const f = docOf(doc).fonts;
  return Array.isArray(f) ? (f as Record<string, unknown>[]) : [];
};

function fontFace(doc: unknown, family: string, weight: number, style: string): Record<string, unknown> | null {
  return fontsOf(doc).find((f) => f.family === family && f.weight === weight && f.style === style) ?? null;
}

function fontAsset(
  face: Record<string, unknown> | null,
  contentId: string,
  subset: string,
): Record<string, unknown> | null {
  const assets = face && Array.isArray(face.assets) ? (face.assets as Record<string, unknown>[]) : [];
  return assets.find((a) => a?.contentId === contentId && (a.subset || a.unicodeRange || "full") === subset) ?? null;
}

const fontAddrOf = (face: Record<string, unknown>, asset: Record<string, unknown>) =>
  `${face.family}/${face.weight}/${face.style}/${asset.contentId}/${asset.subset || asset.unicodeRange || "full"}`;

// Projection: exact value at a fragment address plus its array position for
// faithful reinsertion. Missing records project to null (value) - a null
// before/after pair is how removals/additions replay.
export function projectFragment(doc: unknown, f: Fragment): { index?: number; lane?: FragmentLane; value: unknown } {
  switch (f.scope) {
    case "settings":
      return { value: canonicalClone(docOf(doc).settings ?? null) };
    case "metadata": {
      return { value: canonicalClone(docOf(doc).metadata ?? null) };
    }
    case "autoAppends":
      return { value: canonicalClone(docOf(doc).autoAppendedAssetIds ?? []) };
    case "scene": {
      const scenes = scenesOf(doc);
      const index = scenes.findIndex((s) => s?.id === f.sceneId);
      return index < 0 ? { value: null } : { index, value: canonicalClone(scenes[index]) };
    }
    case "markers": {
      const scene = sceneById(doc, f.sceneId);
      return { value: canonicalClone(scene?.bookmarks ?? []) };
    }
    case "track": {
      const found = findTrack(doc, f.sceneId, f.trackId);
      return found ? { index: found.index, lane: found.lane, value: canonicalClone(found.track) } : { value: null };
    }
    case "element": {
      const found = findElement(doc, f.sceneId, f.trackId, f.elementId);
      return found ? { index: found.index, value: canonicalClone(found.element) } : { value: null };
    }
    case "mediaBinding": {
      const list = mediaAssetsOf(doc);
      const index = list.findIndex((m) => m?.id === f.mediaId);
      return index < 0 ? { value: null } : { index, value: canonicalClone(list[index]) };
    }
    case "fontDeclaration": {
      const face = fontFace(doc, f.family, f.weight, f.style);
      const asset = fontAsset(face, f.contentId, f.subset);
      if (!face || !asset) return { value: null };
      return {
        value: canonicalClone({
          family: face.family,
          weight: face.weight,
          style: face.style,
          license: face.license ?? null,
          asset,
        }),
      };
    }
  }
}

// --- deterministic delta --------------------------------------------------------
// The coarsest scope whose subtree changed beyond the coalescing threshold
// owns the fragment; unchanged scopes contribute nothing.
// Reordering retained siblings is semantic even when their values are equal.
function commonOrderChanged(before: Record<string, unknown>[], after: Record<string, unknown>[]): boolean {
  const bIds = new Set(before.map((x) => x.id));
  const aIds = new Set(after.map((x) => x.id));
  return !canonEq(
    before.filter((x) => aIds.has(x.id)).map((x) => x.id),
    after.filter((x) => bIds.has(x.id)).map((x) => x.id),
  );
}

function trackOrderChanged(before: Scene, after: Scene): boolean {
  const b = trackLanes(before),
    a = trackLanes(after);
  const ids = new Set(b.map((x) => x.track.id).filter((id) => a.some((x) => x.track.id === id)));
  return (["main", "overlay", "audio"] as const).some(
    (lane) =>
      !canonEq(
        b.filter((x) => x.lane === lane && ids.has(x.track.id)).map((x) => x.track.id),
        a.filter((x) => x.lane === lane && ids.has(x.track.id)).map((x) => x.track.id),
      ),
  );
}

function diffTracks(before: Scene, after: Scene, sceneId: string, out: Fragment[]): void {
  const beforeTracks = trackLanes(before);
  const afterTracks = trackLanes(after);
  const beforeById = new Map(beforeTracks.map((t) => [t.track.id as string, t]));
  for (const a of afterTracks) {
    const id = a.track.id as string;
    const b = beforeById.get(id);
    beforeById.delete(id);
    if (!b) {
      out.push({ scope: "track", sceneId, trackId: id, lane: a.lane, index: a.index, value: canonicalClone(a.track) });
      continue;
    }

    if (canonEq(b.track, a.track)) continue;
    const bEls = Array.isArray(b.track.elements) ? (b.track.elements as Record<string, unknown>[]) : [];
    const aEls = Array.isArray(a.track.elements) ? (a.track.elements as Record<string, unknown>[]) : [];
    const bScalars = { ...b.track, elements: undefined };
    const aScalars = { ...a.track, elements: undefined };
    const bElById = new Map(bEls.map((e) => [e?.id as string, e]));
    const changedElements: Fragment[] = [];
    aEls.forEach((e, index) => {
      const eid = e?.id as string;
      const prev = bElById.get(eid);
      bElById.delete(eid);
      if (!prev || !canonEq(prev, e))
        changedElements.push({
          scope: "element",
          sceneId,
          trackId: id,
          elementId: eid,
          index,
          value: canonicalClone(e),
        });
    });
    for (const eid of bElById.keys())
      changedElements.push({ scope: "element", sceneId, trackId: id, elementId: eid, value: null });
    if (
      !canonEq(bScalars, aScalars) ||
      commonOrderChanged(bEls, aEls) ||
      changedElements.length > COALESCE_MAX_ELEMENT_FRAGMENTS
    ) {
      // Track scalar change or coalescing: one whole-track fragment.
      out.push({ scope: "track", sceneId, trackId: id, lane: a.lane, index: a.index, value: canonicalClone(a.track) });
    } else {
      out.push(...changedElements);
    }
  }

  // Removals carry the BEFORE lane+index so undo reinserts into the exact
  // lane and position (a missing audio track must not fall back to overlay).
  for (const [, b] of beforeById)
    out.push({ scope: "track", sceneId, trackId: b.track.id as string, lane: b.lane, index: b.index, value: null });
}

function diffScenes(before: unknown, after: unknown, out: Fragment[]): void {
  if (commonOrderChanged(scenesOf(before), scenesOf(after))) {
    // Every sibling is captured so replay can build a complete ordered
    // target prefix, including siblings whose numeric index stayed put.
    const afterIds = new Set(scenesOf(after).map((scene) => scene.id));
    scenesOf(after).forEach((scene, index) =>
      out.push({ scope: "scene", sceneId: scene.id as string, index, value: canonicalClone(scene) }),
    );
    for (const scene of scenesOf(before))
      if (!afterIds.has(scene.id)) out.push({ scope: "scene", sceneId: scene.id as string, value: null });
    return;
  }

  const beforeById = new Map(scenesOf(before).map((s, index) => [s?.id as string, { s, index }]));
  scenesOf(after).forEach((a, index) => {
    const id = a?.id as string;
    const b = beforeById.get(id);
    beforeById.delete(id);
    if (!b) {
      out.push({ scope: "scene", sceneId: id, index, value: canonicalClone(a) });
      return;
    }

    if (canonEq(stripAuditKeys(b.s, SCENE_AUDIT_KEYS), stripAuditKeys(a, SCENE_AUDIT_KEYS))) return;
    const bScalars = stripAuditKeys({ ...b.s, tracks: undefined, bookmarks: undefined }, SCENE_AUDIT_KEYS);
    const aScalars = stripAuditKeys({ ...a, tracks: undefined, bookmarks: undefined }, SCENE_AUDIT_KEYS);
    if (!canonEq(bScalars, aScalars) || trackOrderChanged(b.s, a)) {
      // Scene scalar or retained track lane/order change: whole-scene coalesce (covers tracks/markers too).
      out.push({ scope: "scene", sceneId: id, index, value: canonicalClone(a) });
      return;
    }

    if (!canonEq(b.s.tracks ?? null, a.tracks ?? null)) diffTracks(b.s, a, id, out);
    if (!canonEq(b.s.bookmarks ?? [], a.bookmarks ?? []))
      out.push({ scope: "markers", sceneId: id, value: canonicalClone(a.bookmarks ?? []) });
  });
  for (const [id] of beforeById) out.push({ scope: "scene", sceneId: id, value: null });
}

export function computeDocumentDelta(before: unknown, after: unknown): Fragment[] {
  const out: Fragment[] = [];
  const b = docOf(before),
    a = docOf(after);
  if (!canonEq(b.settings ?? null, a.settings ?? null))
    out.push({ scope: "settings", value: canonicalClone(a.settings ?? null) });
  // metadata scope = the metadata OBJECT. currentSceneId is view-only
  // navigation (excluded root); audit keys are compared stripped.
  if (
    !canonEq(stripAuditKeys(b.metadata ?? null, META_AUDIT_KEYS), stripAuditKeys(a.metadata ?? null, META_AUDIT_KEYS))
  ) {
    out.push({ scope: "metadata", value: canonicalClone(a.metadata ?? null) });
  }

  if (!canonEq(b.autoAppendedAssetIds ?? [], a.autoAppendedAssetIds ?? []))
    out.push({ scope: "autoAppends", value: canonicalClone(a.autoAppendedAssetIds ?? []) });
  const mediaOrderChanged = commonOrderChanged(mediaAssetsOf(before), mediaAssetsOf(after));
  const beforeMedia = new Map(mediaAssetsOf(before).map((m, i) => [m?.id as string, { m, i }]));
  mediaAssetsOf(after).forEach((m, index) => {
    const id = m?.id as string;
    const prev = beforeMedia.get(id);
    beforeMedia.delete(id);
    if (mediaOrderChanged || !prev || !canonEq(prev.m, m))
      out.push({ scope: "mediaBinding", mediaId: id, index, value: canonicalClone(m) });
  });
  for (const [id] of beforeMedia) out.push({ scope: "mediaBinding", mediaId: id, value: null });
  const beforeFonts = new Map<string, Record<string, unknown>>();
  for (const face of fontsOf(before)) {
    for (const asset of (Array.isArray(face.assets) ? face.assets : []) as Record<string, unknown>[]) {
      beforeFonts.set(fontAddrOf(face, asset), {
        family: face.family,
        weight: face.weight,
        style: face.style,
        license: face.license ?? null,
        asset,
      });
    }
  }

  for (const face of fontsOf(after)) {
    for (const asset of (Array.isArray(face.assets) ? face.assets : []) as Record<string, unknown>[]) {
      const key = fontAddrOf(face, asset);
      const prev = beforeFonts.get(key);
      beforeFonts.delete(key);
      const value = canonicalClone({
        family: face.family,
        weight: face.weight,
        style: face.style,
        license: face.license ?? null,
        asset,
      });
      if (!prev || !canonEq(prev, value)) {
        out.push({
          scope: "fontDeclaration",
          family: face.family as string,
          weight: face.weight as number,
          style: face.style as string,
          contentId: asset.contentId as string,
          subset: (asset.subset || asset.unicodeRange || "full") as string,
          value,
        });
      }
    }
  }

  for (const [, prev] of beforeFonts) {
    const p = prev as { family: string; weight: number; style: string; asset: Record<string, unknown> };
    out.push({
      scope: "fontDeclaration",
      family: p.family,
      weight: p.weight,
      style: p.style,
      contentId: p.asset.contentId as string,
      subset: (p.asset.subset || p.asset.unicodeRange || "full") as string,
      value: null,
    });
  }

  diffScenes(before, after, out);
  return out;
}

// --- coverage verification ------------------------------------------------------
// Supplied client afterFragments must exactly cover the server's computed
// delta against the client-predictable candidate: every computed address is
// covered by exactly one supplied fragment (ancestor coalescing allowed),
// every supplied fragment covers at least one computed address, and every
// supplied value equals the projection of the CANDIDATE at its address.
export function verifyFragmentCoverage(
  supplied: Fragment[],
  candidate: unknown,
  computedDelta: Fragment[],
): string | null {
  for (const s of supplied) {
    const projected = projectFragment(candidate, s);
    if (!canonEq(s.value === undefined ? null : s.value, projected.value)) {
      return `fragment value mismatch at ${addressKey(s)}: not the canonical candidate state`;
    }

    if (!computedDelta.some((c) => addressKey(c) === addressKey(s) || isAncestor(s, c))) {
      return `stray fragment at ${addressKey(s)}: covers no actual change`;
    }
  }

  for (const c of computedDelta) {
    if (!supplied.some((s) => addressKey(s) === addressKey(c) || isAncestor(s, c))) {
      return `uncovered change at ${addressKey(c)}: supplied fragments do not match the actual delta`;
    }
  }

  return null;
}

// --- stored record derivation ----------------------------------------------------
// Union of supplied addresses and the FINAL delta addresses (normalization
// extras), ancestors winning over descendants; before/after projections come
// from the locked current document and the exact persisted document.
export function deriveStoredFragments(
  beforeDoc: unknown,
  finalDoc: unknown,
  supplied: Fragment[],
  finalDelta: Fragment[],
): { before: Fragment[]; after: Fragment[] } {
  const addresses: Fragment[] = [];
  const covered = (f: Fragment) => addresses.some((a) => addressKey(a) === addressKey(f) || isAncestor(a, f));
  for (const s of supplied) if (!covered(s)) addresses.push({ ...s, value: undefined as unknown });
  for (const d of finalDelta) if (!covered(d)) addresses.push({ ...d, value: undefined as unknown });
  const build = (doc: unknown): Fragment[] =>
    addresses.map((a) => {
      const p = projectFragment(doc, a);
      const out = { ...a, value: p.value } as Fragment;
      if (p.index !== undefined) (out as { index?: number }).index = p.index;
      if (p.lane !== undefined) (out as { lane?: FragmentLane }).lane = p.lane;
      return out;
    });
  return { before: build(beforeDoc), after: build(finalDoc) };
}

export function fragmentsAllEqual(before: Fragment[], after: Fragment[]): boolean {
  if (before.length !== after.length) return false;
  return before.every((b, i) => canonEq(b.value ?? null, after[i].value ?? null));
}

// --- fragment application (undo/redo replay) --------------------------------------
function replaceOrInsert<T extends Record<string, unknown>>(
  list: T[],
  id: unknown,
  index: number | undefined,
  value: T,
): T[] {
  const at = list.findIndex((x) => x?.id === id);
  if (at >= 0 && index === undefined) return list.map((x, i) => (i === at ? value : x));
  const next = at >= 0 ? list.filter((_, i) => i !== at) : [...list];
  next.splice(Math.min(index ?? next.length, next.length), 0, value);
  return next;
}

function setTrack(
  scene: Scene,
  trackId: string,
  lane: FragmentLane | undefined,
  index: number | undefined,
  value: Record<string, unknown> | null,
): Scene {
  const t = (scene.tracks ?? {}) as {
    main?: Record<string, unknown>;
    overlay?: Record<string, unknown>[];
    audio?: Record<string, unknown>[];
  };
  const resolvedLane =
    lane ??
    (t.main?.id === trackId
      ? "main"
      : (t.overlay ?? []).some((x) => x?.id === trackId)
        ? "overlay"
        : (t.audio ?? []).some((x) => x?.id === trackId)
          ? "audio"
          : "overlay");
  if (resolvedLane === "main") {
    if (value === null) throw new Error("cannot remove the main track");
    return { ...scene, tracks: { ...t, main: value } };
  }

  const arr = [...(resolvedLane === "overlay" ? (t.overlay ?? []) : (t.audio ?? []))];
  const next = value === null ? arr.filter((x) => x?.id !== trackId) : replaceOrInsert(arr, trackId, index, value);
  return { ...scene, tracks: { ...t, [resolvedLane]: next } };
}

export function applyFragment(doc: unknown, f: Fragment): unknown {
  const d = canonicalClone(docOf(doc));
  switch (f.scope) {
    case "settings":
      d.settings = f.value;
      return d;
    case "metadata": {
      // Navigation state (currentSceneId) is never touched by replay.
      if (f.value === null) delete d.metadata;
      else d.metadata = f.value;
      return d;
    }
    case "autoAppends":
      d.autoAppendedAssetIds = f.value ?? [];
      return d;
    case "scene": {
      const scenes = scenesOf(d);
      if (f.value === null) {
        d.scenes = scenes.filter((s) => s?.id !== f.sceneId);
        return d;
      }

      d.scenes = replaceOrInsert(scenes, f.sceneId, f.index, f.value as Scene);
      return d;
    }
    case "markers": {
      d.scenes = scenesOf(d).map((s) => (s?.id === f.sceneId ? { ...s, bookmarks: f.value ?? [] } : s));
      return d;
    }
    case "track": {
      d.scenes = scenesOf(d).map((s) =>
        s?.id === f.sceneId
          ? setTrack(s, f.trackId, f.lane, f.index, (f.value ?? null) as Record<string, unknown> | null)
          : s,
      );
      return d;
    }
    case "element": {
      d.scenes = scenesOf(d).map((s) => {
        if (s?.id !== f.sceneId) return s;
        const found = trackLanes(s).find((t) => t.track.id === f.trackId);
        if (!found) return s;
        const els = Array.isArray(found.track.elements) ? [...(found.track.elements as Record<string, unknown>[])] : [];
        const next =
          f.value === null
            ? els.filter((e) => e?.id !== f.elementId)
            : replaceOrInsert(els, f.elementId, f.index, f.value as Record<string, unknown>);
        return setTrack(s, f.trackId, found.lane, found.index, { ...found.track, elements: next });
      });
      return d;
    }
    case "mediaBinding": {
      const list = mediaAssetsOf(d);
      d.mediaAssets =
        f.value === null
          ? list.filter((m) => m?.id !== f.mediaId)
          : replaceOrInsert(list, f.mediaId, f.index, f.value as Record<string, unknown>);
      return d;
    }
    case "fontDeclaration": {
      const v = f.value as {
        family: string;
        weight: number;
        style: string;
        license?: unknown;
        asset: Record<string, unknown>;
      } | null;
      let faces = fontsOf(d);
      if (v === null) {
        faces = faces
          .map((face) =>
            face.family === f.family && face.weight === f.weight && face.style === f.style
              ? {
                  ...face,
                  assets: (Array.isArray(face.assets) ? face.assets : []).filter(
                    (a) => !(a?.contentId === f.contentId && (a.subset || a.unicodeRange || "full") === f.subset),
                  ),
                }
              : face,
          )
          .filter((face) => Array.isArray(face.assets) && face.assets.length > 0);
      } else {
        const existing = fontFace(d, f.family, f.weight, f.style);
        if (!existing) {
          faces = [
            ...faces,
            {
              family: v.family,
              weight: v.weight,
              style: v.style,
              ...(v.license != null ? { license: v.license } : {}),
              assets: [v.asset],
            },
          ];
        } else {
          faces = faces.map((face) => {
            if (face !== existing) return face;
            const assets = (Array.isArray(face.assets) ? face.assets : []) as Record<string, unknown>[];
            const at = assets.findIndex(
              (a) => a?.contentId === f.contentId && (a.subset || a.unicodeRange || "full") === f.subset,
            );
            return {
              ...face,
              ...(v.license != null ? { license: v.license } : {}),
              assets: at >= 0 ? assets.map((a, i) => (i === at ? v.asset : a)) : [...assets, v.asset],
            };
          });
        }
      }

      d.fonts = faces;
      return d;
    }
  }
}

export function applyFragments(doc: unknown, fragments: Fragment[]): unknown {
  let out = doc;
  // Delete absent targets first. Then place present targets in ascending
  // target-index order; before and after records may enumerate addresses in
  // different orders, so input order is never used as replay positioning.
  const ordered = [...fragments].sort((a, b) => {
    const removed = Number(b.value === null) - Number(a.value === null);
    if (removed) return removed;
    const ai = "index" in a && a.index !== undefined ? a.index : Number.MAX_SAFE_INTEGER;
    const bi = "index" in b && b.index !== undefined ? b.index : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
  for (const f of ordered) out = applyFragment(out, f);
  return out;
}

// --- hashes, digests, byte accounting ----------------------------------------------
export function recordBytes(parts: {
  before: Fragment[];
  after: Fragment[];
  label: string;
  kind: string;
  group: string;
  actionId: string;
  requestDigest: string;
}): number {
  return jsonBytes(parts);
}

// --- ops-derived action metadata (server-derived when caller sends no envelope) -----
const OP_PREFIX_TO_KIND: Record<string, string> = {
  clip: "edit",
  timeline: "edit",
  track: "edit",
  keyframe: "edit",
  scene: "scene",
  media: "media",
  project: "settings",
  text: "text",
  subtitle: "subtitle",
  effect: "effect",
  filter: "effect",
  mask: "mask",
  transition: "edit",
};

export function deriveActionFromOps(ops: readonly { op: string }[]): { kind: string; label: string } {
  if (ops.length === 0) return { kind: "edit", label: "save" };
  const kinds = new Set(ops.map((op) => OP_PREFIX_TO_KIND[op.op.split(".")[0]] ?? "edit"));
  const kind = kinds.size === 1 ? [...kinds][0] : "batch";
  const label = ops.length === 1 ? ops[0].op : `${ops[0].op} +${ops.length - 1}`;
  return { kind, label: label.slice(0, 120) };
}

// MCP-side canvas placement: footprints that ESTIMATE the web editor's
// studio-node renderer, and a collision-checked layered arrangement.
//
// Why this exists: the stored graph carries positions only, never dimensions
// (types.ts StudioNode), and the web node height is DYNAMIC (prompt textarea
// grows with content, media areas differ per kind). An MCP client that picks
// coordinates without the renderer's sizing rules produces overlapping nodes
// (user report 2026-11-14). Every constant below is taken from the renderer
// source of truth, not guessed:
//   web/src/style.css        (.anode, .anode-body, .anode-prompt, .anode-history,
//                             .anode-output-text, .run-btn, .asset-preview)
//   web/src/editor/editor-theme.css (.anode.kind-image/.kind-video preview rules)
//   web/src/editor/nodes.tsx (section structure, previewAspectVars aspect priority)
//   web/src/editor/node-definition.ts (wide kinds: media "video" and image-diff)
//
// Where the renderer is state-dependent in a way the server cannot observe
// (e.g. a retained output's verified pixel aspect, actual history length,
// font glyph metrics), the footprint uses the renderer's documented fallback
// plus slack. Footprints are ESTIMATES with a safety margin, NOT proven upper
// bounds: state the server cannot observe can make a real node taller, so
// arrangement and collision checks are only as exact as these estimates.
// Positions are the ONLY thing this module computes - prompts, models,
// settings, edges and outputs are never touched, so output identity (graph.ts nodeSemanticHash:
// "Layout and labels never affect output identity") is unaffected.
import type { StudioGraph, StudioNode } from "../types.js";

// ---- Renderer-verified constants (see header) ----
const NODE_WIDTH = 340;                 // .anode{width:340px}
const NODE_WIDTH_WIDE = 560;            // .anode.wide{width:560px} (video/preview/image-diff)
const SECTION_GAP = 6;                  // .anode{display:flex;flex-direction:column;gap:6px}
const LABEL_H = 15;                     // .anode-label font 10px/1.5
const HISTORY_H = 38;                   // .anode-history: 30px items + 4px*2 padding
const CARD_BORDER_Y = 2;                // .anode-card 1px top + 1px bottom
const BODY_PAD_Y = 20;                  // .anode-body{padding:10px 12px}
const BODY_GAP = 8;                     // .anode-body{gap:8px}
const RUN_ROW_H = 34;                   // .run-btn min-height 24 desktop / 34 coarse - upper bound
const PROMPT_MIN_H = 38;                // .anode-prompt{min-height:38px}
const PROMPT_MAX_H = 300;               // .anode-prompt-scroll{max-height:min(300px,45vh)}
const PROMPT_LINE_H = 19;               // 13px font, ~1.45 line box (upper bound)
const CHAR_W_LATIN = 7;                 // 13px sans average latin glyph advance (upper bound)
const CHAR_W_WIDE = 13;                 // full-width (Japanese) glyph at 13px
const MEDIA_IMAGE_H = 191;              // .anode.kind-image .anode-preview{height:191px}
const MEDIA_VIDEO_MAX_H = 340;          // vid-reserve/player max-height:min(340px,60dvh)
const MEDIA_VIDEO_CONTROLS_H = 35;      // reserved controls row (theme comment: 6+6+22+1)
const MEDIA_AUDIO_H = 80;               // compact preview: AudioPlayer/placeholder (upper bound)
const MEDIA_LLM_OUTPUT_H = 275;         // .anode-output-text max-height 220 + padding 14*2 = 248 from CSS; HIS real-editor measure (2026-11-14, retained output + 3 history) puts the actual section ~27px taller
const MEDIA_UPLOAD_EMPTY_H = 194;       // empty upload panel: .anode-preview{min-height:191px} (style.css:319) governs, not the inner content + border slack; HIS real-editor measure 2026-11-14: node total ~217px
const MEDIA_UPLOAD_MEDIA_H = 375;       // uploaded media worst case (portrait video player cap)
const MEDIA_IMAGE_DIFF_H = 340;         // client-only comparison panel (upper bound)
const STRIP_ROW_H = 36;                 // .anode-strip one control row (26-32px) + slack
const STRIP_PAD_Y = 10;                 // .anode-strip{padding:5px 10px}
const STRIP_MODEL_SELECT_W = 180;       // .anode-strip .node-model-select{max-width:180px}
const STRIP_MORE_W = 26;                // .anode-strip .icon-btn (more menu)
const STRIP_PARAM_W = 120;              // one inline param control (label + input, upper bound)

export const ARRANGE_COL_GAP = 80;      // horizontal gap between depth columns
export const ARRANGE_ROW_GAP = 40;      // vertical gap between stacked nodes

const WIDE_KINDS = new Set(["video", "preview", "image-diff"]); // node-definition.ts: media "video" -> wide; image-diff overrides wide
const NO_STRIP_KINDS = new Set(["text", "upload", "image-diff"]); // nodes.tsx: NodeConfigStrip omitted for these
const NO_HISTORY_KINDS = new Set(["text", "upload"]);             // nodes.tsx: HistoryStrip omitted for these

export type LayoutModelInfo = { parameters?: Record<string, unknown> } | null | undefined;
type ModelLookup = (modelId: string) => LayoutModelInfo;

// nodes.tsx previewAspectVars: configured aspect-ratio setting ("16:9"/"9:16"
// or "16x9"), else 16:9. Non-numeric values ("adaptive"/"auto") fall through.
function parseAspect(raw: unknown): { w: number; h: number } | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*[:x×\/]\s*(\d+(?:\.\d+)?)$/i);
  if (!m) return null;
  const w = Number(m[1]), h = Number(m[2]);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

// Prompt textarea height: field-sizing content, min 38, scroll-capped at 300.
// Line count is an UPPER bound: every CJK/full-width char costs a full 13px
// advance, so mixed text never wraps later than this estimate.
function promptHeight(prompt: string | undefined, nodeWidth: number): number {
  if (!prompt) return PROMPT_MIN_H;
  const innerWidth = nodeWidth - 24 - 12; // body padding 12*2, scrollbar allowance
  let lines = 0;
  for (const segment of prompt.split("\n")) {
    let width = 0;
    for (const ch of segment) width += (ch.codePointAt(0) ?? 0) > 0x2e7f ? CHAR_W_WIDE : CHAR_W_LATIN;
    lines += Math.max(1, Math.ceil(width / innerWidth));
  }
  return Math.min(PROMPT_MAX_H, Math.max(PROMPT_MIN_H, lines * PROMPT_LINE_H + 4));
}

function mediaHeight(node: StudioNode): number {
  const kind = node.data.kind;
  switch (kind) {
    case "image": return MEDIA_IMAGE_H;
    case "video":
    case "preview": {
      const aspect = parseAspect(node.data.parameters?.aspectRatio ?? node.data.parameters?.aspect) ?? { w: 16, h: 9 };
      return Math.min(MEDIA_VIDEO_MAX_H, (NODE_WIDTH_WIDE * aspect.h) / aspect.w) + MEDIA_VIDEO_CONTROLS_H;
    }
    case "voice": case "sfx": case "bgm": return MEDIA_AUDIO_H;
    // Unconditional reservation: graph validation strips the runtime output
    // carriers (outputText/outputUrl/outputRun) on save and the editor
    // rehydrates them separately (HIS integration finding 2026-11-14), so a
    // saved graph cannot say whether a retained output panel renders - and an
    // unpinned retained output renders one anyway. Always reserving the panel
    // keeps placement conservative and node geometry stable across runs.
    case "llm": return MEDIA_LLM_OUTPUT_H;
    case "upload": return node.data.assetId ? MEDIA_UPLOAD_MEDIA_H : MEDIA_UPLOAD_EMPTY_H;
    case "image-diff": return MEDIA_IMAGE_DIFF_H;
    case "text": return 0;
    default: return MEDIA_IMAGE_H; // unknown legacy kinds render as a model node; stay conservative
  }
}

// Config strip rows: model select + inline param controls wrap at the card
// width; a grouped ("advanced") param set adds its own toggle row. Upper bound.
function stripHeight(node: StudioNode, model: LayoutModelInfo): number {
  if (NO_STRIP_KINDS.has(node.data.kind)) return 0;
  const params = model?.parameters ?? {};
  const keys = Object.keys(params);
  const grouped = keys.some((k) => {
    const spec = (params as Record<string, { group?: unknown }>)[k];
    return spec && typeof spec === "object" && typeof spec.group === "string" && spec.group.length > 0;
  });
  const innerWidth = (WIDE_KINDS.has(node.data.kind) ? NODE_WIDTH_WIDE : NODE_WIDTH) - 20;
  const inlineWidth = STRIP_MODEL_SELECT_W + STRIP_MORE_W + keys.length * STRIP_PARAM_W;
  const rows = Math.max(1, Math.ceil(inlineWidth / innerWidth)) + (grouped ? 1 : 0);
  return STRIP_PAD_Y + rows * STRIP_ROW_H;
}

export type NodeFootprint = { width: number; height: number };

// The estimated rendered outer box of one node, from the renderer's rules
// plus margin (see header: an estimate, not a measurement).
export function nodeFootprint(node: StudioNode, model: LayoutModelInfo): NodeFootprint {
  const kind = node.data.kind;
  const width = WIDE_KINDS.has(kind) ? NODE_WIDTH_WIDE : NODE_WIDTH;
  const sections: number[] = [LABEL_H];
  if (!NO_HISTORY_KINDS.has(kind)) sections.push(HISTORY_H); // strip renders for every executable model node
  const body = kind === "upload"
    ? 0 // upload body renders empty (:empty{display:none})
    : BODY_PAD_Y + promptHeight(kind === "image-diff" ? undefined : node.data.prompt, width) + BODY_GAP + RUN_ROW_H;
  sections.push(CARD_BORDER_Y + mediaHeight(node) + body);
  const strip = stripHeight(node, model);
  if (strip) sections.push(strip);
  return { width, height: sections.reduce((a, b) => a + b, 0) + SECTION_GAP * (sections.length - 1) };
}

// Longest-path depth per node (graph is validated acyclic on save).
function depthById(graph: StudioGraph): Map<string, number> {
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const memo = new Map<string, number>();
  const visit = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const ups = incoming.get(id) ?? [];
    const d = ups.length ? 1 + Math.max(...ups.map(visit)) : 0;
    memo.set(id, d);
    return d;
  };
  for (const n of graph.nodes) visit(n.id);
  return memo;
}

export type Arrangement = Map<string, { x: number; y: number }>;

// Advisory collision check for explicit client positions: id pairs whose
// ESTIMATED footprints intersect. Estimates can be off (see header), so this
// is a warning signal for the client, not a guarantee.
export function findOverlaps(graph: StudioGraph, lookup: ModelLookup): Array<{ a: string; b: string }> {
  const rs = graph.nodes.map((n) => {
    const f = nodeFootprint(n, lookup(String((n.data as Record<string, unknown> | undefined)?.modelId ?? "")));
    return { id: n.id, x: n.position.x, y: n.position.y, w: f.width, h: f.height };
  });
  const out: Array<{ a: string; b: string }> = [];
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
    const a = rs[i], b = rs[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.push({ a: a.id, b: b.id });
  }
  return out;
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Layered left-to-right arrangement: columns are connection depth, rows stack
// each column by current reading order, sized by estimated node footprints.
// Deterministic: ties break on node id. Nodes NOT in nodeIds keep their exact
// positions; the arranged block is shifted right until it clears them.
export function arrangeGraph(graph: StudioGraph, lookup: ModelLookup, nodeIds?: string[]): Arrangement {
  const moving = graph.nodes.filter((n) => !nodeIds || nodeIds.includes(n.id));
  const fixed = graph.nodes.filter((n) => nodeIds && !nodeIds.includes(n.id));
  const depths = depthById(graph);
  const footprintOf = (n: StudioNode) => nodeFootprint(n, n.data.modelId ? lookup(n.data.modelId) : undefined);

  const byDepth = new Map<number, StudioNode[]>();
  for (const n of moving) {
    const d = depths.get(n.id) ?? 0;
    byDepth.set(d, [...(byDepth.get(d) ?? []), n]);
  }
  const columns = [...byDepth.keys()].sort((a, b) => a - b);

  const result: Arrangement = new Map();
  let x = 0;
  for (const d of columns) {
    const nodes = byDepth.get(d)!.sort((a, b) => a.position.y - b.position.y || a.id.localeCompare(b.id));
    const colWidth = Math.max(...nodes.map((n) => footprintOf(n).width));
    let y = 0;
    for (const n of nodes) {
      result.set(n.id, { x, y });
      y += footprintOf(n).height + ARRANGE_ROW_GAP;
    }
    x += colWidth + ARRANGE_COL_GAP;
  }

  // Preserve the block's current visual anchor (min x/y of the moving set),
  // then shift right past any fixed-node collisions.
  if (moving.length) {
    const anchorX = Math.min(...moving.map((n) => n.position.x));
    const anchorY = Math.min(...moving.map((n) => n.position.y));
    const fixedRects = fixed.map((n) => { const f = footprintOf(n); return { x: n.position.x, y: n.position.y, w: f.width, h: f.height }; });
    let dx = anchorX;
    for (let guard = 0; guard <= fixedRects.length; guard++) {
      const block = movingRects(result, moving, footprintOf, dx, anchorY);
      const hit = fixedRects.find((r) => block.some((b) => overlaps(b, r)));
      if (!hit) break;
      dx = hit.x + hit.w + ARRANGE_COL_GAP;
    }
    for (const [id, p] of result) result.set(id, { x: p.x + dx, y: p.y + anchorY });
  }
  return result;
}

function movingRects(result: Arrangement, moving: StudioNode[], footprintOf: (n: StudioNode) => NodeFootprint, dx: number, dy: number) {
  return moving.map((n) => { const p = result.get(n.id)!; const f = footprintOf(n); return { x: p.x + dx, y: p.y + dy, w: f.width, h: f.height }; });
}

// Fill in add_node ops that omit a position with a computed free spot,
// sequentially, so several position-less adds in one batch also avoid each
// other. Explicit client positions are returned untouched. The shared
// applyOperations contract (concrete position required) is preserved.
export function fillMissingPositions<T extends { op: string; node?: { id?: string; type?: string; position?: { x: number; y: number }; data?: Record<string, unknown> } }>(
  graph: StudioGraph, ops: T[], lookup: ModelLookup,
): T[] {
  if (!ops.some((o) => o.op === "add_node" && o.node?.position === undefined)) return ops;
  const working: StudioNode[] = [...graph.nodes];
  const footprints: NodeFootprint[] = working.map((n) => nodeFootprint(n, n.data.modelId ? lookup(n.data.modelId) : undefined));
  const draftOf = (o: T): StudioNode => ({
    id: o.node?.id ?? "(pending)",
    type: o.node?.type ?? "studioNode",
    position: o.node?.position ?? { x: 0, y: 0 },
    data: { label: "", ...(o.node?.data ?? {}) },
  } as StudioNode);
  // Pass 1: explicitly placed adds are fixed obstacles for the filled ones,
  // regardless of op order inside the batch.
  for (const o of ops) {
    if (o.op !== "add_node" || !o.node || o.node.position === undefined) continue;
    const draft = draftOf(o);
    working.push(draft);
    footprints.push(nodeFootprint(draft, draft.data.modelId ? lookup(draft.data.modelId) : undefined));
  }
  // Pass 2: fill each missing position against everything placed so far.
  return ops.map((o) => {
    if (o.op !== "add_node" || !o.node || o.node.position !== undefined) return o;
    const draft = draftOf(o);
    const position = findFreePosition(working, footprints);
    working.push({ ...draft, position });
    footprints.push(nodeFootprint(draft, draft.data.modelId ? lookup(draft.data.modelId) : undefined));
    return { ...o, node: { ...o.node, position } };
  });
}

// A free, non-overlapping spot for one new node: the top of a fresh column to
// the right of everything currently placed (including nodes added earlier in
// the same batch). Empty canvas places at the origin.
export function findFreePosition(placed: { position: { x: number; y: number } }[], footprints: NodeFootprint[]): { x: number; y: number } {
  if (!placed.length) return { x: 0, y: 0 };
  let right = -Infinity;
  placed.forEach((p, i) => { right = Math.max(right, p.position.x + (footprints[i]?.width ?? NODE_WIDTH)); });
  const x = right + ARRANGE_COL_GAP;
  let y = Infinity;
  placed.forEach((p, i) => { if (p.position.x + (footprints[i]?.width ?? NODE_WIDTH) === right) y = Math.min(y, p.position.y); });
  return { x, y: Number.isFinite(y) ? y : 0 };
}

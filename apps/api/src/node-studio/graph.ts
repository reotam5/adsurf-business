// Workflow graph validation and traversal. React Flow shape:
// Node {id,type,position,data{label,kind,modelId?,prompt?,parameters?,assetId?}},
// Edge {id,source,target,sourceHandle?,targetHandle?}.
import { parsePromptReferences, hasPromptReferences } from "./reference-mentions.js";
import { createHash } from "node:crypto";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";
import { nodeTypeDef, normalizeNode, studioModel } from "./catalog.js";

const MAX_NODES = 500;
const MAX_EDGES = 2000;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const short = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

// Validates the full graph on save. Unknown node kinds/models are rejected so a
// saved graph can never reference something the server cannot reason about.
export function validateGraph(input: unknown): StudioGraph {
  if (!isPlainObject(input) || !Array.isArray(input.nodes) || !Array.isArray(input.edges)) {
    throw new StudioError(400, "invalid_graph", "グラフの形式が不正です（nodes/edges が必要です）。");
  }
  if (input.nodes.length > MAX_NODES || input.edges.length > MAX_EDGES) {
    throw new StudioError(400, "invalid_graph", `ノードは${MAX_NODES}個、接続は${MAX_EDGES}個までです。`);
  }
  const nodeIds = new Set<string>();
  const nodes: StudioNode[] = input.nodes.map((raw: any, i: number) => {
    if (!isPlainObject(raw) || !short(raw.id, 100) || !raw.id) throw new StudioError(400, "invalid_graph", `ノード${i + 1}のIDが不正です。`);
    if (nodeIds.has(raw.id)) throw new StudioError(400, "invalid_graph", `ノードIDが重複しています: ${raw.id}`);
    nodeIds.add(raw.id);
    if (!isPlainObject(raw.position) || !isFiniteNumber(raw.position.x) || !isFiniteNumber(raw.position.y)) {
      throw new StudioError(400, "invalid_graph", `ノード ${raw.id} の位置が不正です。`);
    }
    const data = isPlainObject(raw.data) ? raw.data : {};
    const kind = String(data.kind ?? "");
    if (!nodeTypeDef(kind)) throw new StudioError(400, "invalid_graph", `未対応のノード種別です: ${kind || "(未設定)"}`);
    if (data.label !== undefined && !short(data.label, 200)) throw new StudioError(400, "invalid_graph", `ノード ${raw.id} のラベルが長すぎます。`);
    if (data.prompt !== undefined && !short(data.prompt, 20480)) throw new StudioError(400, "invalid_graph", `ノード ${raw.id} のプロンプトが長すぎます。`);
    if (data.parameters !== undefined && !isPlainObject(data.parameters)) throw new StudioError(400, "invalid_graph", `ノード ${raw.id} のパラメータが不正です。`);
    if (data.assetId !== undefined && !short(data.assetId, 100)) throw new StudioError(400, "invalid_graph", `ノード ${raw.id} のアセットIDが不正です。`);
    if (data.modelId !== undefined) {
      const model = studioModel(String(data.modelId));
      if (!model || model.kind !== kind) throw new StudioError(400, "invalid_graph", `ノード ${raw.id} のモデルが種別 ${kind} に対応していません: ${String(data.modelId)}`);
    }
    return {
      id: String(raw.id),
      type: short(raw.type, 50) ? String(raw.type) : "studioNode",
      position: { x: raw.position.x, y: raw.position.y },
      data: {
        label: String(data.label ?? ""),
        kind,
        ...(data.modelId !== undefined ? { modelId: String(data.modelId) } : {}),
        ...(data.prompt !== undefined ? { prompt: String(data.prompt) } : {}),
        ...(data.promptReferences !== undefined ? {promptReferences: (()=>{try{return parsePromptReferences(data.promptReferences,String(data.prompt??""));}catch{throw new StudioError(400,"invalid_mentions","参照プロンプトの形式が不正です。");}})()} : {}),
        ...(data.parameters !== undefined ? { parameters: data.parameters as Record<string, unknown> } : {}),
        ...(data.assetId !== undefined ? { assetId: String(data.assetId) } : {}),
        // HIS: the generation-history pin survives saves; validated like assetId.
        ...(short(data.selectedRunId, 100) ? { selectedRunId: String(data.selectedRunId) } : {}),
      },
    };
  });
  const edgeIds = new Set<string>();
  const edges = input.edges.map((raw: any, i: number) => {
    if (!isPlainObject(raw) || !short(raw.id, 100) || !short(raw.source, 100) || !short(raw.target, 100)) throw new StudioError(400, "invalid_graph", `接続${i + 1}のフィールドが不正です。`);
    if (edgeIds.has(raw.id)) throw new StudioError(400, "invalid_graph", `接続IDが重複しています: ${raw.id}`);
    edgeIds.add(raw.id);
    if (!nodeIds.has(raw.source) || !nodeIds.has(raw.target)) throw new StudioError(400, "invalid_graph", `接続 ${raw.id} の端点が存在しません。`);
    if (raw.source === raw.target) throw new StudioError(400, "invalid_graph", `接続 ${raw.id} は自分自身に接続しています。`);
    return {
      id: String(raw.id), source: String(raw.source), target: String(raw.target),
      ...(short(raw.sourceHandle, 100) ? { sourceHandle: String(raw.sourceHandle) } : {}),
      ...(short(raw.targetHandle, 100) ? { targetHandle: String(raw.targetHandle) } : {}),
    };
  });
  const graph: StudioGraph = { nodes, edges };

  // Capability handles (contract v1): the parser PRESERVES all role bindings
  // verbatim. A model switch can make a previously valid binding invalid -
  // that must NOT fail the save: edges are retained and marked visibly
  // invalid by the UI, and resolveRoleBoundAssets fails closed at RUN time.
  // Only a structurally malformed sourceHandle (not a wire type) is rejected.
  const WIRE_TYPES: readonly string[] = ["image", "video", "audio", "text"];
  for (const e of edges) {
    if (e.sourceHandle !== undefined && !WIRE_TYPES.includes(e.sourceHandle))
      throw new StudioError(400, "invalid_graph", `不正なsourceHandleです: ${e.sourceHandle}`);
  }
  const cycle = findCycle(graph);
  if (cycle) throw new StudioError(400, "graph_cycle", `ノード接続が循環しています（${cycle}）。上流から下流への一方向にしてください。`);
  return graph;
}

function findCycle(graph: StudioGraph): string | null {
  const downstream = new Map<string, string[]>();
  for (const e of graph.edges) downstream.set(e.source, [...(downstream.get(e.source) ?? []), e.target]);
  const state = new Map<string, number>(); // 0 unvisited, 1 in stack, 2 done
  const visit = (id: string): string | null => {
    const s = state.get(id) ?? 0;
    if (s === 1) return id;
    if (s === 2) return null;
    state.set(id, 1);
    for (const next of downstream.get(id) ?? []) { const hit = visit(next); if (hit) return hit; }
    state.set(id, 2);
    return null;
  };
  for (const n of graph.nodes) { const hit = visit(n.id); if (hit) return hit; }
  return null;
}

// All nodes downstream of nodeId (exclusive), for non-destructive re-run staleness.
export function downstreamNodeIds(graph: StudioGraph, nodeId: string): string[] {
  const downstream = new Map<string, string[]>();
  for (const e of graph.edges) downstream.set(e.source, [...(downstream.get(e.source) ?? []), e.target]);
  const seen = new Set<string>();
  const queue = [...(downstream.get(nodeId) ?? [])];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(downstream.get(id) ?? []));
  }
  return [...seen];
}

// Direct upstream node ids (sources of edges into nodeId).
export function upstreamNodeIds(graph: StudioGraph, nodeId: string): string[] {
  return graph.edges.filter((e) => e.target === nodeId).map((e) => e.source);
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function parametersHash(parts: unknown): string {
  return createHash("sha256").update(stableStringify(parts)).digest("hex");
}

// Durable output identity v2. Hash ancestor semantics bottom-up so a change
// to any upstream input invalidates text outputs as well as media. Ordered
// edge bindings are preserved. Layout and labels never affect output identity.
export function nodeSemanticHash(graph: StudioGraph, node: StudioNode): string {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const memo = new Map<string, string>();
  const visiting = new Set<string>();
  const visit = (n: StudioNode): string => {
    const cached = memo.get(n.id);
    if (cached) return cached;
    if (visiting.has(n.id)) throw new StudioError(400, "graph_cycle", "ノード接続が循環しています。");
    visiting.add(n.id);
    const norm = normalizeNode(n);
    const incoming = graph.edges.filter((e) => e.target === n.id).map((e) => {
      const source = byId.get(e.source);
      return [e.source, e.sourceHandle ?? null, e.targetHandle ?? null, source ? visit(source) : null];
    });
    const hash = parametersHash({ identityVersion: hasPromptReferences(norm.data.promptReferences)?3:2,
      ...(hasPromptReferences(norm.data.promptReferences)?{promptReferences:norm.data.promptReferences}:{}), kind: norm.data.kind,
      modelId: norm.data.modelId ?? null, prompt: norm.data.prompt ?? "",
      parameters: norm.data.parameters ?? {}, assetId: norm.data.assetId ?? null, incoming });
    visiting.delete(n.id);
    memo.set(n.id, hash);
    return hash;
  };
  return visit(node);
}

// Include removed ids: invalidation must survive deletion followed by a later
// identical re-add. Additions also invalidate any historical same-id runs.
export function changedNodeIds(oldGraph: StudioGraph, newGraph: StudioGraph): string[] {
  const oldById = new Map(oldGraph.nodes.map((n) => [n.id, n]));
  const newById = new Map(newGraph.nodes.map((n) => [n.id, n]));
  const changed = new Set<string>();
  for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
    const before = oldById.get(id), after = newById.get(id);
    if (!before || !after || nodeSemanticHash(oldGraph, before) !== nodeSemanticHash(newGraph, after)) changed.add(id);
  }
  return [...changed];
}

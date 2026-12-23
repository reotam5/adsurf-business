// Atomic canvas operations over a workflow graph. Shared semantics, not an
// MCP-only path: ops produce a full replacement graph which is then saved
// through the ordinary save flow (see app/workflows.ts applyGraphOperations),
// so optimistic versioning, graph validation and output-history rules stay
// exactly those of save_workflow. Op-level errors here are about APPLYING the
// op (missing node, duplicate id, ambiguous edge); structural validity of the
// resulting graph (known kinds/models, wire-type handles, cycles) is decided
// by validateGraph on save, never re-decided here.
import { randomUUID } from "node:crypto";
import { StudioError, type StudioGraph, type StudioNode, type StudioEdge } from "./types.js";

export type GraphOperation =
  | { op: "add_node"; node: { id?: unknown; type?: unknown; position?: unknown; data?: unknown } }
  | { op: "move_node"; nodeId: unknown; position: unknown }
  | { op: "remove_node"; nodeId: unknown }
  | {
      op: "add_edge";
      edge: { id?: unknown; source?: unknown; target?: unknown; sourceHandle?: unknown; targetHandle?: unknown };
    }
  | {
      op: "remove_edge";
      edgeId?: unknown;
      source?: unknown;
      target?: unknown;
      sourceHandle?: unknown;
      targetHandle?: unknown;
    }
  | { op: "update_node"; nodeId?: unknown; data?: unknown };

// update_node patchable fields, mirroring exactly what the web editor edits in
// place: label, prompt, parameters. Each present field REPLACES the stored
// value wholesale (the editor only ever replaces node.data via a full save;
// no merge or null-delete semantics exist there, so none are invented here).
// undefined leaves a field unchanged; null is rejected. kind/modelId/assetId
// and the output pins (selectedRunId/selectedAssetId) are deliberately NOT
// patchable here: model/kind changes and pin moves go through save_workflow,
// where port revalidation and output-history handling live.
const UPDATE_NODE_FIELDS = new Set(["label", "prompt", "parameters"]);

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function bad(msg: string): never {
  throw new StudioError(400, "invalid_request", msg);
}

const readPosition = (raw: unknown): { x: number; y: number } => {
  if (!isPlain(raw) || !isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) bad("ノードの位置が不正です。");
  return { x: raw.x, y: raw.y };
};

const readId = (raw: unknown, what: string): string => {
  if (typeof raw !== "string" || !raw || raw.length > 100) bad(`${what}が不正です。`);
  return raw;
};

const optId = (raw: unknown, what: string): string | undefined => (raw === undefined ? undefined : readId(raw, what));

// Applies ops in order to a COPY of graph; the input is never mutated.
// Returns the replacement graph (pre-validation; validateGraph runs on save).
export function applyOperations(graph: StudioGraph, ops: unknown[]): StudioGraph {
  if (!Array.isArray(ops) || ops.length === 0) bad("操作が指定されていません。");
  if (ops.length > 200) bad("一度に適用できる操作は200件までです。");
  const nodes: StudioNode[] = graph.nodes.map((n) => ({ ...n, position: { ...n.position }, data: { ...n.data } }));
  const edges: StudioEdge[] = graph.edges.map((e) => ({ ...e }));
  const nodeIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const edgeIds = new Set(edges.map((e) => e.id));

  for (const raw of ops) {
    if (!isPlain(raw) || typeof raw.op !== "string") bad("操作の形式が不正です。");
    switch (raw.op) {
      case "add_node": {
        const n = (raw as { node?: unknown }).node;
        if (!isPlain(n)) bad("追加するノードの形式が不正です。");
        const id = n.id === undefined ? `n-${randomUUID()}` : readId(n.id, "ノードID");
        if (nodeIndex.has(id)) bad(`ノードIDが重複しています: ${id}`);
        const node: StudioNode = {
          id,
          type: typeof n.type === "string" && n.type.length <= 50 ? n.type : "studioNode",
          position: readPosition(n.position),
          data: (isPlain(n.data) ? { ...n.data } : {}) as StudioNode["data"],
        };
        nodeIndex.set(id, nodes.length);
        nodes.push(node);
        break;
      }
      case "move_node": {
        const id = readId((raw as { nodeId?: unknown }).nodeId, "ノードID");
        const i = nodeIndex.get(id);
        if (i === undefined) bad(`ノードが見つかりません: ${id}`);
        nodes[i] = { ...nodes[i], position: readPosition((raw as { position?: unknown }).position) };
        break;
      }
      case "remove_node": {
        const id = readId((raw as { nodeId?: unknown }).nodeId, "ノードID");
        const i = nodeIndex.get(id);
        if (i === undefined) bad(`ノードが見つかりません: ${id}`);
        nodes.splice(i, 1);
        nodeIndex.delete(id);
        for (let j = i; j < nodes.length; j++) nodeIndex.set(nodes[j].id, j);
        // Editor semantics: deleting a node removes its connections too.
        for (let j = edges.length - 1; j >= 0; j--) {
          if (edges[j].source === id || edges[j].target === id) {
            edgeIds.delete(edges[j].id);
            edges.splice(j, 1);
          }
        }

        break;
      }
      case "add_edge": {
        const e = (raw as { edge?: unknown }).edge;
        if (!isPlain(e)) bad("追加する接続の形式が不正です。");
        const source = readId(e.source, "接続元ノードID");
        const target = readId(e.target, "接続先ノードID");
        if (!nodeIndex.has(source)) bad(`ノードが見つかりません: ${source}`);
        if (!nodeIndex.has(target)) bad(`ノードが見つかりません: ${target}`);
        const id = e.id === undefined ? `e-${randomUUID()}` : readId(e.id, "接続ID");
        if (edgeIds.has(id)) bad(`接続IDが重複しています: ${id}`);
        const edge: StudioEdge = {
          id,
          source,
          target,
          ...(optId(e.sourceHandle, "sourceHandle") ? { sourceHandle: optId(e.sourceHandle, "sourceHandle")! } : {}),
          ...(optId(e.targetHandle, "targetHandle") ? { targetHandle: optId(e.targetHandle, "targetHandle")! } : {}),
        };
        edgeIds.add(id);
        edges.push(edge);
        break;
      }
      case "remove_edge": {
        const r = raw as {
          edgeId?: unknown;
          source?: unknown;
          target?: unknown;
          sourceHandle?: unknown;
          targetHandle?: unknown;
        };
        let matches: number[];
        if (r.edgeId !== undefined) {
          const id = readId(r.edgeId, "接続ID");
          matches = edges.map((e, i) => (e.id === id ? i : -1)).filter((i) => i >= 0);
          if (!matches.length) bad(`接続が見つかりません: ${id}`);
        } else {
          if (r.source === undefined && r.target === undefined)
            bad("切断する接続を接続IDまたは端点で指定してください。");
          const source = optId(r.source, "接続元ノードID");
          const target = optId(r.target, "接続先ノードID");
          const sourceHandle = optId(r.sourceHandle, "sourceHandle");
          const targetHandle = optId(r.targetHandle, "targetHandle");
          matches = edges
            .map((e, i) =>
              (source === undefined || e.source === source) &&
              (target === undefined || e.target === target) &&
              (sourceHandle === undefined || e.sourceHandle === sourceHandle) &&
              (targetHandle === undefined || e.targetHandle === targetHandle)
                ? i
                : -1,
            )
            .filter((i) => i >= 0);
          if (!matches.length) bad("条件に合う接続が見つかりません。");
          if (matches.length > 1) bad("条件に合う接続が複数あります。接続IDで指定してください。");
        }

        for (let j = matches.length - 1; j >= 0; j--) {
          edgeIds.delete(edges[matches[j]].id);
          edges.splice(matches[j], 1);
        }

        break;
      }
      case "update_node": {
        const id = readId((raw as { nodeId?: unknown }).nodeId, "ノードID");
        const i = nodeIndex.get(id);
        if (i === undefined) bad(`ノードが見つかりません: ${id}`);
        const d = (raw as { data?: unknown }).data;
        if (!isPlain(d)) bad("更新するデータの形式が不正です。");
        for (const k of Object.keys(d)) if (!UPDATE_NODE_FIELDS.has(k)) bad(`この操作では更新できません: ${k}`);
        if (Object.keys(d).length === 0) bad("更新する項目が指定されていません。");
        if (d.label !== undefined) {
          if (typeof d.label !== "string") bad("ラベルが不正です。");
          nodes[i].data.label = d.label;
        }

        if (d.prompt !== undefined) {
          if (typeof d.prompt !== "string") bad("プロンプトが不正です。");
          nodes[i].data.prompt = d.prompt;
        }

        if (d.parameters !== undefined) {
          if (!isPlain(d.parameters)) bad("設定が不正です。");
          nodes[i].data.parameters = d.parameters;
        }

        break;
      }
      default:
        bad(`未対応の操作です: ${String(raw.op)}`);
    }
  }

  return { nodes, edges };
}

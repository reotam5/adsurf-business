import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Background, BackgroundVariant, applyNodeChanges, useUpdateNodeInternals, useReactFlow, type Edge, type Node, type NodeChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Graph } from "../api";
import { nodeTypes, type UpstreamItem } from "./nodes";
import { mediaOfKind } from "./node-defs";

// Read-only renderer for shared/marketplace views. With `placeholder`, renders
// server-safe dummy cards only (no graph data exists in that state anyway).
// Read-only measurement caveat extends to handles: without ResizeObserver passes the
// internal handleBounds stay null and edges have no anchors, so they never paint.
// updateNodeInternals measures the DOM handles directly for every node we hand over.
function InternalsUpdater({ ids }: { ids: string[] }) {
  const update = useUpdateNodeInternals();
  const rf = useReactFlow();
  useEffect(() => { ids.forEach((id) => update(id)); }, [ids, update]);
  // Chrome-aware initial fit: measure the ACTUAL rendered node elements (labels +
  // cards; strips hidden here) and fit them into the inset rect below the floating
  // share header. Deferred until internals are measured; one-shot; pan stays free.
  const fitOnce = useRef(false);
  useEffect(() => {
    if (fitOnce.current || ids.length === 0) return;
    const t = setTimeout(() => {
      if (fitOnce.current) return;
      fitOnce.current = true;
      const pane = document.querySelector(".graph-preview-root .react-flow__pane") as HTMLElement | null;
      const els = document.querySelectorAll(".graph-preview-root .react-flow__node");
      if (!pane || els.length === 0) return;
      const prect = pane.getBoundingClientRect();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      els.forEach((el) => {
        const b = el.getBoundingClientRect();
        minX = Math.min(minX, b.left); minY = Math.min(minY, b.top);
        maxX = Math.max(maxX, b.right); maxY = Math.max(maxY, b.bottom);
      });
      const cw = maxX - minX, ch = maxY - minY;
      if (cw <= 0 || ch <= 0) return;
      const top = 64, bottom = 32;
      const vp0 = rf.getViewport();
      const availW = prect.width * 0.92, availH = Math.max(prect.height - top - bottom, 200);
      // DOM rects are already zoom-scaled: multiply the fit ratio by the CURRENT zoom.
      const z = Math.min(Math.max(vp0.zoom * Math.min(availW / cw, availH / ch), 0.1), 1.5);
      const wcx = (minX + maxX) / 2 - prect.left, wcy = (minY + maxY) / 2 - prect.top;
      const wx = (wcx - vp0.x) / vp0.zoom, wy = (wcy - vp0.y) / vp0.zoom;
      rf.setViewport({ x: prect.width / 2 - wx * z, y: top + availH / 2 - wy * z, zoom: z });
    }, 150);
    return () => clearTimeout(t);
  }, [ids, rf]);
  return null;
}

export function GraphPreview({ graph, placeholder }: { graph?: Graph; placeholder?: boolean }) {
  const nodes: Node[] = useMemo(() => placeholder || !graph
    ? [0, 1, 2].map((i) => ({
        id: `ph-${i}`,
        type: "studio",
        position: { x: i * 380, y: (i % 2) * 90 },
        width: 340, height: 285,
        data: { label: "", kind: ["image", "video", "audio"][i % 3], prompt: "" },
        draggable: false, selectable: false,
      }))
    // Explicit dimensions: React Flow's ResizeObserver measurement never lands on this
    // read-only page (internal nodes keep re-adopting dimension-less user nodes), leaving
    // every node visibility:hidden. nodeHasDimensions also accepts user-supplied width/height,
    // so supplying each kind's natural card size makes nodes render deterministically. The
    // wrapper does not clip (overflow visible), so taller content still paints; these bounds
    // drive fitView framing only. Sizes track the actual anatomy (label + card + strip).
    : graph.nodes.map((n) => {
        const dims = ({ preview: [560, 520], image: [340, 330], video: [340, 330], voice: [340, 190], sfx: [340, 190], bgm: [340, 190], llm: [340, 200], upload: [340, 190], text: [340, 150] } as Record<string, [number, number]>)[String((n.data as any)?.kind)] ?? [340, 285];
        return { ...n, draggable: false, selectable: false, data: { ...n.data }, width: dims[0], height: dims[1] };
      }), [graph, placeholder]);

  // The public graph payload has no catalog/runtime asset state. Render neutral
  // read-only anchors rather than fabricate model roles or fetch private runs.
  // This is display-only: the stored bindings remain untouched.
  const edges: Edge[] = useMemo(() => (!placeholder && graph ? graph.edges.map((e) => ({ ...e, sourceHandle: undefined, targetHandle: undefined, animated: false })) : []), [graph, placeholder]);

  // Read-only upstream wiring: the editor computes preview-node `upstream` at runtime;
  // here we derive it from the persisted graph so the composition definition (order /
  // volume / mute chips) shows on shared views too. Outputs are not part of the shared
  // payload, so chips render labels/durations-from-params only - honest, never invented.
  const nodesWithUpstream: Node[] = useMemo(() => {
    if (placeholder || !graph) return nodes;
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    return nodes.map((n) => {
      if (String((n.data as any)?.kind) !== "preview") return n;
      const seen = new Set<string>();
      const up: UpstreamItem[] = [];
      for (const e of graph.edges) {
        if (e.target !== n.id) continue;
        if (seen.has(e.source)) continue;
        seen.add(e.source);
        const src = byId.get(e.source);
        if (!src) continue;
        const d = src.data as any;
        up.push({ id: src.id, label: d.label ?? "", kind: d.kind ?? "", media: mediaOfKind(d.kind ?? ""), url: d.outputUrl ?? null, text: d.outputText ?? null, stale: !!d.stale, running: false });
      }
      return { ...n, data: { ...n.data, upstream: up } };
    });
  }, [nodes, graph, placeholder]);

  // Two-phase mount: hand nodes to ReactFlow AFTER the first commit (the same
  // pattern the editor's store produces). Nodes passed at mount time keep
  // visibility:hidden here - measured dimensions never get applied back.
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [rfEdges, setRfEdges] = useState<Edge[]>([]);
  const rfNodeIds = useMemo(() => rfNodes.map((n) => n.id), [rfNodes]);
  useEffect(() => { setRfNodes(nodesWithUpstream); setRfEdges(edges); }, [nodesWithUpstream, edges]);
  // Controlled-mode contract: measured dimensions only survive re-adoption when the
  // dimension changes are applied back to our node objects (same reason the editor
  // wires onNodesChange). Without this the internal lookup is rebuilt from
  // dimension-less user nodes and every node stays visibility:hidden.
  const onNodesChange = useCallback((changes: NodeChange[]) => setRfNodes((ns) => applyNodeChanges(changes, ns)), []);



  return (
    // The wrapper carries the absolute fill: ReactFlow merges its own position:relative +
    // 100%/100% over a style prop, and a percentage height against an indefinite-height flex
    // parent resolves to 0 (blank canvas). inset:0 on a plain div always resolves against the
    // nearest positioned ancestor's actual box.
    <div className="graph-preview-root" style={{ position: "absolute", inset: 0 }}>
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll
        panOnDrag
        proOptions={{ hideAttribution: true }}
      >
        <InternalsUpdater ids={rfNodeIds} />
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--canvas-dot)" />
      </ReactFlow>
    </div>
  );
}

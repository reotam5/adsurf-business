import { useCallback, useEffect, useMemo, useState } from "react";
import { ReactFlow, Background, BackgroundVariant, applyNodeChanges, useUpdateNodeInternals, type Edge, type Node, type NodeChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Graph } from "../api";
import { nodeTypes } from "./nodes";

// Read-only renderer for shared/marketplace views. With `placeholder`, renders
// server-safe dummy cards only (no graph data exists in that state anyway).
// Read-only measurement caveat extends to handles: without ResizeObserver passes the
// internal handleBounds stay null and edges have no anchors, so they never paint.
// updateNodeInternals measures the DOM handles directly for every node we hand over.
function InternalsUpdater({ ids }: { ids: string[] }) {
  const update = useUpdateNodeInternals();
  useEffect(() => { ids.forEach((id) => update(id)); }, [ids, update]);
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

  const edges: Edge[] = useMemo(() => (!placeholder && graph ? graph.edges.map((e) => ({ ...e, animated: false })) : []), [graph, placeholder]);

  // Two-phase mount: hand nodes to ReactFlow AFTER the first commit (the same
  // pattern the editor's store produces). Nodes passed at mount time keep
  // visibility:hidden here - measured dimensions never get applied back.
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [rfEdges, setRfEdges] = useState<Edge[]>([]);
  const rfNodeIds = useMemo(() => rfNodes.map((n) => n.id), [rfNodes]);
  useEffect(() => { setRfNodes(nodes); setRfEdges(edges); }, [nodes, edges]);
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
        onInit={(rfi) => {
          // The share/explore header bars float over the top of the canvas: fit,
          // then nudge down so top-row labels clear the chrome. Pan stays free.
          rfi.fitView({ padding: 0.14 }).then(() => {
            const vp = rfi.getViewport();
            rfi.setViewport({ x: vp.x, y: vp.y + 56, zoom: vp.zoom });
          });
        }}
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

import { ReactFlow, Background, BackgroundVariant, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Graph } from "../api";
import { nodeTypes } from "./nodes";

// Read-only renderer for shared/marketplace views. With `placeholder`, renders
// server-safe dummy cards only (no graph data exists in that state anyway).
export function GraphPreview({ graph, placeholder }: { graph?: Graph; placeholder?: boolean }) {
  const nodes: Node[] = placeholder || !graph
    ? [0, 1, 2].map((i) => ({
        id: `ph-${i}`,
        type: "studio",
        position: { x: i * 380, y: (i % 2) * 90 },
        data: { label: "", kind: ["image", "video", "audio"][i % 3], prompt: "" },
        draggable: false, selectable: false,
      }))
    : graph.nodes.map((n) => ({ ...n, draggable: false, selectable: false, data: { ...n.data } }));

  const edges: Edge[] = !placeholder && graph ? graph.edges.map((e) => ({ ...e, animated: false })) : [];

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      fitView
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      zoomOnScroll
      panOnDrag
      proOptions={{ hideAttribution: true }}
      style={{ position: "absolute", inset: 0 }}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--canvas-dot)" />
    </ReactFlow>
  );
}

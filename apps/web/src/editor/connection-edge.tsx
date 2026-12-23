import { useState, useEffect, useSyncExternalStore, useRef, useMemo } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, useViewport, type EdgeProps } from "@xyflow/react";
import { X } from "lucide-react";
import { roleLabel } from "./model-ports";
import { nodeCallbacks } from "./nodes";
import i18n from "../i18n";

// One owner across every edge instance. A delayed leave cannot retain two controls.
let pointerOwner: string | null = null,
  keyboardOwner: string | null = null;

let leaveTimer: ReturnType<typeof setTimeout> | null = null;
const ownerListeners = new Set<() => void>();
const notifyOwners = () => ownerListeners.forEach((fn) => fn());

const subscribeOwners = (fn: () => void) => {
  ownerListeners.add(fn);
  return () => {
    ownerListeners.delete(fn);
  };
};

type Geometry = { pts: { x: number; y: number }[]; minX: number; maxX: number; minY: number; maxY: number };

const geometries = new WeakMap<Element, Map<string, Geometry>>();

const setKeyboardOwner = (id: string | null) => {
  if (keyboardOwner !== id) {
    keyboardOwner = id;
    notifyOwners();
  }
};

const setPointerOwner = (id: string | null) => {
  if (leaveTimer) clearTimeout(leaveTimer);
  leaveTimer = null;
  if (pointerOwner !== id) {
    pointerOwner = id;
    notifyOwners();
  }
};

const focusedId = (target: Element | null) =>
  target?.closest(".edge-control")?.getAttribute("data-edge-id") ??
  target?.closest(".react-flow__edge")?.getAttribute("data-id") ??
  null;

// Each selected or keyboard-focused wire owns its exact delete action.
export function ConnectionEdge(props: EdgeProps) {
  const [path, x, y] = getBezierPath(props);
  useSyncExternalStore(
    subscribeOwners,
    () => `${keyboardOwner === props.id}|${!!keyboardOwner}|${pointerOwner === props.id}`,
    () => "false|false|false",
  );
  const [touchTarget, setTouchTarget] = useState(false);
  const groupRef = useRef<SVGGElement | null>(null);
  const pointerDown = useRef<{ kind: string; x: number; y: number; id: number } | null>(null);
  const edges = useStore((s) => s.edges);
  const { zoom, x: viewportX, y: viewportY } = useViewport();
  const nodeLookup = useStore((s) => s.nodeLookup);
  const height = useStore((s) => s.height);
  const width = useStore((s) => s.width);
  useEffect(() => {
    const owns = (target: Element | null) =>
      target?.closest(".edge-control")?.getAttribute("data-edge-id") === props.id ||
      target?.closest(".react-flow__edge")?.getAttribute("data-id") === props.id;
    const focus = (e: FocusEvent) => setKeyboardOwner(focusedId(e.target as Element));
    const blur = (e: FocusEvent) => setKeyboardOwner(focusedId(e.relatedTarget as Element | null));
    const pointer = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !e.isPrimary) pointerDown.current = null;
      if (!owns(e.target as Element) && keyboardOwner === props.id) setKeyboardOwner(null);
      if (owns(e.target as Element)) {
        if (e.pointerType === "touch") setTouchTarget(true);
      } else if (e.pointerType !== "touch") setTouchTarget(false);
    };
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.addEventListener("pointerdown", pointer);
    return () => {
      if (pointerOwner === props.id) setPointerOwner(null);
      if (keyboardOwner === props.id) setKeyboardOwner(null);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("pointerdown", pointer);
    };
  }, [props.id]);
  // Anchor the action on this wire, never relocate it into remote empty canvas.
  const multipleSelected = edges.filter((e) => e.selected).length > 1;
  const points = useMemo(() => path.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number) ?? [], [path]);
  const at = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * points[0] + 3 * u * u * t * points[2] + 3 * u * t * t * points[4] + t * t * t * points[6],
      y: u * u * u * points[1] + 3 * u * u * t * points[3] + 3 * u * t * t * points[5] + t * t * t * points[7],
    };
  };
  const visiblePoint = useMemo(
    () =>
      points.length === 8
        ? Array.from({ length: 41 }, (_, i) => at(i / 40))
            .filter((p) => {
              const px = p.x * zoom + viewportX,
                py = p.y * zoom + viewportY;
              return px >= 24 && px <= width - 24 && py >= 76 && py <= height - 90;
            })
            .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0]
        : { x, y },
    [path, zoom, viewportX, viewportY, width, height],
  );
  const boundedX = visiblePoint?.x ?? x,
    boundedY = visiblePoint?.y ?? y;
  const sx = props.sourceX * zoom + viewportX,
    sy = props.sourceY * zoom + viewportY,
    tx = props.targetX * zoom + viewportX,
    ty = props.targetY * zoom + viewportY;
  const outside =
    Math.max(sx, tx) < -100 ||
    Math.min(sx, tx) > width + 100 ||
    Math.max(sy, ty) < -100 ||
    Math.min(sy, ty) > height + 100;
  const selected = edges.filter((e) => e.selected);
  const exactOwner = keyboardOwner ?? (selected.length === 1 ? selected[0].id : null);
  const owner = exactOwner ?? (!multipleSelected ? pointerOwner : null);
  const showControl = !!visiblePoint && !outside && owner === props.id;
  // Cache cubic points once per path/zoom, never call SVG length APIs on move.
  const cachedGeometry = useMemo(() => {
    if (points.length !== 8) return null;
    const poly =
      Math.hypot(points[2] - points[0], points[3] - points[1]) +
      Math.hypot(points[4] - points[2], points[5] - points[3]) +
      Math.hypot(points[6] - points[4], points[7] - points[5]);
    const count = Math.max(1, Math.ceil((3 * poly * zoom) / 4));
    const pts = Array.from({ length: count + 1 }, (_, i) => at(i / count));
    return {
      pts,
      minX: Math.min(points[0], points[2], points[4], points[6]),
      maxX: Math.max(points[0], points[2], points[4], points[6]),
      minY: Math.min(points[1], points[3], points[5], points[7]),
      maxY: Math.max(points[1], points[3], points[5], points[7]),
    };
  }, [path, zoom]);
  useEffect(() => {
    const root = groupRef.current?.closest(".react-flow");
    if (!root) return;
    let registry = geometries.get(root);
    if (!registry) {
      registry = new Map();
      geometries.set(root, registry);
    }

    if (cachedGeometry) registry.set(props.id, cachedGeometry);
    return () => {
      registry!.delete(props.id);
    };
  }, [props.id, cachedGeometry]);
  const ambiguous = (clientX: number, clientY: number, radius = 20) => {
    const root = groupRef.current?.closest(".react-flow");
    if (!root) return true;
    const registry = geometries.get(root);
    if (!registry || edges.some((edge) => !registry.has(edge.id))) return true;
    const rect = root.getBoundingClientRect();
    const test = [
      { x: (clientX - rect.left - viewportX) / zoom, y: (clientY - rect.top - viewportY) / zoom },
      { x: boundedX, y: boundedY },
    ];
    // The extra2px covers cached sample gaps (<=4px screen arc interval).
    const r = (radius + 2) / zoom,
      r2 = r * r;
    for (const [id, g] of registry) {
      if (id === props.id) continue;
      for (const q of test) {
        if (q.x < g.minX - r || q.x > g.maxX + r || q.y < g.minY - r || q.y > g.maxY + r) continue;
        for (const p of g.pts) {
          const dx = p.x - q.x,
            dy = p.y - q.y;
          if (dx * dx + dy * dy <= r2) return true;
        }
      }
    }

    return false;
  };
  // Touch selection always gets the enlarged delete target: the badge sits on the
  // selected (highlighted) wire, and only a deliberate tap on it deletes.
  const enlargedTouch = touchTarget && exactOwner === props.id;
  const enter = (e: React.PointerEvent) => {
    if (e.pointerType === "touch" || keyboardOwner || selected.length === 1 || multipleSelected) return;
    if (ambiguous(e.clientX, e.clientY)) {
      setPointerOwner(null);
      return;
    }

    setPointerOwner(props.id);
  };
  const leave = () => {
    if (pointerOwner !== props.id) return;
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (pointerOwner === props.id) {
        pointerOwner = null;
        notifyOwners();
      }
    }, 120);
  };
  const enterControl = () => {
    if (pointerOwner === props.id) setPointerOwner(props.id);
  };
  const onDiscPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const inside = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) <= 9;
    if (e.pointerType === "touch" && !e.isPrimary) {
      pointerDown.current = null;
      return;
    }

    pointerDown.current = { kind: e.pointerType, x: e.clientX, y: e.clientY, id: e.pointerId };
    if (e.pointerType === "touch") {
      // Safari blurs the focused SVG wire during compatibility mousedown. That can
      // unmount this focus-owned button before click. Finish a deliberate touch on
      // pointerup instead, and keep the gesture out of canvas pan/focus handling.
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    if (e.pointerType !== "touch" && !inside) {
      e.preventDefault();
      e.stopPropagation();
      pointerDown.current = null;
    }
  };
  const remove = (id: string) => {
    nodeCallbacks.onDeleteConnection(id);
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-id="${CSS.escape(props.target)}"]`);
      const el =
        target?.querySelector<HTMLElement>(".input-list-btn,button,textarea,input") ??
        target ??
        document.querySelector<HTMLElement>(".react-flow__pane");
      if (el) {
        if (!el.hasAttribute("tabindex") && !el.matches("button,input,textarea")) el.tabIndex = -1;
        el.focus();
      }
    });
  };
  const onDiscPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const down = pointerDown.current;
    if (e.pointerType !== "touch") return;
    e.preventDefault();
    e.stopPropagation();
    pointerDown.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!down || down.id !== e.pointerId || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    remove(props.id);
  };
  const description = (e: {
    id?: string;
    source?: string;
    target?: string;
    targetHandle?: string | null;
    data?: Record<string, unknown>;
  }) =>
    String(
      e.data?.description ??
        i18n.t("{{source}}から{{target}}への接続", {
          source: nodeLookup.get(e.source ?? "")?.data.label ?? e.source ?? i18n.t("接続元"),
          target: nodeLookup.get(e.target ?? "")?.data.label ?? e.target ?? i18n.t("接続先"),
        }),
    );
  const accessibleLabel = `${props.data?.invalid ? i18n.t("未対応の接続・要確認 / ") : ""}${description(props)} / ${roleLabel(props.targetHandleId ?? "").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, i18n.t("入力")) || i18n.t("用途未設定")}${i18n.t("を削除")}`;
  return (
    <>
      <g ref={groupRef} onPointerEnter={enter} onPointerMove={enter} onPointerLeave={leave}>
        <BaseEdge path={path} markerEnd={props.markerEnd} interactionWidth={28} style={props.style} />
      </g>
      {showControl && (
        <EdgeLabelRenderer>
          <div
            data-edge-id={props.id}
            className="edge-control nodrag nopan nowheel"
            onPointerEnter={enterControl}
            onPointerLeave={leave}
            style={{
              position: "absolute",
              pointerEvents: "all",
              zIndex: 5,
              transform: `translate(-50%,-50%) translate(${boundedX}px,${boundedY}px) scale(${1 / zoom})`,
              transformOrigin: "center",
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              className={`edge-delete-icon${enlargedTouch ? " edge-delete-touch" : ""}`}
              onPointerDown={onDiscPointerDown}
              onPointerUp={onDiscPointerUp}
              onPointerMove={(e) => {
                const down = pointerDown.current;
                if (down?.kind === "touch" && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8)
                  pointerDown.current = null;
              }}
              onPointerCancel={() => {
                pointerDown.current = null;
              }}
              aria-label={accessibleLabel}
              title={accessibleLabel}
              onClick={(e) => {
                e.stopPropagation();
                if (e.detail !== 0) {
                  const down = pointerDown.current;
                  pointerDown.current = null;
                  if (!down) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  if (
                    down.kind !== "touch" &&
                    Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) > 9
                  )
                    return;
                }

                remove(props.id);
              }}
            >
              <span className="edge-delete-disc" aria-hidden="true">
                <X size={12} strokeWidth={2} />
              </span>
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const connectionEdgeTypes = { connection: ConnectionEdge };

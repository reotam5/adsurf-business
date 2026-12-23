import { nodeDisplayLabel } from "./node-label";
import { modelCreatable } from "./model-discovery";
import { useSocketSelectionGuard } from "./socket-selection-guard";
import { switchModelConfiguration } from "./model-configuration-bank";
import { edgeOutputAsset, edgeOutputResult, parseOutputHandle } from "./named-output";
import type { CapabilityPreviewDescriptors } from "../api";
import { capabilityPreviewContext, capabilityPreviewIssues, capabilityChoices } from "./capability-preview";
import { hasExplicitCapabilityConfiguration } from "./capability-configuration";
import { useExpiryClock } from "./use-expiry-clock";
import { rememberNodeConfig, readNodeConfig } from "./last-node-config";
import { retainedOutputRun, resolveSelectedAsset, freshRunSelection } from "./retained-output";
import { CanvasToolbar } from "./canvas-toolbar";
import { FilesSidebar } from "./files-sidebar";
import { FILE_LIBRARY_DRAG_TYPE } from "./files-library-contract";
import type { FileLibraryAsset, FileLibraryLoader, FileLibraryPage } from "./files-library-contract";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  applyNodeChanges,
  useReactFlow,
  useViewport,
  type Edge,
  type Node,
  type Connection,
  type OnConnectStart,
  type OnConnectEnd,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import { ArrowLeft, Undo2, Redo2, Share2, Folder, ChevronDown } from "lucide-react";
import {
  api,
  studio,
  studioUploadCap,
  isStudioUploadable,
  studioUploadAccept,
  studioUploadLimitLabel,
  setStudioUploadPolicy,
  type Catalog,
  type FlowNodeData,
  type Graph,
  type WireType,
  type Run,
  type RunConfig,
  type Workflow,
  StudioError,
  type Asset,
  type UploadAssetMetadata,
} from "../api";
import { connectionEdgeTypes } from "./connection-edge";
import { nodeTypes, nodeCallbacks, type DisplayQuote } from "./nodes";
import {
  requiredParamMissing,
  roleLabel,
  capabilities,
  outputType,
  usableMedia,
  checkEdges,
  nodePortErrors,
  inputIntent,
  SOURCE_OUTPUT_UNVERIFIED,
  normalizedAdvancedParameters,
} from "./model-ports";
import { canCreateNode, PALETTE_ORDER, kindIcon, kindLabel, nodeDefinition } from "./node-definition";
import { toast } from "../toasts";
import { PurchaseModal, purchaseRouteForCode } from "./purchase-modal";
import { afterCheckoutReturn } from "../checkout-completion";
import { useCheckoutRecovery } from "../checkout-recovery";
import { useTranslation } from "react-i18next";
import { authClient } from "../auth";

import {
  connectionChoices,
  inputConnectionChoices,
  connectionEndPoint,
  type ConnectionChoice,
} from "./connection-menu-plan";
import { PublishDialog } from "./publish-dialog";
import { VeilDialog } from "./veil-dialog";
import { dateLocale } from "../i18n";
import "./editor-theme.css";

type CtxMenu = {
  x: number;
  y: number;
  flowX: number;
  flowY: number;
  fromNodeId?: string;
  fromSourceHandle?: string;
  toNodeId?: string;
  toRole?: string;
  targetModel?: string;
  choiceKind?: string;
  session?: string;
  suggestMedia?: WireType;
  sourceModel?: string;
  operationEpoch?: number;
  workflow?: string;
  userId?: string | null;
} | null;

// Sort object keys only. Array order and every persisted graph value remain significant.
function canonicalDraftValue(value: unknown): string {
  const normalize = (v: any): any =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .filter((k) => v[k] !== undefined)
              .map((k) => [k, normalize(v[k])]),
          )
        : v;
  return JSON.stringify(normalize(value));
}

function quoteGraphContext(
  userId: string | null | undefined,
  workflowId: string,
  operation: number,
  authReady: boolean,
  nodes: Node[],
  edges: Edge[],
  catalog: Catalog | null,
): string {
  return JSON.stringify([
    userId,
    workflowId,
    operation,
    authReady,
    catalog?.models.map((m) => [m.id, m.kind, m.executable, m.disabledReason, m.parameters, m.capabilities]),
    catalog?.nodeTypes,
    nodes.map((n) => [
      n.id,
      n.data.kind,
      n.data.modelId,
      n.data.prompt,
      n.data.parameters,
      n.data.assetId,
      n.data.assetVersionIds,
      n.data.outputText,
      n.data.stale,
      n.data.runReadError,
      (n.data.run as Run | undefined)?.id,
      (n.data.run as Run | undefined)?.status,
      (n.data.run as Run | undefined)?.stale,
      (n.data.run as Run | undefined)?.output,
      n.data.outputRun,
      n.data.uploadResolved,
      n.data.kind === "upload" ? n.data.capabilityAsset : undefined,
    ]),
    edges.map((e) => [e.id, e.source, e.target, e.sourceHandle, e.targetHandle]),
  ]);
}

// CPY: app-session node clipboard. Module scope so the buffer survives editor
// unmount/remount when navigating between workflows in the same signed-in
// session; tagged with the copying user and dropped on account switch, and
// never written to localStorage or the OS clipboard (no cross-account or
// cross-session graph leakage). A full page reload clears it naturally.
type NodeClipData = {
  nodes: Array<{
    kind: string;
    label?: string;
    prompt?: string;
    modelId?: string;
    parameters?: Record<string, unknown>;
    assetId?: string;
    dx: number;
    dy: number;
  }>;
  edges: Array<{ source: number; target: number; sourceHandle?: string | null; targetHandle?: string | null }>;
  external: Array<{
    dir: "in" | "out";
    selIdx: number;
    otherId: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }>;
  anchorX: number;
  anchorY: number;
  generation: number;
};

const nodeClipboardStore: { current: (NodeClipData & { userId: string | null }) | null } = { current: null };

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
// Fallback only - the server catalog's nodeTypes[].executable is the source of truth (preview is
// a non-executable utility kind there; quoting it server-side returns node_not_executable).
const RUNNABLE = (kind: string) => kind !== "text" && kind !== "upload" && kind !== "preview" && kind !== "image-diff";

function related(nodeId: string, edges: Edge[], dir: "down" | "up"): string[] {
  const out: string[] = [];
  const seen = new Set<string>([nodeId]);
  let frontier = [nodeId];
  while (frontier.length) {
    const next: string[] = [];
    for (const e of edges) {
      const [from, to] = dir === "down" ? [e.source, e.target] : [e.target, e.source];
      if (frontier.includes(from) && !seen.has(to)) {
        seen.add(to);
        out.push(to);
        next.push(to);
      }
    }

    frontier = next;
  }

  return out;
}

// Kahn topological sort (upstream first) over the given node set
function topoOrder(ids: string[], edges: Edge[]): string[] {
  const set = new Set(ids);
  const indeg = new Map<string, number>();
  ids.forEach((id) => indeg.set(id, 0));
  for (const e of edges)
    if (set.has(e.source) && set.has(e.target)) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const out: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    out.push(id);
    for (const e of edges) {
      if (e.source === id && set.has(e.target)) {
        const d = (indeg.get(e.target) ?? 0) - 1;
        indeg.set(e.target, d);
        if (d === 0) queue.push(e.target);
      }
    }
  }

  // cycle fallback: append leftovers in original order
  for (const id of ids) if (!out.includes(id)) out.push(id);
  return out;
}

// Auto-placement: use actual measured node bounds so expanded settings never bury another card.
const NODE_W = 332;
const GAP = 48;

// Conservative height estimates per kind for not-yet-measured nodes (settings rows included).
const KIND_H: Record<string, number> = {
  image: 400,
  video: 430,
  voice: 360,
  sfx: 340,
  bgm: 340,
  llm: 380,
  text: 300,
  preview: 380,
  upload: 320,
};

type Rect = { x: number; y: number; w: number; h: number };

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;

function freeSpot(
  prefer: { x: number; y: number },
  kind: string,
  existing: Node[],
  maxX = Infinity,
): { x: number; y: number } {
  const rects: Rect[] = existing.map((n) => ({
    x: n.position.x,
    y: n.position.y,
    w: n.measured?.width ?? NODE_W,
    h: n.measured?.height ?? KIND_H[(n.data as FlowNodeData).kind] ?? 340,
  }));
  const cand: Rect = { x: prefer.x, y: prefer.y, w: NODE_W, h: KIND_H[kind] ?? 340 };
  if (!rects.some((r) => overlaps(cand, r))) return { x: cand.x, y: cand.y };
  // Walk a downward-then-right spiral of candidate slots until one is free.
  const stepX = NODE_W + GAP;
  const stepY = (KIND_H[kind] ?? 340) + GAP;
  // Nearest free slot wins: candidates are tried in ascending distance from the
  // drop point, so the card lands where the user dropped it instead of walking
  // rightward into an obstacle and ending up far away (then the reveal pan
  // makes it feel like it appeared in a random place).
  const slots: { x: number; y: number; d: number }[] = [];
  for (let ring = 1; ring <= 24; ring++) {
    for (let dy = 0; dy <= ring; dy++) {
      for (const dx of dy === ring ? [0] : [ring - dy, -(ring - dy)]) {
        const x = prefer.x + dx * stepX,
          y = prefer.y + dy * stepY;
        slots.push({ x, y, d: (dx * stepX) ** 2 + (dy * stepY) ** 2 });
      }
    }
  }

  slots.sort((a, b) => a.d - b.d || b.x - a.x);
  for (const sl of slots) {
    const c: Rect = { x: sl.x, y: sl.y, w: cand.w, h: cand.h };
    if (c.x <= maxX && !rects.some((r) => overlaps(c, r))) return { x: c.x, y: c.y };
  }

  // Fallback: below the lowest occupied bound.
  const bottom = Math.max(...rects.map((r) => r.y + r.h), prefer.y);
  return { x: prefer.x, y: bottom + GAP };
}

function stripRuntime(d: FlowNodeData & Record<string, unknown>): FlowNodeData {
  const {
    label,
    kind,
    modelId,
    prompt,
    promptReferences,
    parameters,
    assetId,
    selectedRunId,
    selectedAssetId,
    assetVersionIds,
    vedHistoricalSelection,
  } = d;
  const out: FlowNodeData = { label, kind };
  if (modelId) out.modelId = modelId;
  if (prompt) out.prompt = prompt;
  // HST: keep mention bindings across saves - a restored history config must
  // survive the same graph-save the pin rides on (server validates the shape).
  if (promptReferences !== undefined) out.promptReferences = promptReferences;
  if (parameters) out.parameters = parameters;
  if (assetId) out.assetId = assetId;
  if (selectedRunId) out.selectedRunId = selectedRunId; // HIS: keep the history pin across saves
  if (selectedAssetId) out.selectedAssetId = selectedAssetId; // IMG: keep the output-asset pin across saves
  // VED (HIS v17 defect 5): the historical-selection intent marker persists
  // ONLY while it names the currently pinned run. A stale marker - the pin
  // changed or was cleared without a deliberate history selection - is
  // dropped here so automatic selection can never inherit one.
  if (selectedRunId && vedHistoricalSelection === selectedRunId) out.vedHistoricalSelection = vedHistoricalSelection;
  if (Array.isArray(assetVersionIds) && assetVersionIds.length)
    out.assetVersionIds = assetVersionIds.filter((x): x is string => typeof x === "string");
  return out;
}

// The header bar sits outside the ReactFlow tree, so zoom state crosses via a tiny bus:
// ZoomSync (inside RF) publishes; ZoomMenu (in the header) reads and drives the instance.
const zoomBus = {
  rf: null as {
    zoomTo: (z: number) => void;
    fitView: (o?: { padding?: number }) => Promise<boolean>;
    getViewport: () => { x: number; y: number; zoom: number };
    setViewport: (v: { x: number; y: number; zoom: number }) => Promise<boolean>;
    getNodes: () => Node[];
  } | null,
  zoom: 1,
  subs: new Set<() => void>(),
};

function useZoomBus() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    zoomBus.subs.add(f);
    return () => {
      zoomBus.subs.delete(f);
    };
  }, []);
  return zoomBus;
}

function ZoomSync() {
  const { zoom } = useViewport();
  useEffect(() => {
    if (Math.abs(zoomBus.zoom - zoom) > 0.001) {
      zoomBus.zoom = zoom;
      zoomBus.subs.forEach((f) => f());
    }
  }, [zoom]);
  return null;
}

const FIT_INSET_TOP = 76;
const FIT_INSET_BOTTOM = 128;

function fitClearingChrome(rf: NonNullable<typeof zoomBus.rf>) {
  // Fit the ACTUAL rendered graph (labels above cards, detached strips below) into
  // the inset rectangle left by the floating chrome. RF's own bounds helpers only
  // see node boxes, so measure the DOM: union of node element rects, then solve the
  // viewport that fits that box into the inset. One-shot per call; pan stays free.
  const pane = document.querySelector(".editor-root .react-flow__pane") as HTMLElement | null;
  const els = document.querySelectorAll(".editor-root .react-flow__node");
  if (!pane || els.length === 0) return;
  const prect = pane.getBoundingClientRect();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  els.forEach((el) => {
    const b = el.getBoundingClientRect();
    minX = Math.min(minX, b.left);
    minY = Math.min(minY, b.top);
    maxX = Math.max(maxX, b.right);
    maxY = Math.max(maxY, b.bottom);
  });
  const cw = maxX - minX,
    ch = maxY - minY;
  if (cw <= 0 || ch <= 0) return;
  const vp0 = rf.getViewport();
  const availW = prect.width * 0.92,
    availH = Math.max(prect.height - FIT_INSET_TOP - FIT_INSET_BOTTOM, 200);
  // DOM rects are already zoom-scaled: multiply the fit ratio by the CURRENT zoom.
  const z = Math.min(Math.max(vp0.zoom * Math.min(availW / cw, availH / ch), 0.1), 1.5);
  // world coords of the content center, then the viewport that places it at the inset center
  const wcx = (minX + maxX) / 2 - prect.left,
    wcy = (minY + maxY) / 2 - prect.top;
  const wx = (wcx - vp0.x) / vp0.zoom,
    wy = (wcy - vp0.y) / vp0.zoom;
  const tx = prect.width / 2 - wx * z,
    ty = FIT_INSET_TOP + availH / 2 - wy * z;
  rf.setViewport({ x: tx, y: ty, zoom: z });
}

function ZoomMenu() {
  const { t } = useTranslation();
  const bus = useZoomBus();
  const pct = Math.round(bus.zoom * 100);
  const itemStyle = {
    display: "block",
    width: "100%",
    padding: "8px 12px",
    minHeight: 40,
    borderRadius: 5,
    cursor: "pointer",
    outlineOffset: -2,
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="btn btn-sm" title={t("表示倍率")} aria-label={`${t("表示倍率")} ${pct}%`}>
          {pct}%<ChevronDown size={12} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="option-menu"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label={t("表示倍率")}
          onKeyDown={(e) => e.stopPropagation()}
          style={{ minWidth: 120 }}
        >
          <DropdownMenu.RadioGroup value={String(pct)}>
            {[50, 75, 100, 125, 150, 200].map((z) => (
              <DropdownMenu.RadioItem
                key={z}
                value={String(z)}
                style={itemStyle}
                onSelect={() => bus.rf?.zoomTo(z / 100)}
              >
                {z}%<DropdownMenu.ItemIndicator> ✓</DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator style={{ height: 1, background: "var(--line)", margin: "4px 0" }} />
          <DropdownMenu.Item
            style={itemStyle}
            onSelect={() => {
              if (bus.rf) fitClearingChrome(bus.rf);
            }}
          >
            {t("全体を表示")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Canvas() {
  useSocketSelectionGuard();
  const { t } = useTranslation();
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  // Portaled editor menus (Radix portals, model picker) mount on <body>;
  // the marker class lets editor-theme.css reach them while the editor is up.
  useEffect(() => {
    document.body.classList.add("ed-active");
    return () => document.body.classList.remove("ed-active");
  }, []);
  const navigate = useNavigate();
  const router = useRouter();
  // Combined back control (user 2026-11-07, phonemsg-01M6VXW63PXSCW8DR3RKFESHEN):
  // previous in-app page when one exists; direct entry falls back to the studio home.
  const goBack = () => {
    if (sessionStorage.getItem(`adsurf-checkout-return:${workflowId}`)) {
      sessionStorage.removeItem(`adsurf-checkout-return:${workflowId}`);
      navigate({ to: "/studio" });
      return;
    }

    if (router.history.canGoBack()) router.history.back();
    else navigate({ to: "/studio" });
  };
  const rf = useReactFlow();
  zoomBus.rf = rf;

  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesVersion, setFilesVersion] = useState(0);
  const draggedFile = useRef<{ asset: FileLibraryAsset; context: string } | null>(null);
  const reuseSequence = useRef(0);
  const loadFiles = useCallback<FileLibraryLoader>(
    (query, signal) =>
      api<FileLibraryPage>("/api/studio/assets" + (Object.keys(query).length ? "?" + new URLSearchParams(query) : ""), {
        signal,
      }),
    [],
  );
  useEffect(() => {
    (window as any).__cat = catalog;
  }, [catalog]);
  const [nodes, setNodes] = useState<Node[]>([]);
  // PRF (ADS-98): React-observable mirror of inputOperationEpoch. The ref is the
  // race guard callbacks read at call time; the state mirror exists so memoized
  // values that embed the epoch recompute through the normal dependency
  // lifecycle instead of caching a pre-bump epoch until an unrelated edit.
  const [operationEpoch, setOperationEpoch] = useState(0);
  // Initial framing: once the loaded graph is in place, fit while clearing the
  // floating header chrome (see fitClearingChrome). One-shot per mount.
  const fitOnce = useRef(false);
  useEffect(() => {
    if (!fitOnce.current && nodes.length > 0 && catalog) {
      // Defer until the catalog is in AND React Flow has measured the settled
      // layout (settings strips only render once models are known); fitting
      // earlier frames pre-catalog bounds and clips the graph. Guard inside the
      // callback: StrictMode's mount cleanup clears the first schedule.
      const t = setTimeout(() => {
        if (fitOnce.current) return;
        fitOnce.current = true;
        fitClearingChrome(rf);
      }, 300);
      return () => clearTimeout(t);
    }
  }, [nodes.length, catalog, rf]);

  // Viewport resizes (device rotation, window drag) leave the fitted graph off-frame.
  // Refit on resize until the user's first manual pan/zoom takes over the camera.
  const userMoved = useRef(false);
  useEffect(() => {
    const onResize = () => {
      if (!userMoved.current) fitClearingChrome(rf);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [rf]);

  const [edges, setEdges] = useState<Edge[]>([]);
  const [name, setName] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty" | "error">("saved");
  const [ctx, setCtx] = useState<CtxMenu>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const publishOpenRef = useRef(false);
  publishOpenRef.current = publishOpen; // keyboard deletes bypass the dialog veil
  const [busyNodes, setBusyNodes] = useState<Set<string>>(new Set());
  const activeRunLocks = useRef(new Set<string>());
  // OPT: runs requested but not yet accepted by the server. runRequestActive
  // blocks duplicate clicks synchronously; optimisticRunBusy tracks which busy
  // entries are optimistic (pre-acceptance) so they can be cleared when no run
  // starts. Both are runtime-only.
  const runRequestActive = useRef(new Set<string>());
  const optimisticRunBusy = useRef(new Set<string>());
  const [mode, setMode] = useState<"select" | "pan">("pan");
  // BUY: saved-PM prerequisite (server code payment_method_required) and credit-balance
  // blocks (balance_blocked / insufficient_credits, CRD) open the purchase chooser instead
  // of a dead-end toast. Purchase is always the user's explicit choice; nothing re-runs
  // automatically after checkout.
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [purchaseReason, setPurchaseReason] = useState<string | null>(null);
  // Return from an embedded checkout started in the purchase modal (returnTo whitelisted
  // server-side to app paths). The credit grant and card attachment settle via webhook.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    // NAV: the checkout redirect pushed a fresh entry on top of this same editor, so
    // history.back() would land on the stale pre-checkout editor instead of exiting.
    // Mark this load; the back arrow then leaves to the studio list (editor entry point).
    sessionStorage.setItem(`adsurf-checkout-return:${workflowId}`, "1");
    window.history.replaceState({}, "", `/studio/${workflowId}`);
    toast(t("購入ありがとうございます。クレジットを反映しています…"));
    afterCheckoutReturn(params.get("session_id")); // CBR + CRD: notify balances, then server-verified confirm of the owned pack session (no-op claim for plans)
  }, [workflowId, t]);
  // PAY: return from free card registration (setup-mode checkout returnTo).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("card") !== "ready") return;
    window.history.replaceState({}, "", `/studio/${workflowId}`);
    toast(t("カードを登録しました。生成を実行できます。"));
  }, [workflowId, t]);
  // NAV: after a completed checkout the back arrow may restore the pre-checkout page
  // from the back/forward cache with the purchase modal still open. Close any stale
  // modal on a cached restore; the purchase itself already settled via webhook.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setPurchaseOpen(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);
  // Node/connection deletion always goes through a confirm dialog first (user DEL follow-up).
  const [deleteConfirm, setDeleteConfirm] = useState<{ nodes: Node[]; edges: Edge[] } | null>(null);

  const versionRef = useRef(0);
  const nameRef = useRef("");
  const nodesRef = useRef<Node[]>([]);
  const workflowIdRef = useRef(workflowId);
  // Monotonic context epoch for async revalidation: bumps on every workflow
  // change and on unmount, so A->B->A and context remount are always caught
  // (unlike a plain string compare, which an ABA sequence defeats).
  const ctxEpoch = useRef(0);
  useEffect(() => {
    ctxEpoch.current++;
    return () => {
      ctxEpoch.current++;
    };
  }, [workflowId]);
  const edgesRef = useRef<Edge[]>([]);
  nodesRef.current = nodes;
  edgesRef.current = edges;
  nameRef.current = name;
  workflowIdRef.current = workflowId;
  // PRF (ADS-98): a drag frame replaces the nodes array (position-only change)
  // while every node's data reference stays identical. Keep a list that swaps
  // only when node data actually changes; heavy graph derivations hang off this
  // so a drag frame costs one O(N) reference compare instead of full-graph work.
  const nodeContentRef = useRef<{ datas: unknown[]; list: Node[] } | null>(null);
  const prevContent = nodeContentRef.current;
  const contentNodes =
    prevContent && prevContent.datas.length === nodes.length && !nodes.some((n, i) => n.data !== prevContent.datas[i])
      ? prevContent.list
      : (nodeContentRef.current = { datas: nodes.map((n) => n.data), list: nodes }).list;

  const expiryClock = useExpiryClock(
    contentNodes.flatMap((n) => {
      const run = (n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as Run | null | undefined;
      return run?.output?.assets?.map((a) => a.expiresAt) ?? [];
    }),
  );

  const history = useRef<{ nodes: Node[]; edges: Edge[] }[]>([]);
  const historyIdx = useRef(-1);
  const lastHistPush = useRef(0);
  const histTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const usedConnectionMenu = useRef<string | null>(null);
  const activeConnectionMenu = useRef<string | null>(null);
  const closeConnectionMenu = () => {
    activeConnectionMenu.current = null;
    setCtx(null);
  };
  const pendingFrom = useRef<{
    nodeId: string;
    media: string;
    targetRole?: string;
    sourceHandle?: string;
    workflow: string;
    userId: string | null | undefined;
    operationEpoch: number;
    sourceModel: string;
  } | null>(null);
  const uploadBusyRef = useRef(false);
  const [uploadStatus, setUploadStatus] = useState<Record<string, { busy: boolean; error?: string }>>({});
  const [saveBusyIds, setSaveBusyIds] = useState<Record<string, boolean>>({});
  const saveInFlight = useRef<Set<string>>(new Set());
  const pendingUploadNode = useRef<string | null>(null);
  const inputOperationEpoch = useRef(0);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const libFileInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const input = fileInput.current;
    const cancel = () => {
      pendingUploadNode.current = null;
    };
    input?.addEventListener("cancel", cancel);
    return () => input?.removeEventListener("cancel", cancel);
  }, [workflow]);

  // ---- serialized autosave queue: one in flight, coalesced, version-guarded ----
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const pendingSnap = useRef<{
    key: string | null;
    userId: string | null;
    wfId: string;
    name: string;
    graph: Graph;
    seq: number;
    epoch: number;
  } | null>(null);
  const saveOkRef = useRef(true);
  // Latest unsaved snapshot, captured SYNCHRONOUSLY on every edit (not when the debounce fires),
  // so navigation/unload inside the 800ms window still has the full graph to save.
  // Drafts are scoped user+workflow: another account on this browser never sees or restores them.
  const sess = authClient.useSession();
  const authResolved = !sess.isPending;
  // null until the authenticated identity resolves. Drafts are keyed user+workflow and are
  // read/written ONLY under a resolved identity - never an anon or workflow-only key, so one
  // account on this browser can never see or restore another account's draft.
  const userId = (sess.data as { user?: { id?: string } } | null)?.user?.id ?? null;
  useCheckoutRecovery(!authResolved, userId); // CRD: cold-load recovery of this user's unconfirmed pack checkouts
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  // No editor mutation until the authenticated identity is resolved AND stable: an edit captured in
  // the cold pending window would carry no draft identity - lost work on flush and a cross-session
  // key risk. The veil below blocks pointer interaction; these guards block every mutation path.
  const authReady = authResolved && !!userId;
  const authReadyRef = useRef(authReady);
  authReadyRef.current = authReady;
  useEffect(() => {
    closeConnectionMenu();
    return () => {
      inputOperationEpoch.current += 1;
      setOperationEpoch(inputOperationEpoch.current);
      pendingFrom.current = null;
      activeConnectionMenu.current = null;
    };
  }, [workflowId, userId, catalog]);
  const draftKeyFor = (uid: string, wfId: string) => `adsurf.unsavedDraft.${uid}.${wfId}`;
  const [draft, setDraft] = useState<{
    key: string;
    name: string;
    graph: Graph;
    baseVersion: number;
    savedAt: string;
    raw: string;
  } | null>(null);
  // One snap object per edit, shared by dirtySnap and pendingSnap: an ack of an older save can never clear a newer edit.
  type Snap = {
    key: string | null;
    userId: string | null;
    wfId: string;
    name: string;
    graph: Graph;
    seq: number;
    epoch: number;
  };
  const dirtySnap = useRef<Snap | null>(null);
  const editSeq = useRef(0); // monotonic per edit: a late ack must never mark a newer edit as saved
  const epoch = useRef(0); // bumped on every workflow switch: responses from the old workflow apply nothing
  // Preserve the draft locally FIRST, then attempt a keepalive save. Used by unmount, tab close, and A->B route changes.
  const unloadFlushed = useRef(new WeakSet<Snap>());
  const flushDirtySnap = (snap: Snap) => {
    // Mutations are gated on authReady, so every snap carries its captured identity key. This guard
    // is defensive only: a keyless snap must not write a draft under a key it cannot own.
    if (!snap.key || unloadFlushed.current.has(snap)) return;
    unloadFlushed.current.add(snap);
    const marker = JSON.stringify({
      name: snap.name,
      graph: snap.graph,
      baseVersion: versionRef.current,
      savedAt: new Date().toISOString(),
      seq: snap.seq,
    });
    try {
      localStorage.setItem(snap.key, marker);
    } catch {}

    void studio
      .saveWorkflow(
        snap.wfId,
        { name: snap.name, graph: snap.graph, expectedVersion: versionRef.current },
        { keepalive: true },
      )
      .then(() => {
        // remove only if the stored draft is still THIS edit - a newer edit (e.g. after bfcache restore) must survive
        try {
          const raw = snap.key ? localStorage.getItem(snap.key) : null;
          if (snap.key && raw === marker) localStorage.removeItem(snap.key);
        } catch {}
      })
      .catch(() => {
        unloadFlushed.current.delete(snap); /* draft stays preserved; later retry or explicit recovery */
      });
  };

  const graphOf = (ns: Node[], es: Edge[]): Graph => ({
    nodes: ns.map((n) => ({
      id: n.id,
      type: "studio",
      position: n.position,
      data: stripRuntime(n.data as FlowNodeData & Record<string, unknown>),
    })) as Graph["nodes"],
    edges: es.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
    })),
  });

  const flushSaves = useCallback(async (): Promise<boolean> => {
    while (pendingSnap.current) {
      const snap = pendingSnap.current;
      if (snap.wfId !== workflowId) {
        pendingSnap.current = null;
        continue;
      } // stale snapshot from a previous workflow

      pendingSnap.current = null;
      setSaveState("saving");
      try {
        const { workflow: w } = await studio.saveWorkflow(snap.wfId, {
          name: snap.name,
          graph: snap.graph,
          expectedVersion: versionRef.current,
        });
        // epoch guard: a response from before a workflow switch must not touch current state
        if (snap.epoch !== epoch.current || snap.wfId !== workflowId) continue;
        versionRef.current = w.version;
        setWorkflow(w);
        saveOkRef.current = true;
        // seq guard: only the newest acknowledged edit may clear the dirty snapshot and show 保存済み
        if (!pendingSnap.current && dirtySnap.current === snap && snap.seq === editSeq.current) {
          setSaveState("saved");
          dirtySnap.current = null;
          try {
            if (snap.key) localStorage.removeItem(snap.key);
          } catch {}

          setDraft(null);
        }
      } catch (e: any) {
        saveOkRef.current = false;
        if (!pendingSnap.current) setSaveState("error");
        if (e instanceof StudioError && e.status === 409) {
          toast(t("他の変更と競合しました。最新の状態を読み込み直してください。"), true);
        } else {
          toast(e.message ?? t("保存に失敗しました"), true);
        }

        return false;
      }
    }

    return saveOkRef.current;
  }, [workflowId]);

  const enqueueSave = useCallback(
    (snap?: Snap) => {
      pendingSnap.current = snap ??
        dirtySnap.current ?? {
          key: userIdRef.current ? draftKeyFor(userIdRef.current, workflowId) : null,
          userId: userIdRef.current,
          wfId: workflowId,
          name: nameRef.current,
          graph: graphOf(nodesRef.current, edgesRef.current),
          seq: editSeq.current,
          epoch: epoch.current,
        };
      dirtySnap.current = pendingSnap.current;
      setSaveState("dirty");
      saveChain.current = saveChain.current.then(async () => {
        await flushSaves();
      });
    },
    [flushSaves, workflowId],
  );

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleSave = useCallback(
    (ns?: Node[], es?: Edge[], newName?: string) => {
      setSaveState("dirty");
      editSeq.current += 1;
      dirtySnap.current = {
        key: userIdRef.current ? draftKeyFor(userIdRef.current, workflowId) : null,
        userId: userIdRef.current,
        wfId: workflowId,
        name: newName ?? nameRef.current,
        graph: graphOf(ns ?? nodesRef.current, es ?? edgesRef.current),
        seq: editSeq.current,
        epoch: epoch.current,
      };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => enqueueSave(), 800);
    },
    [enqueueSave, workflowId],
  );

  const flushNow = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }

    enqueueSave();
    await saveChain.current;
    return saveOkRef.current && !pendingSnap.current;
  }, [enqueueSave]);

  // Serialize an arbitrary mutation through the same chain as autosave: no overlap with pending
  // debounces or in-flight saves, and the response is applied under the same epoch guard.
  const runSerialized = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const myEpoch = epoch.current;
    const task = saveChain.current.then(async () => {
      const result = await fn();
      return { result, okEpoch: myEpoch === epoch.current };
    });
    saveChain.current = task.then(
      () => {},
      () => {},
    );
    return task.then(({ result, okEpoch }) => {
      if (!okEpoch)
        throw new StudioError(409, "workflow_changed", t("ワークフローが切り替わったため、結果を反映しませんでした。"));
      return result;
    });
  }, []);

  const descriptorKey = JSON.stringify([
    userId,
    workflowId,
    operationEpoch,
    workflow?.version,
    nodes.map((n) => [
      n.id,
      stripRuntime(n.data as FlowNodeData & Record<string, unknown>),
      (n.data.run as Run | undefined)?.id,
      (n.data.run as Run | undefined)?.status,
      (n.data.run as Run | undefined)?.stale,
      n.data.runReadError,
      (n.data.outputRun as Run | undefined | null)?.id,
      (n.data.outputRun as Run | undefined | null)?.status,
      (n.data.outputRun as Run | undefined | null)?.stale,
    ]),
    edges.map((e) => [e.source, e.target, e.sourceHandle, e.targetHandle]),
  ]);
  const [descriptorState, setDescriptorState] = useState<{ key: string; data: CapabilityPreviewDescriptors } | null>(
    null,
  );
  const descriptors: CapabilityPreviewDescriptors = descriptorState?.key === descriptorKey ? descriptorState.data : {};
  const descriptorRef = useRef<CapabilityPreviewDescriptors>({});
  descriptorRef.current = descriptors;
  const hasReferenceNotice = !!(
    descriptors.capabilityRefs?.assetsTruncated ||
    descriptors.capabilityRefs?.resultsTruncated ||
    descriptors.capabilityRefs?.invalidNodes
  );
  const referenceNoticeRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!hasReferenceNotice) return;
    const root = referenceNoticeRef.current?.closest<HTMLElement>(".editor-root"),
      chrome = root?.querySelector<HTMLElement>(".editor-topbar"),
      row = root?.querySelector<HTMLElement>(".canvas-files-row");
    if (!root || !chrome || !row) return;
    const previous = row.style.paddingTop;
    const measure = () => {
      row.style.paddingTop = `${Math.max(0, chrome.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 12)}px`;
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(chrome);
    resize.observe(root);
    return () => {
      resize.disconnect();
      row.style.paddingTop = previous;
    };
  }, [hasReferenceNotice]);
  useEffect(() => {
    if (!authReady || publishOpen || workflow?.id !== workflowId || saveState !== "saved") return;
    let cancelled = false;
    const identity = JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]);
    void studio
      .getWorkflow(workflowId)
      .then((result) => {
        if (
          cancelled ||
          !authReadyRef.current ||
          publishOpenRef.current ||
          identity !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]) ||
          result.workflow.version !== versionRef.current
        )
          return;
        setDescriptorState({
          key: descriptorKey,
          data: {
            uploadAssets: result.uploadAssets,
            capabilityResults: result.capabilityResults,
            capabilityRefs: result.capabilityRefs,
          },
        });
      })
      .catch(() => {
        if (!cancelled) setDescriptorState({ key: descriptorKey, data: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [descriptorKey, authReady, publishOpen, saveState, workflow?.id, workflowId]);

  // ---- load (workflow + catalog + latest runs for output restore) ----
  useEffect(() => {
    let cancelled = false;
    epoch.current += 1; // invalidate in-flight saves from the previous workflow
    Promise.all([studio.getWorkflow(workflowId), studio.catalog(), studio.workflowRuns(workflowId)])
      .then(async ([w, c, r]) => {
        // Execution status and retained output are independent. Load succeeded
        // history only where latest-per-node cannot supply the displayed output.
        const needHistory = w.workflow.graph.nodes.filter(
          (n) =>
            n.data.kind !== "upload" &&
            n.data.kind !== "text" &&
            n.data.kind !== "image-diff" &&
            (r.runs.filter((x) => x.nodeId === n.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
              ?.status !== "succeeded" ||
              (!!n.data.selectedRunId && !r.runs.some((x) => x.id === n.data.selectedRunId))),
        );
        const histories: { nodeId: string; runs: Run[] }[] = [];
        const historyReadFailed = new Set<string>();
        // Hydration only, max four concurrent history reads, never a poll loop.
        for (let i = 0; i < needHistory.length && !cancelled; i += 4) {
          histories.push(
            ...(await Promise.all(
              needHistory.slice(i, i + 4).map(async (n) => {
                try {
                  return { nodeId: n.id, runs: (await studio.nodeRuns(workflowId, n.id)).runs };
                } catch {
                  historyReadFailed.add(n.id);
                  return { nodeId: n.id, runs: [] as Run[] };
                }
              }),
            )),
          );
        }

        const retainedRuns = [...r.runs, ...histories.flatMap((h) => h.runs)];
        // Explicit pins can be older than both list windows. Resolve their own
        // authenticated record, never substitute a different run behind the pin.
        const missingPins = w.workflow.graph.nodes.filter(
          (n) => n.data.selectedRunId && !retainedRuns.some((r) => r.id === n.data.selectedRunId),
        );
        for (let i = 0; i < missingPins.length && !cancelled; i += 4) {
          await Promise.all(
            missingPins.slice(i, i + 4).map(async (n) => {
              try {
                const { run: pinned } = await studio.getRun(n.data.selectedRunId!);
                if (
                  pinned.id === n.data.selectedRunId &&
                  pinned.workflowId === workflowId &&
                  pinned.nodeId === n.id &&
                  retainedOutputRun(pinned, n.data.kind)
                )
                  retainedRuns.push(pinned);
              } catch (error) {
                if (!(error instanceof StudioError && error.status === 404)) historyReadFailed.add(n.id);
              }
            }),
          );
        }

        if (cancelled) return;
        setWorkflow(w.workflow);
        versionRef.current = w.workflow.version;
        setName(w.workflow.name);
        setStudioUploadPolicy(c.uploadPolicy);
        setCatalog(c);
        const latest = new Map<string, Run>();
        for (const run of r.runs) {
          const prev = latest.get(run.nodeId);
          if (!prev || run.createdAt > prev.createdAt) latest.set(run.nodeId, run);
        }

        const ns = w.workflow.graph.nodes.map((n) => {
          const run = latest.get(n.id);
          // HIS: a pinned history run supplies the restored output; latest keeps
          // driving status. Missing pin = fail closed (no output restore; the
          // history strip offers reselection). No invented staleness: the run's
          // own DTO stale flag carries through exactly like latest-restore.
          const candidates = retainedRuns
            .filter((x) => x.nodeId === n.id)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
          const latestSucceededRun = candidates.find((x) => retainedOutputRun(x, n.data.kind)) ?? null;
          const pinned = n.data.selectedRunId ? candidates.find((x) => x.id === n.data.selectedRunId) : null;
          const shown = retainedOutputRun(n.data.selectedRunId ? pinned : latestSucceededRun, n.data.kind);
          // The run list is authoritative for current output currency. Always
          // clear prior runtime state before overlaying only the returned run.
          const extra: Record<string, unknown> = {
            run: null,
            outputRun: shown,
            latestSucceededRun,
            outputUrl: null,
            outputDownloadUrl: null,
            outputKind: null,
            outputText: null,
            outputMediaUrl: null,
            stale: false,
            runReadError: historyReadFailed.has(n.id)
              ? t("履歴を確認できません。再読み込みしてください。")
              : n.data.selectedRunId && !shown
                ? t("選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。")
                : null,
            uploadResolved: false,
          };
          if (n.data.kind === "upload") {
            extra.outputKind = null;
            extra.outputUrl = null;
            extra.uploadResolved = false;
            const asset = n.data.assetId ? w.uploadAssets?.[n.data.assetId] : undefined;
            if (n.data.assetId && w.missingAssets?.includes(n.data.assetId))
              extra.runReadError = t(
                "この素材は利用できません。ストレージ容量超過による削除などが考えられます。素材を追加し直してください。",
              );
            if (
              asset &&
              asset.id === n.data.assetId &&
              ["image", "video", "audio", "document", "midi"].includes(asset.kind)
            ) {
              extra.outputKind = asset.kind;
              extra.outputUrl = asset.url ?? null;
              extra.outputMediaUrl = asset.mediaUrl ?? null;
              extra.uploadResolved = true;
              extra.capabilityAsset = asset.capabilityAsset;
            }

            // ANN: resolve the persisted version list through the same map.
            const vids = Array.isArray(n.data.assetVersionIds)
              ? (n.data.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string")
              : [];
            const metas = vids
              .map((id) => w.uploadAssets?.[id])
              .filter((m): m is UploadAssetMetadata => !!m && !!m.url && m.kind === "image");
            if (asset && asset.kind === "image" && asset.url && !metas.some((m) => m.id === asset.id))
              metas.push(asset);
            extra.assetVersions = metas;
          }

          if (run && n.data.kind !== "upload" && n.data.kind !== "text") {
            extra.run = run;
            extra.stale = run.stale === true;
          }

          if (shown && n.data.kind !== "upload" && n.data.kind !== "text") {
            const asset = pickRunAsset(shown, n.data.selectedAssetId, n.data.kind);
            if (asset) {
              extra.outputUrl = asset.url;
              extra.outputMediaUrl = asset.mediaUrl ?? null;
              extra.outputDownloadUrl = asset.downloadUrl ?? null;
              extra.outputKind = asset.kind;
            }

            if (shown.output?.text) extra.outputText = shown.output.text;
            extra.stale = shown.stale === true || asset?.stale === true;
            if (assetPinBroken(shown, n.data.selectedAssetId, n.data.kind))
              extra.runReadError = t("選択した出力は利用できません。出力を選び直してください。");
          }

          return { ...n, type: "studio", data: { ...n.data, ...extra } };
        });
        const es = w.workflow.graph.edges.map((e) => ({ ...e }));
        setNodes(ns);
        setEdges(es);
        history.current = [{ nodes: ns, edges: es }];
        historyIdx.current = 0;
      })
      .catch((e) => {
        if (cancelled) return;
        toast(e.message ?? t("ワークフローを開けませんでした"), true);
        studio
          .catalog()
          .then((c) => {
            setStudioUploadPolicy(c.uploadPolicy);
            setCatalog(c);
          })
          .catch((ce) => setCatalogErr(ce.message ?? t("カタログを取得できません")));
      });
    return () => {
      cancelled = true;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      } // never fire a pending debounce into the next workflow

      // A->B route change is NOT an unmount: flush A's unsaved snapshot here, keyed to A only
      const snap = dirtySnap.current;
      if (snap && snap.wfId === workflowId) {
        dirtySnap.current = null;
        flushDirtySnap(snap);
      }
    };
  }, [workflowId]);

  // Catalog metadata can change while a canvas stays open. Refresh metadata only;
  // never reload the workflow or normalize its saved/unsaved parameters here.
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false,
      inFlight = false;
    const refresh = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const fresh = await studio.catalog();
        if (!cancelled) {
          setStudioUploadPolicy(fresh.uploadPolicy);
          setCatalog((current) => (JSON.stringify(current) === JSON.stringify(fresh) ? current : fresh));
        }
      } catch {
        /* Keep the last usable catalog when a focus refresh is offline. */
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [authReady, userId, workflowId]);

  // Draft recovery read: runs only once the authenticated identity is resolved, and reruns if the
  // identity changes (cold reload settles anon-pending -> real user). Never reads any other key.
  useEffect(() => {
    if (!authResolved || !userId) return;
    const key = draftKeyFor(userId, workflowId);
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const d = JSON.parse(raw) as { name: string; graph: Graph; baseVersion: number; savedAt: string };
        if (d && d.graph && typeof d.baseVersion === "number") setDraft({ ...d, key, raw });
        else localStorage.removeItem(key);
      }
    } catch {}
  }, [workflowId, userId, authResolved]);

  // A successful in-flight save can outlive its page, leaving a recovery marker.
  // Only exact persisted name+graph equality proves this marker is already saved.
  // Version alone is never proof; different server edits retain explicit recovery.
  useEffect(() => {
    if (
      !authReady ||
      !userId ||
      !draft ||
      !workflow ||
      workflow.id !== workflowId ||
      draft.key !== draftKeyFor(userId, workflowId)
    )
      return;
    if (draft.name !== workflow.name || canonicalDraftValue(draft.graph) !== canonicalDraftValue(workflow.graph))
      return;
    try {
      if (localStorage.getItem(draft.key) !== draft.raw) return; // a newer marker must survive
      localStorage.removeItem(draft.key);
      setDraft(null);
    } catch {} // storage failure leaves explicit recovery available
  }, [authReady, userId, workflowId, workflow, draft]);

  // full unmount: flush the latest snapshot with keepalive; a failure leaves a visible recovery marker
  useEffect(
    () => () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }

      const snap = dirtySnap.current;
      if (snap) {
        dirtySnap.current = null;
        flushDirtySnap(snap);
      }
    },
    [],
  );

  // tab close / reload: same keepalive flush
  useEffect(() => {
    const onUnload = () => {
      const snap = dirtySnap.current;
      if (!snap) return;
      flushDirtySnap(snap);
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
    };
  }, []);

  // ---- history (undo/redo), prompt edits included with throttle ----
  const pushHistory = useCallback((ns: Node[], es: Edge[], throttle = false) => {
    const doPush = () => {
      history.current = history.current.slice(0, historyIdx.current + 1);
      history.current.push({ nodes: ns, edges: es });
      if (history.current.length > 60) history.current.shift();
      historyIdx.current = history.current.length - 1;
      lastHistPush.current = Date.now();
    };
    if (!throttle) {
      if (histTimer.current) {
        clearTimeout(histTimer.current);
        histTimer.current = null;
      }

      doPush();
      return;
    }

    if (Date.now() - lastHistPush.current > 1500) doPush();
    else {
      if (histTimer.current) clearTimeout(histTimer.current);
      histTimer.current = setTimeout(() => {
        histTimer.current = null;
        doPush();
      }, 1500);
    }
  }, []);

  const commit = useCallback(
    (ns: Node[], es: Edge[], throttleHist = false) => {
      if (!authReadyRef.current) return; // no mutation before authenticated identity is stable
      if (publishOpenRef.current) return; // no graph mutation while a publish is open/in flight
      setNodes(ns);
      setEdges(es);
      pushHistory(ns, es, throttleHist);
      scheduleSave(ns, es);
    },
    [pushHistory, scheduleSave],
  );

  const restoreHistory = (h: { nodes: Node[]; edges: Edge[] }) => {
    if (histTimer.current) {
      clearTimeout(histTimer.current);
      histTimer.current = null;
    }

    const current = nodesRef.current,
      es = edgesRef.current;
    // History cannot reintroduce an unavailable kind after its deletion was saved.
    // Keep every unrelated historical edit and discard only blocked restorations.
    const restorable = h.nodes.flatMap((node) => {
      const existing = current.find((n) => n.id === node.id);
      if (existing?.data.kind === node.data.kind || canCreateNode(catalog, String(node.data.kind))) return [node];
      return existing ? [existing] : [];
    });
    const retained = new Set(restorable.map((node) => node.id));
    h = { nodes: restorable, edges: h.edges.filter((edge) => retained.has(edge.source) && retained.has(edge.target)) };
    const signature = (n: Node, edges: Edge[]) => {
      const d = n.data;
      return canonicalDraftValue([
        {
          kind: d.kind,
          modelId: d.modelId ?? null,
          prompt: d.prompt ?? "",
          parameters: d.parameters ?? {},
          assetId: d.assetId ?? null,
        },
        edges.filter((e) => e.target === n.id).map((e) => [e.source, e.sourceHandle ?? null, e.targetHandle ?? null]),
      ]);
    };
    const changed = h.nodes.filter((n) => {
      const old = current.find((x) => x.id === n.id);
      return !old || signature(old, es) !== signature(n, h.edges);
    });
    const affected = new Set(changed.flatMap((n) => [n.id, ...related(n.id, [...es, ...h.edges], "down")]));
    const runtimeKeys = [
      "run",
      "outputRun",
      "latestSucceededRun",
      "outputUrl",
      "outputDownloadUrl",
      "outputKind",
      "outputText",
      "outputMediaUrl",
      "stale",
      "runReadError",
      "uploadResolved",
      "assetVersions",
      "capabilityAsset",
    ];
    const ns = h.nodes.map((n) => {
      const now = current.find((x) => x.id === n.id);
      const data = { ...n.data };
      if (now) for (const key of runtimeKeys) data[key] = now.data[key];
      if (data.kind === "upload" && (!now || now.data.assetId !== data.assetId)) {
        data.outputUrl = null;
        data.outputDownloadUrl = null;
        data.outputKind = null;
        data.outputMediaUrl = null;
        data.uploadResolved = false;
        data.assetVersions = [];
      }

      // History restores graph edits, never output currency. Server invalidation
      // is monotonic until a new run; Undo must not resurrect an old fresh flag.
      if (affected.has(n.id) && (data.outputUrl || data.outputText)) data.stale = true;
      return { ...n, data };
    });
    closeConnectionMenu();
    nodesRef.current = ns;
    edgesRef.current = h.edges;
    setNodes(ns);
    setEdges(h.edges);
    scheduleSave(ns, h.edges);
    // Restored input nodes need fresh server resolution, not a historical URL.
    // Never revive generated freshness or descendant outputs from Undo.
    const restoreContext = JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]);
    for (const n of ns.filter((n) => n.data.kind === "upload" && n.data.assetId && !n.data.uploadResolved)) {
      const assetId = String(n.data.assetId);
      void flushNow()
        .then((saved) => (saved ? studio.getWorkflow(workflowId) : null))
        .then((result) => {
          if (
            !authReadyRef.current ||
            publishOpenRef.current ||
            restoreContext !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
          )
            return;
          const resolved = result?.uploadAssets?.[assetId];
          if (!resolved || !resolved.url || !["image", "video", "audio", "document", "midi"].includes(resolved.kind))
            return;
          const hydrate = (current: Node[]) =>
            current.map((node) => {
              if (!(node.id === n.id && node.data.kind === "upload" && node.data.assetId === assetId)) return node;
              const vids = Array.isArray(node.data.assetVersionIds)
                ? (node.data.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string")
                : [];
              const metas = vids
                .map((id) => result?.uploadAssets?.[id])
                .filter((m): m is UploadAssetMetadata => !!m && !!m.url && m.kind === "image");
              if (!metas.some((m) => m.id === resolved.id)) metas.push(resolved);
              return {
                ...node,
                data: {
                  ...node.data,
                  outputUrl: resolved.url,
                  outputMediaUrl: resolved.mediaUrl ?? null,
                  outputKind: resolved.kind,
                  capabilityAsset: resolved.capabilityAsset,
                  uploadResolved: true,
                  assetVersions: metas,
                },
              };
            });
          nodesRef.current = hydrate(nodesRef.current);
          setNodes((current) => hydrate(current));
        })
        .catch(() => {});
    }
  };

  const undo = () => {
    if (uploadBusyRef.current) return;
    if (!authReadyRef.current) return;
    if (histTimer.current) {
      clearTimeout(histTimer.current);
      histTimer.current = null;
      pushHistory(nodesRef.current, edgesRef.current);
    }

    if (historyIdx.current <= 0) return;
    historyIdx.current -= 1;
    const h = history.current[historyIdx.current];
    restoreHistory(h);
  };
  const redo = () => {
    if (uploadBusyRef.current) return;
    if (!authReadyRef.current) return;
    if (histTimer.current) {
      clearTimeout(histTimer.current);
      histTimer.current = null;
      pushHistory(nodesRef.current, edgesRef.current);
      return;
    }

    if (historyIdx.current >= history.current.length - 1) return;
    historyIdx.current += 1;
    const h = history.current[historyIdx.current];
    restoreHistory(h);
  };

  // ---- node callbacks ----
  const saveAssetToFiles = useCallback(
    async (assetId: string) => {
      if (catalog?.files?.reuseEnabled !== true || saveInFlight.current.has(assetId)) return;
      saveInFlight.current.add(assetId);
      setSaveBusyIds((s) => ({ ...s, [assetId]: true }));
      try {
        const result = await api<{ asset: { id: string; name: string }; deduplicated?: boolean }>(
          `/api/studio/assets/${encodeURIComponent(assetId)}/save-to-files`,
          { method: "POST", body: JSON.stringify({}) },
        );
        toast(
          result.deduplicated
            ? t("この出力はすでにファイルに保存されています。")
            : t("ファイルに保存しました。ファイルから入力として使えます。"),
        );
      } catch (error: any) {
        toast(error.message ?? t("ファイルを保存できませんでした。"), true);
      } finally {
        saveInFlight.current.delete(assetId);
        setSaveBusyIds((s) => ({ ...s, [assetId]: false }));
      }
    },
    [catalog],
  );
  nodeCallbacks.onSaveOutput = (id: string) => {
    const node = nodesRef.current.find((n) => n.id === id);
    const runOut = (node?.data.run as Run | undefined)?.output as
      { assets?: Array<{ id: string; stale?: boolean }> } | undefined;
    const asset = (runOut?.assets ?? []).find((a) => a.stale);
    if (!asset) {
      toast(t("保存できる出力がありません。"), true);
      return;
    }

    void saveAssetToFiles(asset.id);
  };
  nodeCallbacks.onChooseUpload = (id: string) => {
    if (
      !authReadyRef.current ||
      publishOpenRef.current ||
      !nodesRef.current.some((n) => n.id === id && n.data.kind === "upload")
    )
      return;
    if (uploadBusyRef.current) {
      toast(t("アップロードが終わるまでお待ちください。"));
      return;
    }

    pendingUploadNode.current = id;
    fileInput.current?.click();
  };
  // VID playback recovery: a run read freshly signs retained asset URLs
  // (signedGetUrl 3600 at DTO build), so re-reading the node's SHOWN run
  // heals a stale presigned URL. Same run id, same pinned asset via the
  // shared resolver - never a latest-run substitution, history untouched.
  // Fire-and-forget with a player-supplied nonce: every validation lives at
  // ONE place - the state updater - which re-reads the CURRENT node (shown
  // run id, pin, and the currently resolved asset id, unpinned included)
  // and no-ops on any mismatch, so a stale or superseded request can never
  // write. The context epoch (monotonic, bumped on workflow change and
  // unmount) rejects requests that outlive their context, including ABA.
  // The fresh URL and the nonce travel together in the node data; the
  // player recognizes its heal by the nonce, so no acknowledgement
  // handshake is needed and an optimistic return value cannot exist.
  nodeCallbacks.onRefreshOutputUrl = useCallback(async (id: string, nonce: number): Promise<void> => {
    const shownOf = (x: Node) =>
      (((x.data as any).outputRun === undefined ? x.data.run : (x.data as any).outputRun) ?? null) as Run | null;
    const pinOf = (x: Node) => (x.data as any).selectedAssetId as string | undefined;
    const assetIdOf = (x: Node): string | undefined => {
      const r = shownOf(x);
      if (!r?.id) return undefined;
      const sel = resolveSelectedAsset(r, pinOf(x), x.data.kind);
      return sel.status === "ok" ? ((sel.asset as any)?.id as string | undefined) : undefined;
    };
    const e0 = ctxEpoch.current;
    const wf0 = workflowIdRef.current;
    const n0 = nodesRef.current.find((x) => x.id === id);
    if (!n0) return;
    const shown0 = shownOf(n0);
    if (!shown0?.id) return;
    const pin0 = pinOf(n0);
    const assetId0 = assetIdOf(n0);
    if (!assetId0) return;
    let fresh: Run;
    try {
      fresh = (await studio.getRun(shown0.id)).run;
    } catch {
      return;
    }

    if (ctxEpoch.current !== e0 || workflowIdRef.current !== wf0) return;
    if (!fresh || fresh.id !== shown0.id) return;
    const sel = resolveSelectedAsset(fresh, pin0, n0.data.kind);
    const asset = sel.status === "ok" ? sel.asset : null;
    if (!asset?.url || (asset as any)?.id !== assetId0) return;
    const url = asset.url as string;
    setNodes((ns) =>
      ns.map((x) => {
        if (x.id !== id) return x;
        // The single validation point, executed whenever this updater finally
        // runs: the LIVE workflow ref (synced during render, before queued
        // updaters) and the monotonic epoch reject writes that land during or
        // after a context transition; the CURRENT node's shown run, pin and
        // resolved asset id (pinned or not) reject a superseded selection.
        if (workflowIdRef.current !== wf0 || ctxEpoch.current !== e0) return x;
        if (shownOf(x)?.id !== shown0.id || pinOf(x) !== pin0 || assetIdOf(x) !== assetId0) return x;
        return {
          ...x,
          data: {
            ...x.data,
            ...((x.data as any).outputRun === undefined ? { run: fresh } : { outputRun: fresh }),
            outputUrl: url,
            outputDownloadUrl: (asset as any).downloadUrl ?? null,
            outputRefreshNonce: nonce,
          },
        };
      }),
    );
  }, []);
  nodeCallbacks.models = useMemo(() => catalog?.models ?? [], [catalog]);
  nodeCallbacks.busyNodes = busyNodes;

  const markDownstreamStale = useCallback((id: string, ns: Node[], es: Edge[]) => {
    const down = new Set(related(id, es, "down"));
    return ns.map((n) =>
      down.has(n.id) && ((n.data as any).outputUrl || (n.data as any).outputText)
        ? { ...n, data: { ...n.data, stale: true } }
        : n,
    );
  }, []);

  // edits invalidate the node's own result too (it no longer reflects its inputs), not only downstream
  const markSelfAndDownstreamStale = useCallback(
    (id: string, ns: Node[]): Node[] => {
      const marked = markDownstreamStale(id, ns, edgesRef.current);
      return marked.map((n) => {
        if (n.id !== id) return n;
        const d = n.data as FlowNodeData;
        return d.outputUrl || d.outputText ? { ...n, data: { ...d, stale: true } } : n;
      });
    },
    [markDownstreamStale],
  );

  nodeCallbacks.onRename = (id, label, context) => {
    if (
      !authReadyRef.current ||
      publishOpenRef.current ||
      uploadBusyRef.current ||
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
    )
      return;
    const value = label.trim().slice(0, 200);
    if (!value || !nodesRef.current.some((n) => n.id === id)) return;
    const next = nodesRef.current.map((n) => (n.id === id ? { ...n, data: { ...n.data, label: value } } : n));
    nodesRef.current = next;
    pushHistory(next, edgesRef.current);
    scheduleSave(next, edgesRef.current);
    setNodes(next);
  };

  nodeCallbacks.onPromptChange = useCallback(
    (id: string, prompt: string) => {
      setNodes((ns) => {
        // HST: prompt edits drop mention bindings (HST restore can introduce
        // them; the web has no mention-editing UI). Server parsePromptReferences
        // validates mention offsets against the prompt EXACTLY, so keeping stale
        // bindings here would make every later graph save fail invalid_mentions.
        // This matches the server remap contract's fallback: the binding drops,
        // the user's exact text stays.
        const next = markSelfAndDownstreamStale(
          id,
          ns.map((n) => {
            if (n.id !== id) return n;
            const data = { ...n.data, prompt };
            delete (data as { promptReferences?: unknown }).promptReferences;
            return { ...n, data };
          }),
        );
        pushHistory(next, edgesRef.current, true);
        scheduleSave(next, edgesRef.current);
        return next;
      });
    },
    [markSelfAndDownstreamStale, pushHistory, scheduleSave],
  );

  nodeCallbacks.onModelChange = useCallback(
    (id: string, modelId: string, context: string) => {
      const node = nodesRef.current.find((n) => n.id === id);
      const model = catalog?.models.find((m) => m.id === modelId && m.kind === node?.data.kind);
      if (
        !authReady ||
        publishOpenRef.current ||
        uploadBusyRef.current ||
        !workflow ||
        workflow.id !== workflowId ||
        context !== JSON.stringify([userId, workflowId, inputOperationEpoch.current]) ||
        !node ||
        node.data.modelId === modelId ||
        !model ||
        model.executable === false ||
        model.disabledReason ||
        !modelCreatable(model)
      )
        return;
      // Touch selection closes the portaled menu and clicks the node in the same
      // event. Publish the new graph ref before that selection/focus callback can
      // read it. Keep history/save side effects out of React's state updater.
      const next = markSelfAndDownstreamStale(
        id,
        nodesRef.current.map((n) =>
          n.id === id
            ? {
                ...n,
                data: {
                  ...n.data,
                  modelId,
                  parameters: switchModelConfiguration(n.data.modelId, model, n.data.parameters),
                },
              }
            : n,
        ),
      );
      const edited = next.find((n) => n.id === id);
      if (edited) rememberNodeConfig(userIdRef.current, edited.data as FlowNodeData, catalog?.models ?? []);
      nodesRef.current = next;
      setNodes(next);
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
    },
    [markSelfAndDownstreamStale, pushHistory, scheduleSave, catalog, authReady, workflow, workflowId, userId],
  );

  nodeCallbacks.onParamsChange = useCallback(
    (
      id: string,
      changes: Record<string, unknown>,
      context: string | undefined,
      modelId: string | undefined,
      discrete = false,
    ) => {
      if (
        !authReadyRef.current ||
        publishOpenRef.current ||
        uploadBusyRef.current ||
        !workflow ||
        workflow.id !== workflowId ||
        context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]) ||
        !nodesRef.current.some((n) => n.id === id && n.data.modelId === modelId)
      )
        return;
      const next = markSelfAndDownstreamStale(
        id,
        nodesRef.current.map((n) => {
          if (n.id !== id) return n;
          const params = normalizedAdvancedParameters(
            catalog?.models.find((m) => m.id === n.data.modelId),
            (n.data as FlowNodeData).parameters,
          );
          for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) delete params[key];
            else params[key] = value;
          }

          return { ...n, data: { ...n.data, parameters: Object.keys(params).length ? params : undefined } };
        }),
      );
      const edited = next.find((n) => n.id === id);
      if (edited) rememberNodeConfig(userIdRef.current, edited.data as FlowNodeData, catalog?.models ?? []);
      if (discrete && histTimer.current) pushHistory(nodesRef.current, edgesRef.current);
      nodesRef.current = next;
      setNodes(next);
      pushHistory(next, edgesRef.current, !discrete);
      scheduleSave(next, edgesRef.current);
    },
    [markSelfAndDownstreamStale, pushHistory, scheduleSave, workflow, workflowId, catalog],
  );

  nodeCallbacks.onParamChange = (id, key, value, context, modelId) =>
    nodeCallbacks.onParamsChange(id, { [key]: value }, context, modelId);

  const pickRunAsset = (run: Run | null | undefined, selectedAssetId?: unknown, kind?: unknown) => {
    const r = resolveSelectedAsset(run, selectedAssetId, kind);
    return r.status === "ok" ? r.asset : undefined;
  };
  const assetPinBroken = (run: Run | null | undefined, selectedAssetId?: unknown, kind?: unknown) =>
    resolveSelectedAsset(run, selectedAssetId, kind).status === "pin_broken";

  // HIS: pin a history run as the node's displayed + dispatch-bound output.
  // run=null clears the pin (latest becomes current again). No stale cascade:
  // produced outputs are never invalidated by switching the pin.
  // HST: clicking a history version restores that generation's recorded
  // configuration (model/prompt/parameters/mention bindings) into the node in
  // the SAME undoable commit as the pin change (user request 2026-11-09:
  // selecting v1/v2 loads the configurations and prompts it used). This
  // intentionally replaces the previous preserve-newer-edits behavior ON
  // SELECTION ONLY; plain editing is untouched and undo recovers both the
  // previous config and the previous selection. No run is started and nothing
  // is charged - a later manual run simply quotes the restored config.
  nodeCallbacks.onSelectRun = (id: string, run: Run | null, context?: string, configRun?: Run | null) => {
    if (
      !authReadyRef.current ||
      publishOpenRef.current ||
      uploadBusyRef.current ||
      !workflow ||
      workflow.id !== workflowId ||
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
    )
      return;
    // Resolve the config restore BEFORE the commit. Honest fallbacks, never a
    // fabrication and never an unverifiable write: (1) legacy run without a
    // valid recorded snapshot -> pin only, with a notice; (2) recorded model
    // carries an id and the catalog is NOT loaded -> the id cannot be verified,
    // pin only, with a notice (graph-save validates model ids against the
    // catalog; writing an unverifiable id could make every later save fail);
    // (3) recorded model no longer in the CURRENT catalog -> pin only, with a
    // notice. Substituting a different model silently is never done.
    const cfg = configRun?.config ?? null;
    const nodeKind = nodesRef.current.find((n) => n.id === id)?.data.kind;
    let restore: RunConfig | null = null;
    let restoreNotice: string | null = null;
    if (configRun) {
      if (!cfg || (nodeKind && cfg.kind !== nodeKind)) {
        restoreNotice = t("この履歴の設定は記録されていません。出力のみ切り替えます。");
      } else if (cfg.modelId) {
        const models = catalog?.models;
        if (!models) {
          restoreNotice = t(
            "モデル一覧を確認できないため、設定は復元されませんでした。出力のみ切り替えます。モデル一覧の読み込み後に選び直してください。",
          );
        } else if (!models.some((m) => m.id === cfg.modelId && m.kind === cfg.kind)) {
          restoreNotice = t("この履歴のモデルは現在選択できないため、設定は復元されません。出力のみ切り替えます。");
        } else {
          restore = cfg;
        }
      } else {
        restore = cfg;
      }
    }

    // Single-shot commit: pushHistory/scheduleSave are side effects and must
    // not live inside a setNodes updater. StrictMode double-invokes updaters;
    // the second throttled push arms the history timer, and an immediate Undo
    // then flushes the just-restored state as a DUPLICATE top entry and lands
    // on it instead of the pre-select state (HIS disposable-env finding
    // 2026-11-09). Ref-based publish-then-render matches the other commits.
    {
      const next = nodesRef.current.map((n) => {
        if (n.id !== id) return n;
        const source = retainedOutputRun(run ?? (n.data.latestSucceededRun as Run | null), n.data.kind);
        const prevAssetSel = typeof n.data.selectedAssetId === "string" ? n.data.selectedAssetId : undefined;
        // Intent vs broken pin (mock review): switching to a DIFFERENT history
        // run is an intentional change - a pin naming an asset that is not a
        // member of the newly selected run resets silently (it belongs to the
        // previous run). Only a pin that IS a member of this run but is no
        // longer usable fails closed with a reselect message.
        const pinIsMember = !!prevAssetSel && !!source?.output?.assets?.some((a) => a.id === prevAssetSel);
        const effectivePin = prevAssetSel && pinIsMember ? prevAssetSel : undefined;
        const asset = pickRunAsset(source, effectivePin, n.data.kind);
        const data: Record<string, unknown> = {
          ...n.data,
          outputRun: source,
          runReadError:
            run && !source
              ? t("選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。")
              : assetPinBroken(source, effectivePin, n.data.kind)
                ? t("選択した出力は利用できません。出力を選び直してください。")
                : null,
          outputUrl: asset?.url ?? null,
          outputDownloadUrl: asset?.downloadUrl ?? null,
          outputKind: asset?.kind ?? null,
          outputText: source?.output?.text ?? null,
          stale: source ? source.stale === true || asset?.stale === true : false,
        };
        if (run) data.selectedRunId = run.id;
        else delete (data as { selectedRunId?: string }).selectedRunId;
        // VED (HIS v17 defect 5): this callback IS the deliberate
        // history-selection producer. Assert the run-bound intent marker
        // with the pin so the server's VED-version fence can distinguish a
        // deliberate older-render selection from an automatic latest-output
        // change; clearing the pin clears the marker. Marker = intent, not
        // proof - the server still validates it names the pinned run.
        if (n.data.kind === "video_edit") {
          if (run) data.vedHistoricalSelection = run.id;
          else delete (data as { vedHistoricalSelection?: string }).vedHistoricalSelection;
        }

        // The asset pin is per-run: keep it only while it names an output of
        // the run now shown; otherwise fall back to that run's first output.
        // Keep the pin only when it stays a member of the newly shown run and
        // still resolves; a non-member pin is dropped (intentional run switch).
        if (!(effectivePin && asset?.id === effectivePin))
          delete (data as { selectedAssetId?: string }).selectedAssetId;
        // HST: restore the selected generation's recorded config. Set/delete
        // semantics mirror how the pickers write these fields; the run's own
        // snapshot is the ONLY source, so nothing is guessed.
        if (restore) {
          if (restore.modelId) data.modelId = restore.modelId;
          else delete (data as { modelId?: string }).modelId;
          if (restore.prompt) data.prompt = restore.prompt;
          else delete (data as { prompt?: string }).prompt;
          if (restore.parameters && Object.keys(restore.parameters).length) data.parameters = restore.parameters;
          else delete (data as { parameters?: Record<string, unknown> }).parameters;
          if (restore.promptReferences !== undefined)
            (data as { promptReferences?: unknown }).promptReferences = restore.promptReferences;
          else delete (data as { promptReferences?: unknown }).promptReferences;
        }

        return { ...n, data };
      });
      nodesRef.current = next;
      pushHistory(next, edgesRef.current, true);
      setNodes(next);
      scheduleSave(next, edgesRef.current);
    }
    if (restoreNotice) toast(restoreNotice);
    // HST: reconcile the stale marker after an exact config restore without a
    // reload. The server owns output currency (nodeSemanticHash over the
    // PERSISTED graph), so: flush this save, refetch this node's history, then
    // adopt the fresh stale flags. The reconcile writes runtime-only fields and
    // only while the node still holds EXACTLY what this commit wrote - a later
    // edit (new prompt/parameters object, different pin) keeps its own marking.
    // Best-effort: a failed save or refetch simply keeps the marker until the
    // next natural refresh.
    if (restore) {
      const restored = restore;
      void (async () => {
        if (!(await flushNow())) return;
        let fresh: Run[];
        try {
          fresh = (await studio.nodeRuns(workflowId, id)).runs;
        } catch {
          return;
        }

        if (context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])) return;
        // Publish-then-render order matches onAnnotatedRun; the map runs on
        // nodesRef so no side effect lives inside the state updater.
        const next = nodesRef.current.map((n) => {
          if (n.id !== id) return n;
          const d = n.data as FlowNodeData & Record<string, unknown>;
          const pinNow = typeof d.selectedRunId === "string" ? d.selectedRunId : null;
          if (
            (d.modelId ?? null) !== (restored.modelId ?? null) ||
            (d.prompt ?? "") !== restored.prompt ||
            d.parameters !== restored.parameters ||
            pinNow !== (run?.id ?? null)
          )
            return n; // user moved on
          const shown = (d.outputRun as Run | null | undefined) ?? null;
          const freshShown = shown ? fresh.find((r) => r.id === shown.id) : null;
          const current = freshShown ?? (pinNow ? fresh.find((r) => r.id === pinNow) : fresh[0]);
          if (!current) return n;
          return {
            ...n,
            data: {
              ...d,
              stale: current.stale === true || current.output?.assets?.[0]?.stale === true,
              ...(freshShown ? { outputRun: freshShown } : {}),
            },
          };
        });
        nodesRef.current = next;
        setNodes(next);
      })();
    }
  };

  // IMG multi-output: pin which asset of the shown run the node displays and
  // binds downstream. assetId=null clears the pin (first output = default).
  // Switching re-quotes via the edit signature; the server binds exactly this
  // asset and fails closed if it is no longer available.
  nodeCallbacks.onSelectAsset = (id: string, assetId: string | null, context?: string) => {
    if (
      !authReadyRef.current ||
      publishOpenRef.current ||
      uploadBusyRef.current ||
      !workflow ||
      workflow.id !== workflowId ||
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
    )
      return;
    setNodes((ns) => {
      const next = ns.map((n) => {
        if (n.id !== id) return n;
        const source = (n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as Run | null | undefined;
        const asset = pickRunAsset(source, assetId ?? undefined);
        if (assetId && asset?.id !== assetId) return n; // pin must name an output of the shown run
        const data: Record<string, unknown> = {
          ...n.data,
          outputUrl: asset?.url ?? null,
          outputDownloadUrl: asset?.downloadUrl ?? null,
          outputKind: asset?.kind ?? null,
          stale: source ? source.stale === true || asset?.stale === true : n.data.stale,
        };
        if (assetId) data.selectedAssetId = assetId;
        else delete (data as { selectedAssetId?: string }).selectedAssetId;
        return { ...n, data };
      });
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  };

  // ANN (ADS-91): annotation saves publish through the awaited expectedVersion
  // path (flushNow): a conflict/failure is reported, never silently dropped.
  const annGuard = (id: string, context?: string): boolean =>
    !!authReadyRef.current &&
    !publishOpenRef.current &&
    !uploadBusyRef.current &&
    !!workflow &&
    workflow.id === workflowId &&
    context === JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]) &&
    nodesRef.current.some((n) => n.id === id);

  nodeCallbacks.onAnnotatedRun = async (id: string, run: Run, context?: string): Promise<boolean> => {
    if (!annGuard(id, context)) return false;
    // Hydrate the shared authoritative history before publishing this selection.
    // Its numbered run DTO is not the minimal annotation-create response.
    let history: Run[];
    try {
      history = (await studio.nodeRuns(workflowId, id)).runs;
    } catch {
      return false;
    }

    const saved = history.find((r) => r.id === run.id);
    if (!saved || !annGuard(id, context)) return false;
    run = saved;
    const next = nodesRef.current.map((n) => {
      if (n.id !== id) return n;
      const source = retainedOutputRun(run, n.data.kind);
      const asset = source?.output?.assets?.[0];
      const data: Record<string, unknown> = {
        ...n.data,
        outputRun: source,
        latestSucceededRun: source,
        runReadError: !source ? t("選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。") : null,
        outputUrl: asset?.url ?? null,
        outputDownloadUrl: asset?.downloadUrl ?? null,
        outputKind: asset?.kind ?? null,
        outputText: source?.output?.text ?? null,
        stale: source ? source.stale === true || asset?.stale === true : false,
        selectedRunId: run.id,
      };
      // IMG multi-output: the new version replaces any prior single-asset pick.
      delete (data as { selectedAssetId?: string }).selectedAssetId;
      // VED (HIS v17 defect 5 + v18/v19 auto-publication findings): this
      // callback serves annotation saves and the VED panel's AUTOMATIC
      // post-render publication - NEITHER is a historical selection, so
      // this producer NEVER asserts the intent marker. Both obey the
      // server's current-VED-version fence (pass on document version or
      // fail ved_output_stale); the ONLY marker producer is the explicit
      // HistoryStrip pin handler above (onSelectRun). Any older marker is
      // always dropped here because the pin just changed.
      delete (data as { vedHistoricalSelection?: string }).vedHistoricalSelection;
      return { ...n, data };
    });
    nodesRef.current = next;
    pushHistory(next, edgesRef.current, true);
    setNodes(next);
    scheduleSave(next, edgesRef.current);
    return flushNow();
  };

  nodeCallbacks.onAnnotatedUpload = (id: string, asset: Asset, context?: string): Promise<boolean> => {
    if (!annGuard(id, context)) return Promise.resolve(false);
    const cur = nodesRef.current.find((n) => n.id === id);
    if (!cur || cur.data.kind !== "upload") return Promise.resolve(false);
    const next = nodesRef.current.map((n) => {
      if (n.id !== id || n.data.kind !== "upload") return n;
      const prevAssetId = typeof n.data.assetId === "string" ? n.data.assetId : null;
      const known = Array.isArray(n.data.assetVersionIds)
        ? (n.data.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string")
        : prevAssetId
          ? [prevAssetId]
          : [];
      const versions = known.includes(asset.id) ? known : [...known, asset.id];
      const metas = (Array.isArray(n.data.assetVersions) ? n.data.assetVersions : []).filter((m) => m.id !== asset.id);
      metas.push({
        id: asset.id,
        kind: "image",
        name: asset.name,
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        url: asset.url,
        mediaUrl: asset.mediaUrl,
        capabilityAsset: asset.capabilityAsset,
      });
      return {
        ...n,
        data: {
          ...n.data,
          assetId: asset.id,
          assetVersionIds: versions,
          assetVersions: metas,
          outputUrl: asset.url,
          outputMediaUrl: asset.mediaUrl ?? null,
          outputKind: "image",
          capabilityAsset: asset.capabilityAsset,
          uploadResolved: true,
        },
      };
    });
    const marked = markDownstreamStale(id, next, edgesRef.current);
    nodesRef.current = marked;
    pushHistory(marked, edgesRef.current, true);
    setNodes(marked);
    scheduleSave(marked, edgesRef.current);
    return flushNow();
  };

  // Switching an upload node's displayed version re-binds assetId (execution
  // resolves assetId directly) and marks downstream stale, like an upload swap.
  nodeCallbacks.onSelectUploadVersion = (id: string, assetId: string, context?: string) => {
    if (!annGuard(id, context)) return;
    const cur = nodesRef.current.find((n) => n.id === id);
    if (!cur || cur.data.kind !== "upload") return;
    const meta = (Array.isArray(cur.data.assetVersions) ? cur.data.assetVersions : []).find((m) => m.id === assetId);
    if (!meta || !meta.url) return;
    const next = nodesRef.current.map((n) => {
      if (n.id !== id || n.data.kind !== "upload") return n;
      const versions = Array.isArray(n.data.assetVersionIds)
        ? (n.data.assetVersionIds as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      return {
        ...n,
        data: {
          ...n.data,
          assetId,
          assetVersionIds: versions.includes(assetId) ? versions : [...versions, assetId],
          outputUrl: meta.url ?? null,
          outputMediaUrl: meta.mediaUrl ?? null,
          outputKind: meta.kind,
          capabilityAsset: meta.capabilityAsset,
          uploadResolved: true,
        },
      };
    });
    const marked = markDownstreamStale(id, next, edgesRef.current);
    nodesRef.current = marked;
    pushHistory(marked, edgesRef.current, true);
    setNodes(marked);
    scheduleSave(marked, edgesRef.current);
  };

  nodeCallbacks.onDelete = useCallback((id: string) => {
    if (uploadBusyRef.current) {
      toast(t("アップロードが終わるまでお待ちください。"));
      return;
    }

    const target = nodesRef.current.find((n) => n.id === id);
    if (!target) return;
    setDeleteConfirm({ nodes: [target], edges: edgesRef.current.filter((e) => e.source === id || e.target === id) });
  }, []);

  // Single graph/history transaction after the user confirms in the dialog.
  const performDelete = useCallback(
    async (removedNodes: Node[], removedEdges: Edge[]) => {
      const ids = new Set(removedNodes.map((n) => n.id)),
        edgeIds = new Set(removedEdges.map((e) => e.id));
      let ns = nodesRef.current;
      for (const id of ids) ns = markDownstreamStale(id, ns, edgesRef.current);
      for (const e of edgesRef.current.filter((e) => edgeIds.has(e.id))) ns = markSelfAndDownstreamStale(e.target, ns);
      ns = ns.filter((n) => !ids.has(n.id));
      const es = edgesRef.current.filter((e) => !edgeIds.has(e.id) && !ids.has(e.source) && !ids.has(e.target));
      // Panel close/focus can synchronously emit ReactFlow selection changes.
      // Publish the deleted graph to those callbacks before the React render.
      nodesRef.current = ns;
      edgesRef.current = es;
      commit(ns, es);
    },
    [commit, markDownstreamStale, markSelfAndDownstreamStale, workflowId, t],
  );

  // ---- run execution: fresh quotes -> immediate sequential topo runs (no pre-run dialog) ----
  const setNodeRun = useCallback((id: string, patch: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  }, []);

  const setBusy = useCallback((id: string, on: boolean) => {
    setBusyNodes((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  }, []);

  const applyTerminal = useCallback(
    (nodeId: string, run: Run): boolean | "historical" => {
      if (run.status === "succeeded") {
        const asset = run.output?.assets?.[0];
        const completed = nodesRef.current.map((n) =>
          n.id !== nodeId
            ? n
            : {
                ...n,
                data: {
                  ...n.data,
                  run,
                  latestSucceededRun: run,
                  runReadError: null,
                  ...(n.data.selectedRunId
                    ? {}
                    : {
                        outputRun: run,
                        stale: run.stale === true || !!asset?.stale,
                        outputUrl: asset?.url ?? null,
                        outputDownloadUrl: asset?.downloadUrl ?? null,
                        outputKind: asset?.kind ?? null,
                        outputText: run.output?.text ?? null,
                        selectedAssetId: undefined, // a fresh run's outputs supersede any prior asset pin
                      }),
                },
              },
        );
        // FLS: surface the newly stored output asset in an open Files panel
        // without a browser reload - same invalidation the upload path uses.
        if (asset) setFilesVersion((v) => v + 1);
        if (run.storageBlocked)
          toast(
            t("保存容量を超過したため、結果を保存できませんでした。課金は実使用量のみです。プランを確認してください。"),
            true,
          );
        // new upstream output invalidates downstream results (non-destructive: flag only)
        const next = markDownstreamStale(nodeId, completed, edgesRef.current);
        // Publish terminal output before the next scoped node validates its inputs.
        nodesRef.current = next;
        setNodes(next);
        return true;
      }

      setNodeRun(nodeId, { run, runReadError: null });
      // refund is claimed only when the server reports billingStatus=refunded; never assumed
      toast(
        run.billingStatus === "refunded"
          ? t("生成に失敗しました。クレジットは返却されました。")
          : run.billingStatus === "none"
            ? t("生成に失敗しました。この実行ではクレジットは消費されていません。")
            : t("生成に失敗しました。クレジットの状況は残高・履歴で確認してください。"),
        true,
      );
      return false;
    },
    [setNodeRun, markDownstreamStale],
  );

  const restoredPolls = useRef(new Map<string, { runId: string; token: symbol; epoch: number; lifetime: number }>());
  const restoredPollLifetime = useRef(0);
  const stoppedRestoredPolls = useRef(new Set<string>());
  useEffect(() => {
    restoredPollLifetime.current += 1;
    restoredPolls.current.clear();
    stoppedRestoredPolls.current.clear();
    return () => {
      restoredPollLifetime.current += 1;
      restoredPolls.current.clear();
    };
  }, [workflowId, userId]);
  // Read-only recovery of a restored attempt. Never quote, authorize or resend.
  useEffect(() => {
    for (const node of contentNodes) {
      const initial = node.data.run as Run | null | undefined;
      if (
        !initial ||
        stoppedRestoredPolls.current.has(initial.id) ||
        !["queued", "running"].includes(initial.status) ||
        activeRunLocks.current.has(node.id)
      )
        continue;
      const prior = restoredPolls.current.get(node.id);
      if (
        prior?.runId === initial.id &&
        prior.epoch === epoch.current &&
        prior.lifetime === restoredPollLifetime.current
      )
        continue;
      const lifetime = restoredPollLifetime.current,
        loadEpoch = epoch.current,
        identity = userIdRef.current;
      const token = Symbol(initial.id);
      const live = () =>
        lifetime === restoredPollLifetime.current &&
        loadEpoch === epoch.current &&
        identity === userIdRef.current &&
        authReadyRef.current &&
        !activeRunLocks.current.has(node.id) &&
        nodesRef.current.some(
          (n) =>
            n.id === node.id && n.data.kind === node.data.kind && (n.data.run as Run | undefined)?.id === initial.id,
        );
      restoredPolls.current.set(node.id, { runId: initial.id, token, epoch: loadEpoch, lifetime });
      void (async () => {
        let current = initial,
          failures = 0,
          reads = 0;
        const deadline = Date.now() + 15 * 60 * 1000;
        try {
          while (["queued", "running"].includes(current.status)) {
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(2000 * (failures + 1) + Math.floor(reads / 10) * 1000, 10000)),
            );
            if (!live()) return;
            if (Date.now() >= deadline) throw new Error("run read deadline");
            try {
              current = (await studio.getRun(initial.id)).run;
              failures = 0;
              reads += 1;
            } catch {
              if (++failures < 3) continue;
              throw new Error("run read failed");
            }

            if (!live()) return;
            setNodeRun(node.id, { run: current });
          }

          if (live()) applyTerminal(node.id, current);
        } catch {
          stoppedRestoredPolls.current.add(initial.id);
          if (live()) setNodeRun(node.id, { runReadError: t("実行状態を確認できません。再読み込みしてください。") });
        } finally {
          if (restoredPolls.current.get(node.id)?.token === token) restoredPolls.current.delete(node.id);
        }
      })();
    }
  }, [contentNodes, workflowId, userId, applyTerminal, setNodeRun, t]);

  const runAndWait = useCallback(
    async (
      nodeId: string,
      quoteId: string | null,
      resultAction?: import("../api").ResultActionSelection,
    ): Promise<boolean | "historical" | "mismatch" | "purchase"> => {
      const existing = nodesRef.current.find((n) => n.id === nodeId)?.data.run as Run | undefined;
      if (activeRunLocks.current.has(nodeId) || existing?.status === "queued" || existing?.status === "running") {
        toast(t("このノードは実行中です。完了を待ってください。"), true);
        return false;
      }

      activeRunLocks.current.add(nodeId);
      setBusy(nodeId, true);
      let unknown = false;
      try {
        const { run } = await studio.runNode(workflowId, nodeId, quoteId, newId(), resultAction);
        // HIS: a fresh run becomes the node's output - clear any history pin so
        // the new result displays and binds once it succeeds.
        // Persist the same fresh-run selection transition that the live display
        // applies. Otherwise reload resurrects a prior run's asset/history pin.
        const next = nodesRef.current.map((n) =>
          n.id === nodeId
            ? { ...n, data: freshRunSelection({ ...n.data, run, runReadError: null, stale: run.stale === true }) }
            : n,
        );
        nodesRef.current = next;
        setNodes(next);
        scheduleSave(next, edgesRef.current);
        let current = run;
        let readErrors = 0;
        while (current.status === "queued" || current.status === "running") {
          await new Promise((r) => setTimeout(r, Math.min(2000 * (readErrors + 1), 8000)));
          try {
            current = (await studio.getRun(run.id)).run;
            readErrors = 0;
            setNodeRun(nodeId, { run: current, runReadError: null, stale: current.stale === true });
          } catch (e: any) {
            // a poll read failure says nothing about the server-side run: never fabricate failure or refund
            readErrors += 1;
            const msg = t("実行状態を確認できません（{{error}}）。", { error: e.message ?? t("通信エラー") });
            if (readErrors < 5) {
              setNodeRun(nodeId, { runReadError: msg + t("再試行します。") });
              continue;
            }

            unknown = true;
            setNodeRun(nodeId, {
              runReadError:
                msg + t("サーバーで継続中の可能性があります。残高と履歴で確認するまで再実行しないでください。"),
            });
            toast(t("実行状態を確認できません。完了・失敗のどちらとも判断していません。"), true);
            return false;
          }
        }

        return applyTerminal(nodeId, current);
      } catch (e: any) {
        if (pinComposeNotice(nodeId, e?.code)) return false;
        if (purchaseRouteForCode(e?.code)) {
          setPurchaseReason(e.code);
          setPurchaseOpen(true);
          return "purchase";
        } // CRD: the dialog is the UX - caller must not stack an error toast over it

        if (e?.code === "quote_mismatch") return "mismatch"; // caller re-quotes once against the latest saved graph
        toast(e.message ?? t("実行を開始できませんでした"), true);
        return false;
      } finally {
        // unknown acceptance keeps the node locked: no new paid run until the user reconciles via history/balance
        if (!unknown) {
          activeRunLocks.current.delete(nodeId);
          setBusy(nodeId, false);
        }
      }
    },
    [workflowId, setBusy, setNodeRun, applyTerminal, scheduleSave],
  );

  // Executable per server catalog when loaded; kind fallback otherwise. Utility/input kinds are
  // never quoted or run themselves.
  const isRunnable = useCallback(
    (kind: string): boolean => {
      const t = (catalog?.nodeTypes ?? []).find((x) => x.kind === kind) as { executable?: unknown } | undefined;
      if (t && typeof t.executable === "boolean") return t.executable;
      return RUNNABLE(kind);
    },
    [catalog],
  );

  nodeCallbacks.onResultAction = async (nodeId, actionId, runId, assetId, context) => {
    if (
      !authReadyRef.current ||
      publishOpenRef.current ||
      uploadBusyRef.current ||
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]) ||
      busyNodes.has(nodeId)
    )
      return;
    try {
      const selection = { id: actionId, runId, assetId };
      const { quote } = await studio.quoteNode(workflowId, nodeId, selection);
      if (!quote) throw new Error(t("操作の料金状態を確認できません"));
      await runAndWait(nodeId, quote.id, selection);
    } catch (error: any) {
      toast(error.message ?? t("操作を開始できませんでした"), true);
    }
  };

  const scopeTargets = useCallback(
    (nodeId: string, scope: "one" | "from" | "till"): string[] => {
      if (scope === "one") return [nodeId];
      const ids =
        scope === "from"
          ? [nodeId, ...related(nodeId, edgesRef.current, "down")]
          : [...related(nodeId, edgesRef.current, "up"), nodeId];
      const runnable = ids.filter((id) => {
        const n = nodesRef.current.find((x) => x.id === id);
        return n && isRunnable((n.data as FlowNodeData).kind);
      });
      return topoOrder(runnable, edgesRef.current);
    },
    [isRunnable],
  );

  nodeCallbacks.scopeCount = useCallback(
    (nodeId: string, scope: "one" | "from" | "till") => scopeTargets(nodeId, scope).length,
    [scopeTargets],
  );

  // title autosize: grow the textarea to fit its content (no field-sizing dependency).
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [name, titleEditing]);

  // API v23: compose_recovering (admission stale-blocked, busy) and compose_unavailable
  // (runtime/gated) can come back from quote OR run. Pin the honest notice on the failing
  // preview node so Run disables and the separate 再確認 path becomes reachable; never
  // present quote/run as available. Returns true when the error was a compose state.
  const pinComposeNotice = useCallback((nodeId: string, code: unknown): boolean => {
    if (code !== "compose_recovering" && code !== "compose_unavailable") return false;
    const n = nodesRef.current.find((x) => x.id === nodeId);
    if (!n || (n.data as FlowNodeData).kind !== "preview") return false;
    const notice =
      code === "compose_recovering"
        ? t("合成は現在込み合っています。しばらくしてから再度お試しください。")
        : t("合成機能は現在利用できません。");
    setNodes((ns) => ns.map((x) => (x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: notice } } : x)));
    return true;
  }, []);

  const requestRun = useCallback(
    async (nodeId: string, scope: "one" | "from" | "till") => {
      if (!authReadyRef.current || publishOpenRef.current || uploadBusyRef.current) return;
      // RUN: immutable identity/cancellation guard only - auth, workflow and the operation
      // epoch abort the scope. Graph fields and node run state are deliberately NOT hashed:
      // a scope node's own progress must not count as a user graph change (previously the
      // hash included run status/output, so completing node 1 silently aborted the rest of
      // the scope). Each node's fresh quote below already binds the latest saved graph
      // version, which is where graph-change safety lives.
      const startIdentity = JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]);
      const stillCurrent = () =>
        authReadyRef.current &&
        !publishOpenRef.current &&
        !uploadBusyRef.current &&
        startIdentity === JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]);

      const planIds = scopeTargets(nodeId, scope);
      // OPT: a repeated click while the request is still starting is redundant -
      // the optimistic state is already showing; ignore it quietly.
      if (planIds.some((id) => runRequestActive.current.has(id))) return;
      if (
        planIds.some((id) => {
          const run = nodesRef.current.find((n) => n.id === id)?.data.run as Run | undefined;
          return activeRunLocks.current.has(id) || run?.status === "queued" || run?.status === "running";
        })
      ) {
        toast(t("実行中のノードがあります。完了を待ってください。"), true);
        return;
      }

      if (
        planIds.some((id) => (nodesRef.current.find((n) => n.id === id)?.data.run as Run | undefined)?.composePaused)
      ) {
        toast(t("保存処理を停止しています。再実行せずお待ちください。"), true);
        return;
      }

      const repaired = new Set<string>();
      for (const id of planIds) {
        const n = nodesRef.current.find((n) => n.id === id);
        if (!n) continue;
        const planned = scope === "one" ? new Set<string>() : repaired;
        const checks = checkEdges(
          nodesRef.current,
          edgesRef.current,
          catalog?.models ?? [],
          planned,
          descriptorRef.current,
        );
        const errors = nodePortErrors(
          n,
          checks,
          catalog?.models ?? [],
          nodesRef.current,
          planned,
          descriptorRef.current,
        );
        if (errors.length) {
          toast(errors[0], true);
          return;
        }

        repaired.add(id);
      }

      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node) return;
      const d = node.data as FlowNodeData;
      // preview nodes are not executable themselves, but "till" runs their upstream (Flows parity)
      if (
        !isRunnable(d.kind) &&
        !(d.kind === "preview" && scope === "till") &&
        !(["upload", "text"].includes(d.kind) && scope === "from")
      )
        return;
      if (!d.modelId && d.kind !== "preview" && scope === "one") {
        toast(t("モデルを選択してください。"), true);
        return;
      }

      // OPT: optimistic generating state - the rainbow border and 生成中 spinner
      // appear the moment Run is clicked and clear on every path where no run
      // actually starts (preflight/save/quote failure, purchase dialog, abort).
      // The save -> quote -> run pipeline below is unchanged.
      for (const id of planIds) {
        runRequestActive.current.add(id);
        optimisticRunBusy.current.add(id);
      }

      setBusyNodes((s) => {
        const n = new Set(s);
        for (const id of planIds) n.add(id);
        return n;
      });
      try {
        // 1. flush pending edits so the quote binds the latest saved graph
        const saved = await flushNow();
        if (!saved) {
          toast(t("保存を完了できないため実行できません。保存状態を確認してください。"), true);
          return;
        }

        if (!stillCurrent()) return;
        // 2. quote every target fresh, then execute immediately. No pre-run confirmation
        //    dialog (user request); server-side quote and settlement accounting are unchanged.
        const ids = scopeTargets(nodeId, scope);
        if (!ids.length) {
          toast(t("接続先に実行対象がありません。"), true);
          return;
        }

        const items: { id: string }[] = []; // quotes are taken per node right before its run: the binding includes the workflow save version
        for (const id of ids) {
          try {
            const ndRaw = nodesRef.current.find((x) => x.id === id)?.data as FlowNodeData | undefined;
            // displayNodes-only field: resolve connected text content here so required
            // prompt/text params are satisfied only by usable upstream text (mirrors
            // server effectiveNodePrompt: static text nodes, or current succeeded LLM output)
            const nd = ndRaw
              ? {
                  ...ndRaw,
                  connectedText: edgesRef.current
                    .filter(
                      (e) => e.target === id && ["prompt_context", "structured_context"].includes(e.targetHandle ?? ""),
                    )
                    .map((e) => {
                      const source = nodesRef.current.find((x) => x.id === e.source);
                      const plain = source?.data.kind === "text";
                      const structured =
                        source && e.targetHandle === "structured_context"
                          ? edgeOutputResult(source, e.sourceHandle)
                          : undefined;
                      const text = structured
                        ? JSON.stringify(structured.value)
                        : plain
                          ? String(
                              source?.data.prompt ??
                                (source?.data.parameters as Record<string, unknown> | undefined)?.text ??
                                "",
                            )
                          : e.targetHandle === "structured_context"
                            ? ""
                            : String(source?.data.outputText ?? "");
                      const available = plain
                        ? !!text.trim()
                        : source?.data.kind === "llm" &&
                          (source.data.run as Run | undefined)?.status === "succeeded" &&
                          !source.data.runReadError &&
                          !!text.trim();
                      return { edgeId: e.id, sourceId: e.source, label: "", text: text.trim(), available };
                    }),
                }
              : ndRaw;
            const mdl = (catalog?.models ?? []).find((m) => m.id === nd?.modelId);
            // Explicit v2 is replacement config; shared nodePortErrors above owns validation.
            const missing = hasExplicitCapabilityConfiguration(nd?.parameters)
              ? []
              : Object.entries((mdl?.parameters ?? {}) as Record<string, any>)
                  .filter(([k, spec]) => requiredParamMissing(k, spec, nd ?? {})) // required enum/numeric with no explicit choice: block instead of silently picking
                  .map(([k]) => k);
            if (false && missing.length) {
              toast(
                t("{{label}}: 必須パラメータ（{{missing}}）を入力してください。", {
                  label: nd?.label ?? id,
                  missing: missing.map((m: string) => t(m)).join(", "),
                }),
                true,
              );
              return;
            }

            items.push({ id });
          } catch (e: any) {
            toast(e.message ?? t("実行を開始できませんでした"), true);
            return;
          }
        }

        if (!stillCurrent()) return;
        // Planning may defer a readiness deficit to an earlier node, but actual
        // execution must see that node's fresh successful output before running.
        for (const [index, item] of items.entries()) {
          const current = nodesRef.current.find((n) => n.id === item.id);
          const checks = checkEdges(
            nodesRef.current,
            edgesRef.current,
            catalog?.models ?? [],
            new Set(),
            descriptorRef.current,
          );
          const errors = current
            ? nodePortErrors(current, checks, catalog?.models ?? [], nodesRef.current, new Set(), descriptorRef.current)
            : [t("ノードがありません")];
          if (errors.length) {
            toast(errors[0], true);
            break;
          }

          // the quote binding includes the workflow save version, so quote each node
          // immediately before its own run: edits made while an earlier node generates
          // must not strand the rest of the scope with quote_mismatch. One re-quote
          // retry covers a save racing between quote and run; the guard is never bypassed.
          if (dirtySnap.current || pendingSnap.current) {
            const savedNow = await flushNow();
            if (!savedNow) {
              toast(t("保存を完了できないため実行できません。保存状態を確認してください。"), true);
              break;
            }
          }

          if (!stillCurrent()) return;
          let okRun: boolean | "historical" | "mismatch" | "purchase" = "mismatch";
          for (let attempt = 0; attempt < 2 && okRun === "mismatch"; attempt++) {
            let quoteId: string | null = null;
            try {
              const { quote } = await studio.quoteNode(workflowId, item.id);
              if (!stillCurrent()) return;
              // local-compose: quote is null (ticketless free run), so quoteId stays null
              quoteId = quote ? quote.id : null;
            } catch (e: any) {
              if (pinComposeNotice(item.id, e?.code)) return;
              if (purchaseRouteForCode(e?.code)) {
                setPurchaseReason(e.code);
                setPurchaseOpen(true);
                return;
              }

              toast(e.message ?? t("クレジット見積もりを取得できませんでした"), true);
              return;
            }

            okRun = await runAndWait(item.id, quoteId);
            if (okRun === "mismatch" && attempt === 0 && (dirtySnap.current || pendingSnap.current)) await flushNow();
          }

          if (okRun !== true) {
            // CRD: a purchase-dialog stop needs no error toast - the modal already tells the
            // user why the scope paused and what to do next.
            if (okRun !== "purchase" && index < items.length - 1)
              toast(
                okRun === "historical"
                  ? t("更新が必要な結果のため、後続の実行を停止しました。")
                  : t("実行を完了できなかったため、後続の実行を停止しました。"),
                true,
              );
            break;
          }
        }
      } finally {
        // OPT: release the in-flight guard and drop the optimistic busy state of
        // every planned node whose run never started or already finished. A run
        // the server accepted - including unknown acceptance after poll failures,
        // which stays locked - keeps the busy state owned by runAndWait. The ref
        // bookkeeping stays outside the state updater: StrictMode double-invokes
        // updaters, so the updater itself must be pure.
        for (const id of planIds) runRequestActive.current.delete(id);
        const clearIds: string[] = [];
        for (const id of planIds) {
          if (!optimisticRunBusy.current.delete(id)) continue;
          const run = nodesRef.current.find((x) => x.id === id)?.data.run as Run | undefined;
          if (activeRunLocks.current.has(id) || run?.status === "queued" || run?.status === "running") continue;
          clearIds.push(id);
        }

        if (clearIds.length)
          setBusyNodes((s) => {
            const n = new Set(s);
            let changed = false;
            for (const id of clearIds) if (n.delete(id)) changed = true;
            return changed ? n : s;
          });
      }
    },
    [workflowId, flushNow, scopeTargets, catalog, pinComposeNotice, runAndWait],
  );

  nodeCallbacks.onRun = requestRun;
  nodeCallbacks.onRunAssetFrom = (id, context) => {
    if (
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]) ||
      !authReadyRef.current ||
      publishOpenRef.current ||
      uploadBusyRef.current
    )
      return;
    const source = nodesRef.current.find((n) => n.id === id);
    if (!source || source.data.kind !== "upload" || !usableMedia(source)) return;
    void requestRun(id, "from");
  };
  nodeCallbacks.isExecutable = isRunnable;

  // quotes for hover/menu display (cached; execution always re-quotes fresh above)
  const quoteCache = useRef<Map<string, DisplayQuote>>(new Map());
  const quotePending = useRef(new Map<string, Promise<DisplayQuote | null>>());
  const quoteRequests = useRef(new Map<string, number>());
  const quoteContextRef = useRef("");
  const quoteDisplayRevision = useRef(0);
  // PRF (ADS-98): position is not part of the quote context, so a drag frame
  // must not re-serialize the whole graph (incl. run outputs and the catalog).
  const renderedQuoteContext = useMemo(
    () =>
      quoteGraphContext(userId, workflowId, inputOperationEpoch.current, authReady, contentNodes, edges, catalog) +
      JSON.stringify(descriptors),
    [userId, workflowId, authReady, contentNodes, edges, catalog, operationEpoch, descriptors],
  );
  if (quoteContextRef.current !== renderedQuoteContext) quoteDisplayRevision.current++;
  quoteContextRef.current = renderedQuoteContext;
  const quoteMounted = useRef(true);
  useEffect(() => {
    quoteMounted.current = true;
    return () => {
      quoteMounted.current = false;
    };
  }, []);
  const bgmQuoteNotices = useRef<Map<string, string>>(new Map());
  const fetchQuote = useCallback(
    async (nodeId: string, opts?: { fresh?: boolean }): Promise<DisplayQuote | null> => {
      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node || !authReadyRef.current) return null;
      const d = node.data as FlowNodeData;
      if (!isRunnable(d.kind)) return null;
      if (activeRunLocks.current.has(nodeId) || d.run?.status === "queued" || d.run?.status === "running") return null;
      const startSeq = editSeq.current,
        myEpoch = epoch.current;
      const before = quoteContextRef.current;
      if (dirtySnap.current || pendingSnap.current) {
        if (!(await flushNow())) return null;
      } else await saveChain.current;

      if (
        dirtySnap.current ||
        editSeq.current !== startSeq ||
        epoch.current !== myEpoch ||
        quoteContextRef.current !== before
      )
        return null;
      const savedVersion = versionRef.current;
      const key = `${nodeId}:${d.modelId ?? ""}:${d.prompt ?? ""}:${JSON.stringify(d.parameters ?? {})}`;
      const upstreamIds = new Set<string>([nodeId]);
      if (d.kind === "bgm") {
        let changed = true;
        while (changed) {
          changed = false;
          for (const e of edgesRef.current)
            if (upstreamIds.has(e.target) && !upstreamIds.has(e.source)) {
              upstreamIds.add(e.source);
              changed = true;
            }
        }
      }

      const bgmNoticeKey =
        d.kind === "bgm"
          ? `${key}:${JSON.stringify(nodesRef.current.filter((n) => upstreamIds.has(n.id)).map((n) => [n.id, n.data.prompt, n.data.outputText, n.data.stale]))}:${JSON.stringify(edgesRef.current.filter((e) => upstreamIds.has(e.target)))}`
          : "";
      const graphKey =
        quoteGraphContext(
          userId,
          workflowId,
          inputOperationEpoch.current,
          authReadyRef.current,
          nodesRef.current,
          edgesRef.current,
          catalog,
        ) + JSON.stringify(descriptorRef.current);
      const contextCurrent = () =>
        quoteMounted.current &&
        authReadyRef.current &&
        userIdRef.current === userId &&
        quoteContextRef.current === graphKey &&
        versionRef.current === savedVersion &&
        editSeq.current === startSeq &&
        !dirtySnap.current;
      const cacheKey = `${d.kind === "bgm" ? bgmNoticeKey : key}:${graphKey}:saved:${savedVersion}`;
      const hit = quoteCache.current.get(cacheKey);
      // The 30s entry is a hover-display cache only. A recovery recheck must reach the
      // network: a cached hit could otherwise suppress the fresh quote that clears the
      // pinned recovering state.
      if (!opts?.fresh && hit && Date.now() < hit.until) {
        if (d.kind === "bgm") bgmQuoteNotices.current.delete(nodeId);
        return hit;
      }

      const pending = quotePending.current.get(cacheKey);
      if (!opts?.fresh && pending) {
        const result = await pending;
        return contextCurrent() ? result : null;
      }

      const requestVersion = (quoteRequests.current.get(cacheKey) ?? 0) + 1;
      quoteRequests.current.set(cacheKey, requestVersion);
      const current = () => contextCurrent() && quoteRequests.current.get(cacheKey) === requestVersion;
      const task = (async () => {
        try {
          const { quote, estimate, allowance } = await studio.quoteNode(workflowId, nodeId);
          if (
            !quote &&
            !(
              d.kind === "preview" &&
              d.modelId === "local/ffmpeg-compose" &&
              estimate?.providerCredits === 0 &&
              estimate.exact === true
            )
          )
            return null;
          if (quote && (!Number.isFinite(quote.credits) || quote.credits < 0)) return null;
          if (!current()) return null;
          if (d.kind === "preview" && (node.data as any).composeNotice) {
            setNodes((ns) =>
              ns.map((x) => (x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: undefined } } : x)),
            );
          }

          const credits = quote ? quote.credits : 0;
          const usageBased = estimate ? estimate.exact === false : false; // unknown cost (any basis) renders as usage-based actuals, never a number
          const until = Math.min(Date.now() + 30_000, quote ? Date.parse(quote.expiresAt) : Date.now() + 30_000);
          if (!Number.isFinite(until) || until <= Date.now()) return null;
          quoteCache.current.set(cacheKey, { credits, until, usageBased, allowance });
          if (d.kind === "bgm") bgmQuoteNotices.current.delete(nodeId);
          return { credits, until, usageBased, allowance };
        } catch (e: any) {
          if (!current()) return null;
          if (d.kind === "bgm" && e?.code === "invalid_parameters") {
            if (bgmQuoteNotices.current.get(nodeId) !== bgmNoticeKey) {
              toast(e.message ?? t("BGMの入力を確認してください。"), true);
              bgmQuoteNotices.current.set(nodeId, bgmNoticeKey);
            }
          }

          // API v23: compose_recovering = admission stale-blocked (busy, retry later); compose_unavailable =
          // runtime/gated. Neither may present quote/run as available: pin an honest notice on the node.
          if (d.kind === "preview" && (e?.code === "compose_recovering" || e?.code === "compose_unavailable")) {
            // A busy/unavailable answer invalidates any cached quote for this exact config:
            // the next read must re-ask the server, not replay a pre-outage number.
            quoteCache.current.delete(cacheKey);
            const notice =
              e.code === "compose_recovering"
                ? t("合成は現在込み合っています。しばらくしてから再度お試しください。")
                : t("合成機能は現在利用できません。");
            setNodes((ns) =>
              ns.map((x) => (x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: notice } } : x)),
            );
          }

          return null;
        }
      })();
      quotePending.current.set(cacheKey, task);
      try {
        return await task;
      } finally {
        if (quotePending.current.get(cacheKey) === task) quotePending.current.delete(cacheKey);
      }
    },
    [workflowId, userId, catalog, isRunnable, flushNow],
  );

  nodeCallbacks.quoteNode = fetchQuote;
  nodeCallbacks.quoteScope = useCallback(
    async (nodeId: string, scope: "from" | "till") => {
      const context = quoteContextRef.current;
      const ids = scopeTargets(nodeId, scope);
      let total = 0,
        until = Infinity,
        anyUsageBased = false;
      for (const id of ids) {
        const c = await fetchQuote(id);
        if (context !== quoteContextRef.current || c === null) return null;
        total += c.credits;
        until = Math.min(until, c.until);
        if (c.usageBased) anyUsageBased = true;
      }

      return {
        credits: total,
        count: ids.length,
        until: Number.isFinite(until) ? until : Date.now() + 30_000,
        usageBased: anyUsageBased,
      };
    },
    [scopeTargets, fetchQuote],
  );

  // ---- canvas interactions ----
  const onNodesChange = useCallback(
    (changes: any[]) => {
      if (uploadBusyRef.current && changes.some((c) => c.type === "remove")) return;
      if (!authReadyRef.current) changes = changes.filter((c) => c.type === "select"); // selection only before auth settles
      if (publishOpenRef.current && changes.some((c) => c.type === "remove")) return; // Delete/Backspace during publish
      let next = applyNodeChanges(changes, nodesRef.current);
      if (changes.some((c) => c.type === "remove")) {
        for (const c of changes.filter((c) => c.type === "remove"))
          next = markDownstreamStale(c.id, next, edgesRef.current);
        const es = edgesRef.current.filter(
          (e) => next.some((n) => n.id === e.source) && next.some((n) => n.id === e.target),
        );
        nodesRef.current = next;
        edgesRef.current = es;
        commit(next, es);
      } else {
        nodesRef.current = next;
        setNodes(next);
        if (changes.some((c) => c.type === "position" && c.dragging === false)) {
          pushHistory(next, edgesRef.current);
          scheduleSave(next, edgesRef.current);
        }
      }
    },
    [commit, pushHistory, scheduleSave, markDownstreamStale],
  );

  const onEdgesChange = useCallback(
    (changes: any[]) => {
      if (!authReadyRef.current) changes = changes.filter((c) => c.type === "select");
      if (publishOpenRef.current && changes.some((c) => c.type === "remove")) return;
      const es = edgesRef.current;
      let next = es;
      for (const c of changes) {
        if (c.type === "select") next = next.map((e) => (e.id === c.id ? { ...e, selected: c.selected } : e));
        if (c.type === "remove") next = next.filter((e) => e.id !== c.id);
      }

      if (changes.some((c) => c.type === "remove")) {
        let ns = nodesRef.current;
        for (const e of es.filter((e) => changes.some((c) => c.type === "remove" && c.id === e.id)))
          ns = markSelfAndDownstreamStale(e.target, ns);
        nodesRef.current = ns;
        edgesRef.current = next;
        commit(ns, next);
      } else {
        edgesRef.current = next;
        setEdges(next);
      }
    },
    [commit, markSelfAndDownstreamStale],
  );

  // All entry paths use the same model-role validator. Invalid existing edges
  // remain in the graph and are shown explicitly, never silently dropped.
  const onConnect = useCallback(
    (conn: Connection) => {
      if (!authReadyRef.current || publishOpenRef.current || !conn.source || !conn.target) return;
      // A node's own output can never feed its own input (user CON follow-up).
      if (conn.source === conn.target) {
        toast(t("同じノード同士は接続できません。"), true);
        return;
      }

      const target = nodesRef.current.find((n) => n.id === conn.target);
      if (!target) return;
      const intent = conn.targetHandle
        ? inputIntent(
            target,
            conn.targetHandle,
            catalog?.models ?? [],
            nodesRef.current,
            edgesRef.current,
            descriptorRef.current,
          )
        : null;
      const normalized = intent ? { ...conn, targetHandle: intent.role } : conn;
      if (
        edgesRef.current.some(
          (e) =>
            e.source === normalized.source &&
            e.target === normalized.target &&
            (e.sourceHandle ?? "") === (normalized.sourceHandle ?? "") &&
            (e.targetHandle ?? "") === (normalized.targetHandle ?? ""),
        )
      )
        return;
      const candidateNodes = nodesRef.current;
      const test = { ...normalized, id: `e-${newId()}` } as Edge;
      const check = checkEdges(
        candidateNodes,
        [...edgesRef.current, test],
        catalog?.models ?? [],
        new Set(),
        descriptorRef.current,
      );
      const result = check.find((c) => c.edge.id === test.id)!;
      if (
        !result.valid ||
        check.some(
          (c) =>
            !c.valid &&
            edgesRef.current.some((e) => e.id === c.edge.id) &&
            checkEdges(
              nodesRef.current,
              edgesRef.current,
              catalog?.models ?? [],
              new Set(),
              descriptorRef.current,
            ).find((x) => x.edge.id === c.edge.id)?.valid,
        )
      ) {
        toast(result.reason ?? t("入力モードまたは接続数が合いません。"), true);
        return;
      }

      const es = [...edgesRef.current, result.edge];
      const ns = markDownstreamStale(
        conn.target,
        candidateNodes.map((n) =>
          n.id === conn.target
            ? {
                ...n,
                data: {
                  ...n.data,
                  stale: (n.data as any).outputUrl || (n.data as any).outputText ? true : (n.data as any).stale,
                },
              }
            : n,
        ),
        es,
      );
      commit(ns, es);
    },
    [catalog, commit, markDownstreamStale],
  );

  nodeCallbacks.onDeleteConnection = (edgeId, context, expected) => {
    if (!authReadyRef.current || publishOpenRef.current || uploadBusyRef.current) return;
    if (
      context !== undefined &&
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
    )
      return;
    const edge = edgesRef.current.find((e) => e.id === edgeId);
    if (
      !edge ||
      (expected &&
        (edge.source !== expected.source ||
          edge.target !== expected.target ||
          (edge.targetHandle ?? "") !== expected.role))
    )
      return;
    const es = edgesRef.current.filter((e) => e.id !== edgeId);
    const ns = markSelfAndDownstreamStale(edge.target, nodesRef.current);
    nodesRef.current = ns;
    edgesRef.current = es;
    commit(ns, es);
  };

  // RFO: reorder one node's connected inputs for a single role. The visible
  // list, the server run payload and prompt @image(n) numbering all follow the
  // persisted incoming-edge order, so the edit permutes exactly that role's
  // edges inside the edges array - same slots, new order - leaving every other
  // edge and binding untouched. Same staleness cascade as connect/disconnect;
  // commit() covers undo history and the debounced graph save.
  nodeCallbacks.onReorderPortInputs = (nodeId, role, orderedEdgeIds, context) => {
    if (!authReadyRef.current || publishOpenRef.current || uploadBusyRef.current) return;
    if (
      context !== undefined &&
      context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])
    )
      return;
    const es = edgesRef.current;
    const idxs: number[] = [];
    es.forEach((e, i) => {
      if (e.target === nodeId && e.targetHandle === role) idxs.push(i);
    });
    if (
      idxs.length < 2 ||
      idxs.length !== orderedEdgeIds.length ||
      new Set(orderedEdgeIds).size !== orderedEdgeIds.length
    )
      return;
    const cur = idxs.map((i) => es[i].id);
    const key = (a: string[]) => [...a].sort().join("\u0001");
    if (key(cur) !== key(orderedEdgeIds) || orderedEdgeIds.every((eid, k) => eid === cur[k])) return;
    const byId = new Map(es.map((e) => [e.id, e]));
    if (orderedEdgeIds.some((eid) => !byId.has(eid))) return;
    const next = [...es];
    idxs.forEach((pos, k) => {
      next[pos] = byId.get(orderedEdgeIds[k])!;
    });
    const ns = markSelfAndDownstreamStale(nodeId, nodesRef.current);
    nodesRef.current = ns;
    edgesRef.current = next;
    commit(ns, next);
  };

  const onConnectStart: OnConnectStart = useCallback(
    (_e, params) => {
      pendingFrom.current = null;
      closeConnectionMenu();
      if (!authReadyRef.current || publishOpenRef.current) return;
      if (params?.nodeId && params.handleType === "source") {
        const n = nodesRef.current.find((x) => x.id === params.nodeId),
          media = n ? outputType(n, catalog?.models ?? [], descriptorRef.current, params.handleId) : null;
        if (media)
          pendingFrom.current = {
            nodeId: params.nodeId,
            media,
            sourceHandle: params.handleId ?? undefined,
            workflow: workflowId,
            userId: userIdRef.current,
            operationEpoch: inputOperationEpoch.current,
            sourceModel: String(n?.data.modelId ?? ""),
          };
      } else if (params?.nodeId && params.handleType === "target" && params.handleId) {
        const n = nodesRef.current.find((x) => x.id === params.nodeId),
          role = n
            ? inputIntent(
                n,
                params.handleId,
                catalog?.models ?? [],
                nodesRef.current,
                edgesRef.current,
                descriptorRef.current,
              )
            : null;
        if (role && role.accepts.length === 1)
          pendingFrom.current = {
            nodeId: params.nodeId,
            media: role.accepts[0],
            targetRole: params.handleId,
            workflow: workflowId,
            userId: userIdRef.current,
            operationEpoch: inputOperationEpoch.current,
            sourceModel: String(n?.data.modelId ?? ""),
          };
      }
    },
    [catalog, workflowId],
  );
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      const from = pendingFrom.current;
      pendingFrom.current = null;
      // User report 2026-11-08: dropping near a socket still connected via the
      // snap radius while the pointer-up landed on the pane, wrongly opening the
      // add-node menu after a successful (or attempted socket) connection.
      if (connectionState && "toNode" in connectionState && connectionState.toNode) return;
      if (
        !from ||
        !authReadyRef.current ||
        publishOpenRef.current ||
        from.workflow !== workflowId ||
        from.userId !== userIdRef.current ||
        from.operationEpoch !== inputOperationEpoch.current
      )
        return;
      const point = connectionEndPoint(event);
      if (!point) return;
      for (const control of document.querySelectorAll(
        ".editor-topbar,.actb-bar,.react-flow__controls,[role=dialog],[role=menu]",
      )) {
        const r = control.getBoundingClientRect();
        if (point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom) return;
      }

      const hit = document.elementFromPoint(point.x, point.y);
      if (!hit?.classList?.contains("react-flow__pane")) return;
      const source = nodesRef.current.find((n) => n.id === from.nodeId);
      if (!source || String(source.data.modelId ?? "") !== from.sourceModel) return;
      if (from.targetRole) {
        const role = inputIntent(
          source,
          from.targetRole,
          catalog?.models ?? [],
          nodesRef.current,
          edgesRef.current,
          descriptorRef.current,
        );
        if (!role || role.accepts.length !== 1 || role.accepts[0] !== from.media) return;
      } else if (outputType(source, catalog?.models ?? [], descriptorRef.current, from.sourceHandle) !== from.media)
        return;

      const flow = rf.screenToFlowPosition(point);
      const session = newId();
      activeConnectionMenu.current = session;
      setCtx({
        session,
        x: point.x,
        y: point.y,
        flowX: flow.x,
        flowY: flow.y,
        fromNodeId: from.targetRole ? undefined : from.nodeId,
        fromSourceHandle: from.sourceHandle,
        toNodeId: from.targetRole ? from.nodeId : undefined,
        toRole: from.targetRole,
        targetModel: from.targetRole ? from.sourceModel : undefined,
        suggestMedia: from.media as WireType,
        sourceModel: String(source.data.modelId ?? ""),
        operationEpoch: inputOperationEpoch.current,
        workflow: workflowId,
        userId: userIdRef.current,
      });
    },
    [catalog, rf, workflowId],
  );

  const addNode = useCallback(
    (
      kind: string,
      at?: { x: number; y: number },
      choice?: ConnectionChoice,
      opts?: { autoPick?: boolean },
    ): string | undefined => {
      if (!authReadyRef.current || publishOpenRef.current || !canCreateNode(catalog, kind)) return;
      if (kind === "upload" && uploadBusyRef.current) {
        toast(t("アップロードが終わるまでお待ちください。"));
        return;
      }

      // The first node has no spatial relationship to preserve. Give it a stable
      // graph origin, not the screen-space palette button's right-edge anchor.
      // Initial framing centers the measured node and repeats on hard reload.
      const prefer =
        nodesRef.current.length === 0
          ? { x: 0, y: 0 }
          : (at ?? rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 }));
      const reverseTarget = ctx?.toNodeId ? nodesRef.current.find((n) => n.id === ctx.toNodeId) : null;
      const placement = reverseTarget
        ? { x: Math.min(prefer.x - NODE_W, reverseTarget.position.x - NODE_W - GAP), y: prefer.y }
        : prefer;
      const defaults = catalog?.models.filter(
        (m) => m.kind === kind && modelCreatable(m) && m.executable !== false && !m.disabledReason,
      );
      const modelBased = nodeDefinition(kind).executable;
      const remembered = modelBased ? readNodeConfig(userIdRef.current, kind, catalog?.models ?? []) : {};
      const selectedModelId = modelBased
        ? choice?.modelId || remembered.config?.modelId || (remembered.unavailable ? undefined : defaults?.[0]?.id)
        : undefined;
      const parameters =
        remembered.config && remembered.config.modelId === selectedModelId ? remembered.config.parameters : undefined;
      if (remembered.unavailable && !choice) toast(t("以前のモデルは現在利用できません。モデルを選択してください。"));
      const node: Node = {
        id: `n-${newId()}`,
        type: "studio",
        position: freeSpot(
          placement,
          kind,
          nodesRef.current,
          reverseTarget ? reverseTarget.position.x - NODE_W - GAP : Infinity,
        ),
        data: { label: kindLabel(kind), kind, modelId: selectedModelId, parameters, prompt: "" },
      };
      let es = edgesRef.current;
      let ns = [...nodesRef.current, node];
      if (ctx?.toNodeId && ctx.toRole && ctx.suggestMedia) {
        if (!ctx.session || usedConnectionMenu.current === ctx.session || activeConnectionMenu.current !== ctx.session)
          return;
        const target = nodesRef.current.find((n) => n.id === ctx.toNodeId),
          role = target
            ? inputIntent(
                target,
                ctx.toRole,
                catalog?.models ?? [],
                nodesRef.current,
                edgesRef.current,
                descriptorRef.current,
              )
            : null;
        const valid =
          choice && inputConnectionChoices(ctx.suggestMedia, catalog?.models ?? []).find((c) => c.key === choice.key);
        if (
          !choice ||
          !valid ||
          ctx.workflow !== workflowId ||
          ctx.userId !== userIdRef.current ||
          ctx.operationEpoch !== inputOperationEpoch.current ||
          !target ||
          String(target.data.modelId ?? "") !== ctx.targetModel ||
          !role ||
          role.accepts.length !== 1 ||
          role.accepts[0] !== choice.wire
        ) {
          toast(t("入力の条件が変わりました。もう一度ドラッグしてください。"), true);
          return;
        }

        const edge: Edge = {
          id: `e-${newId()}`,
          source: node.id,
          target: target.id,
          sourceHandle: choice.wire,
          targetHandle: role.role,
        };
        const candidate = ns;
        const old = checkEdges(nodesRef.current, es, catalog?.models ?? [], new Set(), descriptorRef.current),
          checks = checkEdges(candidate, [...es, edge], catalog?.models ?? [], new Set(), descriptorRef.current),
          result = checks.find((c) => c.edge.id === edge.id);
        if (!result?.valid || checks.some((c) => !c.valid && old.some((o) => o.edge.id === c.edge.id && o.valid))) {
          toast(result?.reason ?? t("入力の条件を確認してください。"), true);
          return;
        }

        es = [...es, result.edge];
        ns = markSelfAndDownstreamStale(target.id, candidate);
        usedConnectionMenu.current = ctx.session;
      }

      if (ctx?.fromNodeId && ctx.suggestMedia) {
        const fail = (reason: string) => {
          toast(reason, true);
        };
        if (!ctx.session || usedConnectionMenu.current === ctx.session || activeConnectionMenu.current !== ctx.session)
          return;
        if (
          !choice ||
          ctx.workflow !== workflowId ||
          ctx.userId !== userIdRef.current ||
          ctx.operationEpoch !== inputOperationEpoch.current
        ) {
          fail(t("接続先が変わりました。もう一度ドラッグしてください。"));
          return;
        }

        const source = nodesRef.current.find((n) => n.id === ctx.fromNodeId);
        const validChoice = connectionChoices(ctx.suggestMedia, catalog?.models ?? []).find(
          (c) => c.key === choice.key,
        );
        if (
          !source ||
          String(source.data.modelId ?? "") !== ctx.sourceModel ||
          outputType(source, catalog?.models ?? [], descriptorRef.current, ctx.fromSourceHandle) !== ctx.suggestMedia ||
          !validChoice ||
          validChoice.modelId !== choice.modelId ||
          validChoice.role !== choice.role
        ) {
          fail(t("接続の条件が変わりました。もう一度選んでください。"));
          return;
        }

        const edge: Edge = {
          id: `e-${newId()}`,
          source: source.id,
          target: node.id,
          sourceHandle: ctx.fromSourceHandle ?? choice.wire,
          targetHandle: choice.role,
        };
        const old = checkEdges(nodesRef.current, es, catalog?.models ?? [], new Set(), descriptorRef.current),
          checks = checkEdges(ns, [...es, edge], catalog?.models ?? [], new Set(), descriptorRef.current),
          result = checks.find((c) => c.edge.id === edge.id);
        if (!result?.valid || checks.some((c) => !c.valid && old.some((o) => o.edge.id === c.edge.id && o.valid))) {
          fail(result?.reason ?? t("接続の条件を確認してください。"));
          return;
        }

        es = [...es, result.edge];
        usedConnectionMenu.current = ctx.session; // Consume synchronously, before React can render away a double selection.
      }

      closeConnectionMenu();
      rememberNodeConfig(userIdRef.current, node.data as FlowNodeData, catalog?.models ?? []);
      commit(ns, es);
      // Reveal only this new card after measurement. Keep zoom and do not override a
      // viewport gesture made while React is mounting/measuring the node.
      const createdViewport = rf.getViewport();
      let attempts = 0;
      const reveal = () => {
        const vp = rf.getViewport();
        if (
          Math.abs(vp.x - createdViewport.x) > 1 ||
          Math.abs(vp.y - createdViewport.y) > 1 ||
          Math.abs(vp.zoom - createdViewport.zoom) > 0.001
        )
          return;
        const el = document.querySelector<HTMLElement>(`[data-id="${node.id}"]`);
        const flow = el?.closest(".react-flow");
        const r = el?.getBoundingClientRect();
        if (!r || !flow || r.width < 1 || r.height < 1) {
          if (++attempts < 12) requestAnimationFrame(reveal);
          return;
        }

        const f = flow.getBoundingClientRect();
        const left = f.left + 24,
          right = f.right - 24;
        const top = f.top + 76,
          bottom = f.bottom - 128;
        // Minimal screen-pixel pan. Oversized cards align their start rather than
        // zooming out or fitting the entire graph (which destroys manual context).
        const dx =
          r.width > right - left
            ? left - r.left
            : r.left < left
              ? left - r.left
              : r.right > right
                ? right - r.right
                : 0;
        const dy =
          r.height > bottom - top ? top - r.top : r.top < top ? top - r.top : r.bottom > bottom ? bottom - r.bottom : 0;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) void rf.setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy });
      };
      requestAnimationFrame(() => requestAnimationFrame(reveal));
      if (kind === "upload") {
        if (opts?.autoPick !== false) toast(studioUploadLimitLabel());
        pendingUploadNode.current = node.id;
        if (opts?.autoPick !== false) setTimeout(() => fileInput.current?.click(), 50);
      }

      return node.id;
    },
    [catalog, rf, ctx, commit, workflowId],
  );

  const reuseFile = async (asset: FileLibraryAsset, context: string, point?: { x: number; y: number }) => {
    const current = () =>
      canCreateNode(catalog, "upload") &&
      authReadyRef.current &&
      !publishOpenRef.current &&
      !uploadBusyRef.current &&
      catalog?.files?.reuseEnabled === true &&
      workflow?.id === workflowId &&
      context === JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current]);
    if (!current()) return;
    const token = ++reuseSequence.current;
    const owner = userIdRef.current;
    try {
      const result = await api<{
        asset: {
          id: string;
          kind: WireType;
          name: string;
          url: string;
          mediaUrl?: string | null;
          expiresAt: string | null;
          previewExpiresAt: string;
          capabilityAsset?: import("../lib/capability-contract").CapabilityAsset;
        };
      }>(`/api/studio/assets/${encodeURIComponent(asset.id)}/reuse`, {
        method: "POST",
        body: JSON.stringify({ workflowId }),
      });
      if (token !== reuseSequence.current || owner !== userIdRef.current || !current()) return;
      const fresh = result.asset;
      if (
        fresh.id !== asset.id ||
        fresh.kind !== asset.kind ||
        !["image", "video", "audio", "document", "midi"].includes(fresh.kind) ||
        !fresh.url ||
        !Number.isFinite(Date.parse(fresh.previewExpiresAt)) ||
        Date.parse(fresh.previewExpiresAt) <= Date.now() ||
        (fresh.expiresAt !== null &&
          (!Number.isFinite(Date.parse(fresh.expiresAt)) || Date.parse(fresh.expiresAt) <= Date.now()))
      )
        throw new Error(t("ファイルが更新されました。一覧を再読み込みしてください。"));
      const at = point
        ? rf.screenToFlowPosition(point)
        : rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
      const node: Node = {
        id: `n-${newId()}`,
        type: "studio",
        position: freeSpot(at, "upload", nodesRef.current),
        data: {
          label: fresh.name.replace(/\.[^.]+$/, "") || fresh.name || kindLabel("upload"),
          kind: "upload",
          prompt: fresh.name,
          assetId: fresh.id,
          outputKind: fresh.kind,
          capabilityAsset: fresh.capabilityAsset,
          outputUrl: fresh.url,
          outputMediaUrl: fresh.mediaUrl ?? null,
          uploadResolved: true,
        },
      };
      nodesRef.current = [...nodesRef.current, node];
      commit(nodesRef.current, edgesRef.current);
      if (window.matchMedia("(max-width:600px)").matches) setFilesOpen(false);
    } catch (error: any) {
      if (token === reuseSequence.current && current()) toast(error.message ?? t("ファイルを追加できません。"), true);
    }
  };
  const dropLibraryFile = (event: React.DragEvent<HTMLDivElement>) => {
    const drag = draggedFile.current;
    draggedFile.current = null;
    if (!event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!drag) return;
    const raw = event.dataTransfer.getData(FILE_LIBRARY_DRAG_TYPE);
    if (raw.length > 1024) return;
    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }

    if (
      !payload ||
      Object.keys(payload).length !== 3 ||
      payload.version !== 1 ||
      payload.assetId !== drag.asset.id ||
      payload.contextKey !== drag.context
    )
      return;
    void reuseFile(drag.asset, drag.context, { x: event.clientX, y: event.clientY });
  };

  // OS file drop on the canvas: each media file becomes an upload node at the
  // drop point and goes through the same validation/probe path as the picker.
  const dropOsFiles = async (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!authReadyRef.current || publishOpenRef.current) return;
    const files = [...event.dataTransfer.files].filter((f) => isStudioUploadable(f.type));
    if (!files.length) {
      toast(t("画像・動画・音声・ドキュメントファイルをドロップしてください。"), true);
      return;
    }

    const at = rf.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    for (const file of files) {
      if (uploadBusyRef.current) break;
      const id = addNode("upload", at, undefined, { autoPick: false });
      if (!id) break;
      await onUploadFile(file);
    }
  };

  // OS file drop on the files sidebar: upload straight into the library.
  const uploadToLibrary = async (files: File[]) => {
    if (!authReadyRef.current || publishOpenRef.current) return;
    const valid = files.filter((f) => isStudioUploadable(f.type));
    if (!valid.length) {
      toast(t("画像・動画・音声・ドキュメントファイルをドロップしてください。"), true);
      return;
    }

    for (const f of valid) {
      const cap1 = studioUploadCap(f.type);
      if (f.size > cap1) {
        toast(
          t("ファイルが大きすぎます（{{limits}}）。", { limits: studioUploadLimitLabel().replace(/まで$/, "") }),
          true,
        );
        return;
      }

      try {
        await studio.upload(f, workflowId);
      } catch (e: any) {
        toast(e.message ?? t("アップロードに失敗しました"), true);
        return;
      }
    }

    toast(t("アップロードしました。"));
    setFilesVersion((v) => v + 1);
  };

  const onPaneContextMenu = useCallback(
    (e: MouseEvent | React.MouseEvent) => {
      e.preventDefault();
      const { x, y } = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      activeConnectionMenu.current = null;
      setCtx({ x: e.clientX, y: e.clientY, flowX: x, flowY: y });
    },
    [rf],
  );

  // CPY: node copy/paste (user request 2026-11-08) - right-click menu plus
  // Cmd/Ctrl+C/V. Only persistable data crosses the clipboard (kind/label/
  // prompt/modelId/parameters/assetId); run state, history pins and
  // display-derived fields never do. Edges between copied nodes are kept.
  const clipReady = !!(
    nodeClipboardStore.current &&
    nodeClipboardStore.current.userId === userId &&
    nodeClipboardStore.current.nodes.length &&
    nodeClipboardStore.current.nodes.every((node) => canCreateNode(catalog, node.kind))
  );
  const [nodeCtx, setNodeCtx] = useState<{ x: number; y: number } | null>(null);

  const copySelectedNodes = useCallback(() => {
    const sel = nodesRef.current.filter((n) => n.selected);
    if (!sel.length) return false;
    const minX = Math.min(...sel.map((n) => n.position.x)),
      minY = Math.min(...sel.map((n) => n.position.y));
    const ids = new Set(sel.map((n) => n.id));
    nodeClipboardStore.current = {
      userId,
      nodes: sel.map((n) => ({
        kind: String(n.data.kind),
        label: n.data.label ? String(n.data.label) : undefined,
        prompt: n.data.prompt ? String(n.data.prompt) : undefined,
        modelId: n.data.modelId ? String(n.data.modelId) : undefined,
        parameters: n.data.parameters ? JSON.parse(JSON.stringify(n.data.parameters)) : undefined,
        assetId: n.data.assetId ? String(n.data.assetId) : undefined,
        dx: n.position.x - minX,
        dy: n.position.y - minY,
      })),
      edges: edgesRef.current
        .filter((e) => ids.has(e.source) && ids.has(e.target))
        .map((e) => ({
          source: sel.findIndex((n) => n.id === e.source),
          target: sel.findIndex((n) => n.id === e.target),
          sourceHandle: e.sourceHandle,
          targetHandle: e.targetHandle,
        })),
      // User decision 2026-11-08 (iMessage): pasted nodes keep INCOMING connections only,
      // so a copy gets the same inputs without changing what downstream nodes receive.
      external: edgesRef.current
        .filter((e) => ids.has(e.target) && !ids.has(e.source))
        .map((e) => ({
          dir: "in" as const,
          selIdx: sel.findIndex((n) => n.id === e.target),
          otherId: e.source,
          sourceHandle: e.sourceHandle,
          targetHandle: e.targetHandle,
        })),
      anchorX: minX,
      anchorY: minY,
      generation: 0,
    };
    toast(t("コピーしました。"));
    return true;
  }, [t, userId]);

  const pasteNodes = useCallback(() => {
    if (!authReadyRef.current || publishOpenRef.current) return;
    let clip = nodeClipboardStore.current;
    if (clip && clip.userId !== userId) {
      nodeClipboardStore.current = null;
      clip = null;
    }

    if (!clip || !clip.nodes.length) return;
    if (clip.nodes.some((node) => !canCreateNode(catalog, node.kind))) return;
    clip.generation += 1;
    const off = 40 * clip.generation;
    const newIds = clip.nodes.map(() => `n-${newId()}`);
    const pasted: Node[] = clip.nodes.map((c, i) => ({
      id: newIds[i],
      type: "studio",
      position: { x: clip.anchorX + c.dx + off, y: clip.anchorY + c.dy + off },
      selected: true,
      data: {
        kind: c.kind,
        label: c.label,
        prompt: c.prompt,
        modelId: c.modelId,
        parameters:
          c.kind === "image-diff" ? undefined : c.parameters ? JSON.parse(JSON.stringify(c.parameters)) : undefined,
        assetId: c.assetId,
      },
    }));
    let ns = [...nodesRef.current.map((n) => ({ ...n, selected: false })), ...pasted];
    let es = edgesRef.current;
    const pastedEdges: Edge[] = clip.edges.map((e) => ({
      id: `e-${newId()}`,
      source: newIds[e.source],
      target: newIds[e.target],
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
    }));
    // Pasted internal edges mirror a structure that was valid at copy time, so paste them
    // as-is; the editor's continuous validation surfaces real problems. Gating on a fresh
    // checkEdges here would drop edges whose pasted source asset has not re-resolved yet.
    es = [...es, ...pastedEdges];
    // External edges: re-connect pasted nodes to the same other-end nodes when those
    // still exist here (same workflow), gated by the normal connection rules. The
    // unresolved-asset reason is transient for pasted sources, so it does not block.
    const unresolvedReason = t("入出力またはファイルの種類が未確認です");
    const extCand: Edge[] = (clip.external ?? [])
      .filter((x) => newIds[x.selIdx] && ns.some((n) => n.id === x.otherId))
      .map((x) => ({
        id: `e-${newId()}`,
        source: x.dir === "in" ? x.otherId : newIds[x.selIdx],
        target: x.dir === "in" ? newIds[x.selIdx] : x.otherId,
        sourceHandle: x.sourceHandle ?? undefined,
        targetHandle: x.targetHandle ?? undefined,
      }));
    if (extCand.length) {
      const extChecks = checkEdges(ns, [...es, ...extCand], catalog?.models ?? [], new Set(), descriptorRef.current);
      const ok = extCand.filter((ce) => {
        const c = extChecks.find((c2) => c2.edge.id === ce.id);
        return !!c && (c.valid || c.reason === unresolvedReason);
      });
      es = [...es, ...ok];
    }

    commit(ns, es);
    toast(t("貼り付けました。"));
  }, [catalog, commit, t, userId]);

  // SEL: an ordinary click must REPLACE the selection - multi-select only while a
  // modifier is genuinely held. React Flow's multi-select follows an internal key
  // watcher whose state can go stale when the OS swallows a modifier keyup without
  // blurring the window; it never reconciles with the real event. Enforce exclusivity
  // from the click's own modifier flags: no modifier held => exactly this node is
  // selected. A genuinely held modifier keeps RF's additive behavior, and group drag
  // is untouched (drag selection applies at drag start; this runs only on a real click).
  const onNodeClick = useCallback(
    (e: React.MouseEvent, node: Node) => {
      // Controls and portaled options own their click; choosing a model/parameter
      // must not also replace graph state as an ordinary canvas-node selection.
      if (
        e.target instanceof Element &&
        e.target.closest(".nodrag, button, input, textarea, select, [role='option'], [role='menuitem']")
      )
        return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      rememberNodeConfig(
        userIdRef.current,
        (nodesRef.current.find((n) => n.id === node.id)?.data ?? node.data) as FlowNodeData,
        catalog?.models ?? [],
      );
      const ns = nodesRef.current.map((n) => ({ ...n, selected: n.id === node.id }));
      const es = edgesRef.current.map((e2) => (e2.selected ? { ...e2, selected: false } : e2));
      nodesRef.current = ns;
      edgesRef.current = es;
      setNodes(ns);
      setEdges(es);
    },
    [catalog],
  );

  const onNodeContextMenu = useCallback((e: React.MouseEvent, node: Node) => {
    e.preventDefault();
    activeConnectionMenu.current = null;
    setCtx(null);
    if (!node.selected) {
      const ns = nodesRef.current.map((n) => ({ ...n, selected: n.id === node.id }));
      nodesRef.current = ns;
      setNodes(ns);
    }

    setNodeCtx({ x: e.clientX, y: e.clientY });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k !== "c" && k !== "v") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (publishOpenRef.current) return;
      // CPY fix (2026-11-11): a live non-collapsed DOM text selection means the
      // user is copying text. Node output text is a plain non-editable div
      // (.anode-output-text), so the editable-target guard above cannot catch it;
      // without this check the node copy below runs preventDefault and native text
      // copy is suppressed whenever a node is also selected. Native copy wins while
      // any text is selected; node copy only runs on a collapsed/empty selection.
      if (k === "c") {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
        if (copySelectedNodes()) e.preventDefault();
      } else {
        e.preventDefault();
        pasteNodes();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [copySelectedNodes, pasteNodes]);

  const onUploadFile = async (file: File | undefined) => {
    const targetId = pendingUploadNode.current;
    pendingUploadNode.current = null;
    if (!file || !targetId || uploadBusyRef.current) return;
    const fileCap = studioUploadCap(file.type);
    if (file.size > fileCap) {
      const error = t("ファイルが大きすぎます（画像30MB・音声15MB・動画200MBまで）。");
      setUploadStatus((s) => ({ ...s, [targetId]: { busy: false, error } }));
      toast(error, true);
      return;
    }

    const uploadStart = {
      workflow: workflowId,
      userId: userIdRef.current,
      epoch: epoch.current,
      operationEpoch: inputOperationEpoch.current,
      assetId: nodesRef.current.find((n) => n.id === targetId)?.data.assetId,
    };
    uploadBusyRef.current = true;
    setUploadStatus((s) => ({ ...s, [targetId]: { busy: true } }));
    try {
      const { asset } = await studio.upload(file, workflowId);
      if (
        !authReadyRef.current ||
        publishOpenRef.current ||
        uploadStart.workflow !== workflowId ||
        uploadStart.userId !== userIdRef.current ||
        uploadStart.epoch !== epoch.current ||
        uploadStart.operationEpoch !== inputOperationEpoch.current
      )
        throw new Error(t("アップロード中に編集先が変わりました。保存済みファイルは未接続です。"));
      const currentUpload = nodesRef.current.find((n) => n.id === targetId);
      // Kind comes from the server's verified upload row (never derived from
      // the declared mime: a PDF's mime prefix is "application", not a kind).
      const upKind =
        asset.kind && ["image", "video", "audio", "document", "midi"].includes(asset.kind) ? asset.kind : null;
      if (currentUpload?.data.assetId !== uploadStart.assetId || !asset.id || !asset.url || !upKind)
        throw new Error(t("ファイルまたは入力が変わりました。保存済みファイルは未接続です。"));
      if (!nodesRef.current.some((n) => n.id === targetId && n.data.kind === "upload")) {
        const error = t(
          "アップロード先が変更されたため、ファイルを接続できませんでした。保存済みファイルの確認が必要です。",
        );
        setUploadStatus((s) => ({ ...s, [targetId]: { busy: false, error } }));
        toast(error, true);
        return;
      }

      const next = nodesRef.current.map((n) =>
        n.id === targetId
          ? {
              ...n,
              data: {
                ...n.data,
                label: asset.name.replace(/\.[^.]+$/, "") || asset.name || kindLabel("upload"),
                assetId: asset.id,
                outputUrl: asset.url,
                outputMediaUrl: asset.mediaUrl ?? null,
                outputKind: upKind as WireType,
                capabilityAsset: asset.capabilityAsset,
                uploadResolved: true,
                prompt: asset.name,
              },
            }
          : n,
      );
      const marked = markDownstreamStale(targetId, next, edgesRef.current);
      nodesRef.current = marked;
      commit(marked, edgesRef.current);
      setUploadStatus((s) => ({ ...s, [targetId]: { busy: false } }));
      toast(t("アップロードしました。"));
    } catch (e: any) {
      const error = e.message ?? t("アップロードに失敗しました");
      setUploadStatus((s) => ({ ...s, [targetId]: { busy: false, error } }));
      toast(error, true);
    } finally {
      uploadBusyRef.current = false;
    }
  };

  // Pending-edge cancel: Escape dismisses the compatible-node chooser (and the
  // right-click Add menu) without creating anything.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        pendingFrom.current = null;
        closeConnectionMenu();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveName = (v: string) => {
    setName(v);
    scheduleSave(undefined, undefined, v);
  };

  // PRF (ADS-98): the derived canvas view (display labels, edge checks, per-node
  // port augmentation, display edges) depends on node DATA and edges - never on
  // node position. Build it once per content change instead of once per render:
  // a drag replaces the nodes array every frame with identical data references,
  // and rebuilding this block per frame re-checked every edge and re-created
  // every node's data object, defeating StudioNode's memo and re-rendering all
  // nodes and wires on every pointermove.
  const anyUploadBusy = Object.values(uploadStatus).some((u) => u.busy);
  const canvasDerived = useMemo(() => {
    // Human labels are matched on cards and choices; stable id sort is only an internal tie-breaker.
    const labels = new Map<string, string>();
    const groups = new Map<string, Node[]>();
    for (const n of contentNodes) {
      const data = n.data as FlowNodeData;
      const label = nodeDisplayLabel(
        data.label,
        catalog?.models.find((m) => m.id === data.modelId)?.label,
        kindLabel(data.kind),
      );
      groups.set(label, [...(groups.get(label) ?? []), n]);
    }

    const usedNames = new Set(groups.keys());
    for (const [label, group] of groups)
      group
        .sort((a, b) => a.id.localeCompare(b.id))
        .forEach((n, i) => {
          let name = label;
          if (group.length > 1) {
            let suffix = i + 1;
            do {
              name = `${label} · ${suffix++}`;
            } while (usedNames.has(name));

            usedNames.add(name);
          }

          labels.set(n.id, name);
        });
    const edgeChecks = checkEdges(contentNodes, edges, catalog?.models ?? [], new Set(), descriptorRef.current);
    const quoteDisplayContext = String(quoteDisplayRevision.current);
    const nodeData = new Map<string, FlowNodeData & Record<string, unknown>>();
    for (const n of contentNodes) {
      const caps = capabilities(n, catalog?.models ?? [], contentNodes, edges, descriptorRef.current);
      const incoming = edgeChecks.filter((c) => c.edge.target === n.id);
      const outputRun = (n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as Run | null | undefined;
      const unavailableOutput =
        n.data.kind !== "upload" &&
        !!outputRun?.output?.assets?.length &&
        resolveSelectedAsset(outputRun, n.data.selectedAssetId, n.data.kind).status !== "ok";
      const displayOutput = unavailableOutput
        ? { outputUrl: null, outputMediaUrl: null, outputDownloadUrl: null, outputKind: null }
        : {};
      const counts: Record<string, number> = {};
      incoming
        .filter((c) => c.valid)
        .forEach((c) => {
          const r = c.edge.targetHandle!;
          counts[r] = (counts[r] ?? 0) + 1;
        });
      nodeData.set(n.id, {
        ...(n.data as FlowNodeData),
        ...displayOutput,
        capabilityContext: capabilityPreviewContext(
          n,
          contentNodes,
          edges,
          descriptorRef.current,
          catalog?.models ?? [],
        ),
        capabilityIssues: capabilityPreviewIssues(n, contentNodes, edges, catalog?.models ?? [], descriptorRef.current),
        capabilityChoices: capabilityChoices(
          contentNodes.filter((x) => x.id !== n.id),
          descriptorRef.current,
          catalog?.models ?? [],
        ),
        quoteDisplayContext,
        runBusy: busyNodes.has(n.id),
        modelPickerContext: JSON.stringify([userId, workflowId, inputOperationEpoch.current]),
        vedGraphSaved: saveState === "saved" && !dirtySnap.current,
        vedInputRevision: JSON.stringify([
          userId,
          workflowId,
          inputOperationEpoch.current,
          workflow?.version,
          incoming.map(({ edge, valid }) => {
            const source = contentNodes.find((x) => x.id === edge.source);
            const data = source?.data;
            const run = (data?.outputRun === undefined ? data?.run : data?.outputRun) as Run | null | undefined;
            return [
              edge.id,
              edge.source,
              edge.sourceHandle,
              edge.targetHandle,
              valid,
              data?.kind,
              data?.assetId,
              data?.selectedRunId,
              data?.selectedAssetId,
              data?.runReadError,
              run?.id,
              run?.status,
              run?.stale,
              run?.output?.assets?.map((a) => [
                a.id,
                a.kind,
                a.index,
                a.outputName,
                a.outputIndex,
                a.stale,
                a.expiresAt,
              ]),
            ];
          }),
        ]),
        modelPickerDisabled: !authReady || publishOpen || anyUploadBusy || workflow?.id !== workflowId,
        displayLabel: labels.get(n.id),
        uploadBusy: uploadStatus[n.id]?.busy ?? false,
        runFromBusy: (() => {
          if (n.data.kind !== "upload") return false;
          return related(n.id, edges, "down").some((id2) => {
            if (busyNodes.has(id2)) return true;
            const st = (contentNodes.find((x) => x.id === id2)?.data.run as Run | undefined)?.status;
            return st === "queued" || st === "running";
          });
        })(),
        runFromStatus: (() => {
          if (n.data.kind !== "upload") return undefined;
          for (const id2 of related(n.id, edges, "down")) {
            const r = contentNodes.find((x) => x.id === id2)?.data.run as Run | undefined;
            if (r && (r.status === "queued" || r.status === "running")) return r.status;
            if (busyNodes.has(id2)) return "running" as const;
          }

          return undefined;
        })(),
        saveBusy: (
          ((n.data.run as Run | undefined)?.output as { assets?: Array<{ id: string }> } | undefined)?.assets ?? []
        ).some((a) => !!saveBusyIds[a.id]),
        uploadError: uploadStatus[n.id]?.error,
        portCaps: caps,
        portOutput: outputType(n, catalog?.models ?? [], descriptorRef.current),
        portCounts: counts,
        portBoundRoles: incoming.map((c) => c.edge.targetHandle).filter(Boolean),
        portInputs: (() => {
          const m: Record<
            string,
            {
              edgeId: string;
              sourceId: string;
              label: string;
              url: string | null;
              mediaUrl: string | null;
              kind: string | null;
              expiresAt: string | null;
              available: boolean;
            }[]
          > = {};
          for (const c of incoming) {
            const role = c.edge.targetHandle;
            if (!role) continue;
            const source = contentNodes.find((x) => x.id === c.edge.source);
            let url: string | null = null,
              mediaUrl: string | null = null,
              kind: string | null = null,
              expiresAt: string | null = null;
            if (source && c.valid && usableMedia(source, c.edge.sourceHandle)) {
              if (source.data.kind === "upload") {
                url = String(source.data.outputUrl ?? "") || null;
                mediaUrl = (source.data.outputMediaUrl as string | undefined | null) ?? null;
                kind = (source.data.outputKind as string | undefined) ?? null;
              } else {
                const run = (source.data.outputRun === undefined ? source.data.run : source.data.outputRun) as
                  Run | undefined | null;
                const a = parseOutputHandle(c.edge.sourceHandle)
                  ? edgeOutputAsset(source, c.edge.sourceHandle)
                  : pickRunAsset(run, source.data.selectedAssetId, source.data.kind);
                if (a && a.url) {
                  url = a.url;
                  mediaUrl = (a.mediaUrl as string | undefined | null) ?? null;
                  kind = a.kind ?? null;
                  expiresAt = (a.expiresAt as string | undefined) ?? null;
                }
              }

              if (edgeOutputResult(source, c.edge.sourceHandle)) kind = "structured";
              if (
                url &&
                expiresAt &&
                (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())
              ) {
                url = null;
                mediaUrl = null;
                kind = null;
                expiresAt = null;
              }
            }

            (m[role] ??= []).push({
              edgeId: c.edge.id,
              sourceId: c.edge.source,
              label: labels.get(c.edge.source) ?? t("接続元"),
              url,
              mediaUrl,
              kind,
              expiresAt,
              available: !!url || kind === "structured",
            });
          }

          return m;
        })(),
        portErrors: nodePortErrors(
          n,
          edgeChecks,
          catalog?.models ?? [],
          contentNodes,
          new Set(),
          descriptorRef.current,
        ).map((reason) =>
          reason === SOURCE_OUTPUT_UNVERIFIED
            ? t("{{sources}}の出力が必要です。先に生成またはアップロードしてください。", {
                sources:
                  [...new Set(incoming.filter((c) => c.valid).map((c) => c.edge.source))]
                    .map((id) => contentNodes.find((x) => x.id === id))
                    .filter((x) => x && !usableMedia(x) && !["text", "llm"].includes(String(x.data.kind)))
                    .map((x) => labels.get(x!.id) ?? t("接続元"))
                    .join("・") || t("接続元"),
              })
            : t(reason),
        ),
        connectedText: incoming
          .filter((c) => ["prompt_context", "structured_context"].includes(c.edge.targetHandle ?? ""))
          .map((c) => {
            const source = contentNodes.find((x) => x.id === c.edge.source);
            const plain = source?.data.kind === "text";
            const structured =
              source && c.edge.targetHandle === "structured_context"
                ? edgeOutputResult(source, c.edge.sourceHandle)
                : undefined;
            const text = structured
              ? JSON.stringify(structured.value)
              : plain
                ? String(
                    source?.data.prompt ?? (source?.data.parameters as Record<string, unknown> | undefined)?.text ?? "",
                  )
                : c.edge.targetHandle === "structured_context"
                  ? ""
                  : String(source?.data.outputText ?? "");
            return {
              edgeId: c.edge.id,
              label: labels.get(c.edge.source) ?? t("テキスト"),
              text: text.trim(),
              available:
                c.valid &&
                (plain
                  ? !!text.trim()
                  : source?.data.kind === "llm" &&
                    ((source.data.outputRun === undefined ? source.data.run : source.data.outputRun) as Run | undefined)
                      ?.status === "succeeded" &&
                    !source.data.runReadError &&
                    !!text.trim()),
              sourceId: c.edge.source,
            };
          }),
        invalidTargetHandles: [
          ...new Set(
            incoming
              .filter((c) => !c.valid && !caps?.inputs.some((r) => r.role === c.edge.targetHandle))
              .map((c) => c.edge.targetHandle ?? null),
          ),
        ],
        namedSourceHandles: [
          ...new Set(
            edges.filter((e) => e.source === n.id && parseOutputHandle(e.sourceHandle)).map((e) => e.sourceHandle!),
          ),
        ],
        legacySourceHandles: [
          ...new Set(
            edges
              .filter((e) => e.source === n.id && e.sourceHandle && !parseOutputHandle(e.sourceHandle))
              .map((e) => e.sourceHandle!),
          ),
        ],
        invalidSourceHandles: [
          ...new Set(
            edgeChecks
              .filter(
                (c) =>
                  !c.valid &&
                  c.edge.source === n.id &&
                  !parseOutputHandle(c.edge.sourceHandle) &&
                  c.edge.sourceHandle !== outputType(n, catalog?.models ?? []),
              )
              .map((c) => c.edge.sourceHandle ?? null),
          ),
        ],
      });
    }

    // z-index contract: only an explicitly selected wire rises above nodes
    // (2000 > selected node z 1000); unselected wires stay at 0 behind nodes,
    // even when an incident node is selected or dragged.
    const displayEdges = edgeChecks.map((c) => ({
      ...c.edge,
      targetHandle: c.edge.targetHandle,
      type: "connection",
      zIndex: c.edge.selected ? 2000 : 0,
      ariaLabel: t("{{source}}から{{target}}の{{role}}への接続", {
        source: labels.get(c.edge.source) ?? t("接続元"),
        target: labels.get(c.edge.target) ?? t("接続先"),
        role: roleLabel(c.edge.targetHandle ?? "").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, t("入力")),
      }),
      data: {
        ...c.edge.data,
        invalid: !c.valid,
        description: t("{{source}}から{{target}}の{{role}}への接続", {
          source: labels.get(c.edge.source) ?? t("接続元"),
          target: labels.get(c.edge.target) ?? t("接続先"),
          role: roleLabel(c.edge.targetHandle ?? "").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, t("入力")),
        }),
      },
      style: c.valid
        ? {
            ...c.edge.style,
            stroke:
              (
                {
                  image: "#80bce5",
                  video: "#b69ae5",
                  audio: "#ce93c9",
                  text: "#9296a0",
                  document: "#d9b36a",
                } as Record<string, string>
              )[
                String(
                  outputType(
                    contentNodes.find((n) => n.id === c.edge.source)!,
                    catalog?.models ?? [],
                    descriptorRef.current,
                    c.edge.sourceHandle,
                  ),
                )
              ] ?? "#9296a0",
            strokeWidth: 2,
          }
        : { stroke: "var(--red)", strokeWidth: 2.5, strokeDasharray: "5 4" },
      label: c.valid ? undefined : t("要確認"),
      labelStyle: c.valid ? undefined : { fill: "var(--red)", fontSize: 10 },
      labelBgPadding: [3, 2] as [number, number],
    }));
    return { nodeData, displayEdges };
  }, [
    contentNodes,
    expiryClock,
    edges,
    catalog,
    uploadStatus,
    saveBusyIds,
    anyUploadBusy,
    authReady,
    publishOpen,
    saveState,
    workflow?.id,
    workflow?.version,
    userId,
    workflowId,
    operationEpoch,
    busyNodes,
    t,
    descriptors,
  ]);
  // Unmoved nodes keep their node object identity across drag frames; cache each
  // display wrapper by node object so unchanged nodes reach React Flow
  // referentially untouched (no store update, no re-render) while the dragged
  // node's new position flows through.
  const displayWrapperCache = useRef(
    new WeakMap<Node, { data: FlowNodeData & Record<string, unknown>; wrapper: Node }>(),
  );
  const displayNodes = useMemo(
    () =>
      nodes.map((n) => {
        const data = canvasDerived.nodeData.get(n.id) ?? (n.data as FlowNodeData & Record<string, unknown>);
        const hit = displayWrapperCache.current.get(n);
        if (hit && hit.data === data) return hit.wrapper;
        const wrapper = { ...n, data };
        displayWrapperCache.current.set(n, { data, wrapper });
        return wrapper;
      }),
    [nodes, canvasDerived],
  );
  const displayEdges = canvasDerived.displayEdges;

  if (!workflow)
    return (
      <div className="auth-wrap">
        <span className="muted">{t("読み込み中…")}</span>
      </div>
    );

  const palette = PALETTE_ORDER.filter((k) => canCreateNode(catalog, k));
  const typedChoices = ctx?.suggestMedia
    ? (ctx.toNodeId
        ? inputConnectionChoices(ctx.suggestMedia, catalog?.models ?? [])
        : connectionChoices(ctx.suggestMedia, catalog?.models ?? [])
      ).filter((choice) => canCreateNode(catalog, choice.kind))
    : [];
  // Human labels are matched on cards and choices; stable id sort is only an internal tie-breaker.

  return (
    <div className={`editor-root${filesOpen && !publishOpen ? " files-open" : ""}`}>
      <div className="editor-topbar">
        <div className="editor-group">
          <button className="editor-back" onClick={goBack} title={t("戻る")} aria-label={t("戻る")}>
            <ArrowLeft size={16} />
            <span className="editor-brand" aria-hidden="true">
              <img src="/brand-mark.png" alt="" className="brand-img" />
            </span>
          </button>
          <div className="editor-title-cell">
            {titleEditing ? (
              <textarea
                ref={titleRef}
                className="editor-title"
                rows={1}
                autoFocus
                value={name}
                disabled={!authReady}
                onFocus={(e) => {
                  const el = e.currentTarget;
                  el.setSelectionRange(el.value.length, el.value.length);
                }}
                onChange={(e) => saveName(e.target.value.replace(/\n/g, " "))}
                onBlur={() => setTitleEditing(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              // bounded display: real ellipsis signals truncation; tap opens the full title for editing
              <div
                className="editor-title editor-title-display nodrag"
                role="button"
                tabIndex={0}
                aria-label={t("ワークフロー名を編集")}
                onClick={() => {
                  if (authReady) setTitleEditing(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (authReady) setTitleEditing(true);
                  }
                }}
              >
                {name}
              </div>
            )}
          </div>
          <button
            className="btn btn-sm btn-primary editor-share-mobile"
            disabled={!authReady}
            onClick={() => setPublishOpen(true)}
          >
            <Share2 size={13} />
            {t("公開・共有")}
          </button>
          <span className="save-state">
            {saveState === "saving"
              ? t("保存中…")
              : saveState === "dirty"
                ? t("未保存")
                : saveState === "error"
                  ? t("保存エラー")
                  : t("保存済み")}
          </span>
        </div>
        <div className="editor-group">
          <button
            className="btn btn-sm"
            disabled={!authReady}
            aria-label={t("ファイル")}
            title={t("ファイル")}
            aria-expanded={filesOpen}
            onClick={() => setFilesOpen((v) => !v)}
          >
            <Folder size={15} />
          </button>
          <ZoomMenu />
          <button className="icon-btn" onClick={undo} title={t("元に戻す")}>
            <Undo2 size={15} />
          </button>
          <button className="icon-btn" onClick={redo} title={t("やり直す")}>
            <Redo2 size={15} />
          </button>
          <button
            className="btn btn-sm btn-primary editor-share-desktop"
            disabled={!authReady}
            onClick={() => setPublishOpen(true)}
          >
            <Share2 size={13} />
            {t("公開・共有")}
          </button>
        </div>
        {descriptors.capabilityRefs?.assetsTruncated ||
        descriptors.capabilityRefs?.resultsTruncated ||
        descriptors.capabilityRefs?.invalidNodes ? (
          <p
            ref={referenceNoticeRef}
            role="status"
            className="capability-reference-notice"
            style={{
              order: 99,
              flexBasis: "100%",
              width: "100%",
              boxSizing: "border-box",
              margin: 0,
              padding: "8px 12px",
              border: "1px solid var(--red,#ab4130)",
              background: "var(--ed-sheet,#fff)",
              color: "var(--red,#ab4130)",
              fontSize: 12,
              lineHeight: 1.5,
              overflowWrap: "anywhere",
              pointerEvents: "none",
            }}
          >
            保存された参照の一部を確認できません。参照を減らすか、入力の保存形式を確認してください。
          </p>
        ) : null}
      </div>
      <div className="canvas-files-row">
        <div
          className="canvas-wrap"
          onDragOver={(event) => {
            if (
              event.dataTransfer.types.includes("Files") ||
              (event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE) && catalog?.files?.reuseEnabled)
            ) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(event) => {
            if (event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE)) dropLibraryFile(event);
            else void dropOsFiles(event);
          }}
        >
          <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            edgeTypes={connectionEdgeTypes}
            onBeforeDelete={async ({ nodes: removedNodes, edges: removedEdges }) => {
              if (!authReadyRef.current || publishOpenRef.current || uploadBusyRef.current) return false;
              if (!removedNodes.length && !removedEdges.length) return false;
              setDeleteConfirm({ nodes: removedNodes, edges: removedEdges });
              return false; // actual removal happens only via the confirm dialog
            }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            connectionLineStyle={{ strokeDasharray: "6 4", strokeWidth: 2 }}
            onMoveStart={() => {
              userMoved.current = true;
            }}
            onPaneContextMenu={onPaneContextMenu}
            onNodeContextMenu={onNodeContextMenu}
            onPaneClick={closeConnectionMenu}
            onNodeClick={onNodeClick}
            panOnDrag={mode === "pan" ? true : [1, 2]}
            selectionOnDrag={mode === "select"}
            onInit={(rfi) => {
              zoomBus.rf = rfi;
            }}
            minZoom={0.1}
            proOptions={{ hideAttribution: true }}
            deleteKeyCode={["Backspace", "Delete"]}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--ed-dot, var(--canvas-dot))" />
          </ReactFlow>
          <ZoomSync />

          <CanvasToolbar
            mode={mode}
            onModeChange={setMode}
            onAddNode={(kind) => addNode(kind)}
            availableKinds={palette}
            disabled={!authReady || publishOpen || workflow.id !== workflowId}
          />

          {ctx && (
            <>
              <div
                className="popup-veil popup-veil--menu"
                style={{ zIndex: 39 }}
                onClick={closeConnectionMenu}
                aria-hidden
              />
              <div
                className="ctx-menu"
                style={{
                  left: Math.max(8, Math.min(ctx.x, window.innerWidth - 336)),
                  width: Math.min(328, window.innerWidth - 16),
                  maxHeight: Math.max(
                    0,
                    window.innerHeight - 24 - Math.max(8, Math.min(ctx.y, window.innerHeight - 340)),
                  ),
                  overflowY: "auto",
                  top: Math.max(8, Math.min(ctx.y, window.innerHeight - 340)),
                }}
              >
                <div className="ctx-title">{ctx.suggestMedia ? t("次のノードを追加") : t("ノードを追加")}</div>
                {!ctx.suggestMedia && clipReady && (
                  <button
                    className="ctx-item"
                    onClick={() => {
                      pasteNodes();
                      setCtx(null);
                    }}
                  >
                    {t("貼り付け")}
                  </button>
                )}
                {ctx.suggestMedia ? (
                  <>
                    {ctx.choiceKind && (
                      <button
                        className="ctx-item"
                        onClick={() =>
                          setCtx((current) =>
                            current &&
                            current.session === ctx.session &&
                            activeConnectionMenu.current === ctx.session &&
                            usedConnectionMenu.current !== ctx.session
                              ? { ...current, choiceKind: undefined }
                              : current,
                          )
                        }
                      >
                        ‹ {t("ノードの種類")}
                      </button>
                    )}
                    {ctx.choiceKind
                      ? typedChoices
                          .filter((c) => c.kind === ctx.choiceKind)
                          .map((choice) => {
                            const I = kindIcon(choice.kind);
                            return (
                              <button
                                key={choice.key}
                                className="ctx-item"
                                style={{ whiteSpace: "normal", textAlign: "left" }}
                                onClick={() => addNode(choice.kind, { x: ctx.flowX, y: ctx.flowY }, choice)}
                              >
                                <I size={15} />
                                {choice.label}
                              </button>
                            );
                          })
                      : [...new Set(typedChoices.map((c) => c.kind))].map((kind) => {
                          const choices = typedChoices.filter((c) => c.kind === kind),
                            I = kindIcon(kind),
                            label =
                              kind === "image" && ctx.suggestMedia === "image" && !ctx.toNodeId
                                ? t("画像を編集")
                                : kindLabel(kind);
                          return (
                            <button
                              key={kind}
                              className="ctx-item"
                              onClick={() => {
                                if (choices.length === 1) addNode(kind, { x: ctx.flowX, y: ctx.flowY }, choices[0]);
                                else
                                  setCtx((current) =>
                                    current &&
                                    current.session === ctx.session &&
                                    activeConnectionMenu.current === ctx.session &&
                                    usedConnectionMenu.current !== ctx.session
                                      ? { ...current, choiceKind: kind }
                                      : current,
                                  );
                              }}
                            >
                              <I size={15} />
                              {label}
                              {choices.length > 1 ? " ›" : ""}
                            </button>
                          );
                        })}
                    {!typedChoices.length && (
                      <div role="status" className="muted" style={{ padding: 12 }}>
                        {t("この出力から作成できるノードはありません。既存ノードの入力へ接続してください。")}
                      </div>
                    )}
                  </>
                ) : (
                  palette.map((k) => {
                    const I = kindIcon(k);
                    return (
                      <button key={k} className="ctx-item" onClick={() => addNode(k, { x: ctx.flowX, y: ctx.flowY })}>
                        <I size={15} />
                        {kindLabel(k)}
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}

          {nodeCtx && (
            <>
              <div
                className="popup-veil popup-veil--menu"
                style={{ zIndex: 39 }}
                onClick={() => setNodeCtx(null)}
                aria-hidden
              />
              <div
                className="ctx-menu"
                style={{
                  left: Math.max(8, Math.min(nodeCtx.x, window.innerWidth - 200)),
                  top: Math.max(8, Math.min(nodeCtx.y, window.innerHeight - 120)),
                }}
              >
                <button
                  className="ctx-item"
                  onClick={() => {
                    copySelectedNodes();
                    setNodeCtx(null);
                  }}
                >
                  {t("コピー")}
                </button>
                {clipReady && (
                  <button
                    className="ctx-item"
                    onClick={() => {
                      pasteNodes();
                      setNodeCtx(null);
                    }}
                  >
                    {t("貼り付け")}
                  </button>
                )}
              </div>
            </>
          )}

          {catalogErr && (
            <div className="toast err" style={{ position: "absolute", top: 14, left: 14, zIndex: 50 }}>
              {t("カタログを取得できません:")} {catalogErr}
            </div>
          )}
        </div>

        {filesOpen && (
          <FilesSidebar
            key={JSON.stringify([userId, workflowId, inputOperationEpoch.current])}
            currentWorkflowId={workflowId}
            contextKey={JSON.stringify([userId, workflowId, inputOperationEpoch.current])}
            loadPage={loadFiles}
            active={authReady && workflow.id === workflowId && !publishOpen}
            onClose={() => setFilesOpen(false)}
            reloadSignal={filesVersion}
            onDropFiles={(files) => void uploadToLibrary(files)}
            creationAvailable={canCreateNode(catalog, "upload")}
            reuseEnabled={catalog?.files?.reuseEnabled === true && canCreateNode(catalog, "upload")}
            generatedDropsEnabled={catalog?.files?.reuseEnabled === true && canCreateNode(catalog, "upload")}
            onSelect={(asset) =>
              void reuseFile(asset, JSON.stringify([userId, workflowId, inputOperationEpoch.current]))
            }
            onSaveAsset={(asset) => void saveAssetToFiles(asset.id)}
            onDragAsset={(asset) => {
              draggedFile.current = asset
                ? { asset, context: JSON.stringify([userId, workflowId, inputOperationEpoch.current]) }
                : null;
            }}
            onUpload={() => libFileInput.current?.click()}
          />
        )}
      </div>

      <input
        ref={fileInput}
        type="file"
        accept={studioUploadAccept()}
        style={{ display: "none" }}
        onChange={(e) => {
          onUploadFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={libFileInput}
        type="file"
        multiple
        accept={studioUploadAccept()}
        style={{ display: "none" }}
        onChange={(e) => {
          void uploadToLibrary([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />

      {draft && (
        <div
          className="card"
          style={{
            position: "absolute",
            top: 14,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 45,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: "12px 14px",
            maxWidth: 560,
            width: "min(560px, calc(100% - 28px))",
          }}
        >
          <span style={{ fontSize: 12, lineHeight: 1.6 }}>
            {workflow && draft.baseVersion === workflow.version
              ? t("保存できなかった編集があります（{{when}}）。", {
                  when: new Date(draft.savedAt).toLocaleString(dateLocale()),
                })
              : t("保存できなかった編集がありますが、サーバー上に新しい変更があるため自動では復元できません。")}
          </span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {workflow && draft.baseVersion !== workflow.version && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  const blob = new Blob(
                    [JSON.stringify({ name: draft.name, graph: draft.graph, savedAt: draft.savedAt }, null, 2)],
                    { type: "application/json" },
                  );
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = `${draft.name || "workflow"}-unsaved-draft.json`;
                  a.click();
                  URL.revokeObjectURL(a.href);
                }}
              >
                {t("下書きを保存（DL）")}
              </button>
            )}
            {workflow && draft.baseVersion !== workflow.version && (
              <button
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  try {
                    const { workflow: created } = await studio.createWorkflow(
                      t("{{name}}（復元）", { name: draft.name || name }),
                      draft.graph,
                    );
                    try {
                      localStorage.removeItem(draft.key);
                    } catch {}

                    setDraft(null);
                    toast(t("未保存の編集を新しいワークフローとして復元しました。"));
                    navigate({ to: "/studio/$workflowId", params: { workflowId: created.id } });
                  } catch (e: any) {
                    toast(e.message ?? t("復元できませんでした"), true);
                  }
                }}
              >
                {t("新規として復元")}
              </button>
            )}
            {workflow && draft.baseVersion === workflow.version && (
              <button
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const ns = draft.graph.nodes.map((n) => ({ ...n, type: "studio" })) as Node[];
                  const es = draft.graph.edges.map((e) => ({ ...e })) as Edge[];
                  setNodes(ns);
                  setEdges(es);
                  if (draft.name) setName(draft.name);
                  pushHistory(ns, es);
                  scheduleSave(ns, es, draft.name);
                  setDraft(null);
                  try {
                    localStorage.removeItem(draft.key);
                  } catch {}

                  toast(t("未保存の編集を復元しました。保存状態を確認してください。"));
                }}
              >
                {t("復元する")}
              </button>
            )}
            <button
              className="btn btn-sm"
              onClick={() => {
                setDraft(null);
                try {
                  localStorage.removeItem(draft.key);
                } catch {}
              }}
            >
              {t("破棄")}
            </button>
          </div>
        </div>
      )}

      {!authReady && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 70,
            display: "grid",
            placeItems: "center",
            background: "var(--canvas)",
          }}
        >
          <span className="muted">{t("認証を確認しています…")}</span>
        </div>
      )}

      {purchaseOpen && (
        <PurchaseModal workflowId={workflowId} reason={purchaseReason} onClose={() => setPurchaseOpen(false)} />
      )}
      {deleteConfirm && (
        <VeilDialog label={t("削除の確認")} onClose={() => setDeleteConfirm(null)}>
          <h2>{t("ノードを削除しますか？")}</h2>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            {deleteConfirm.nodes.length > 1
              ? t("{{count}}件のノードと接続が削除されます。", { count: deleteConfirm.nodes.length })
              : deleteConfirm.nodes.length === 1
                ? t("「{{label}}」とその接続が削除されます。", {
                    label: String(
                      deleteConfirm.nodes[0]?.data?.displayLabel ?? deleteConfirm.nodes[0]?.data?.label ?? "",
                    ),
                  })
                : t("接続を削除しますか？")}
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="btn btn-sm" onClick={() => setDeleteConfirm(null)}>
              {t("キャンセル")}
            </button>
            <button
              className="btn btn-sm btn-primary"
              onClick={() => {
                const d = deleteConfirm;
                setDeleteConfirm(null);
                performDelete(d.nodes, d.edges);
              }}
            >
              {t("削除する")}
            </button>
          </div>
        </VeilDialog>
      )}

      {publishOpen && (
        <PublishDialog
          workflow={workflow}
          onClose={() => setPublishOpen(false)}
          onFlush={flushNow}
          runSerialized={runSerialized}
          onSaved={(w) => {
            setWorkflow(w);
            // publish bumps the server version; adopt it so the next autosave does not 409
            if (typeof w.version === "number" && w.version > versionRef.current) versionRef.current = w.version;
            setPublishOpen(false);
          }}
        />
      )}
    </div>
  );
}

export function EditorPage() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  );
}

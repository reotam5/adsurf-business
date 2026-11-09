import { retainedOutputRun } from "./retained-output";
import { CanvasToolbar } from "./canvas-toolbar";
import { FilesSidebar } from "./files-sidebar";
import { FILE_LIBRARY_DRAG_TYPE } from "./files-library-contract";
import type { FileLibraryAsset, FileLibraryLoader, FileLibraryPage } from "./files-library-contract";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, ReactFlowProvider, Background, BackgroundVariant, applyNodeChanges, useReactFlow, useViewport, type Edge, type Node, type Connection, type OnConnectStart, type OnConnectEnd } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import { ArrowLeft, Undo2, Redo2, Share2, Folder, ChevronDown } from "lucide-react";
import {
  api, studio, STUDIO_UPLOAD_KIND_MAX_BYTES, STUDIO_UPLOAD_LIMIT_LABEL, type Catalog, type FlowNodeData, type Graph, type WireType, type Run, type Workflow, StudioError,
} from "../api";
import { connectionEdgeTypes } from "./connection-edge";
import { nodeTypes, nodeCallbacks, type DisplayQuote } from "./nodes";
import { requiredParamMissing, roleLabel, capabilities, outputType, usableMedia, checkEdges, nodePortErrors, inputIntent, SOURCE_OUTPUT_UNVERIFIED } from "./model-ports";
import { PALETTE_ORDER, kindIcon, kindLabel } from "./node-definition";
import { toast } from "../toasts";
import { PurchaseModal } from "./purchase-modal";
import { useTranslation } from "react-i18next";
import { authClient } from "../auth";

import { connectionChoices, inputConnectionChoices, connectionEndPoint, type ConnectionChoice } from "./connection-menu-plan";
import { PublishDialog } from "./publish-dialog";
import { VeilDialog } from "./veil-dialog";
import { dateLocale } from "../i18n";
import "./editor-theme.css";

type CtxMenu = { x: number; y: number; flowX: number; flowY: number; fromNodeId?: string; toNodeId?:string; toRole?:string; targetModel?:string; choiceKind?:string; session?:string; suggestMedia?: WireType; sourceModel?:string; operationEpoch?:number; workflow?:string; userId?:string|null } | null;

// Sort object keys only. Array order and every persisted graph value remain significant.
function canonicalDraftValue(value: unknown): string {
  const normalize = (v: any): any => Array.isArray(v) ? v.map(normalize) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, normalize(v[k])])) : v;
  return JSON.stringify(normalize(value));
}

function quoteGraphContext(userId:string|null|undefined,workflowId:string,operation:number,authReady:boolean,nodes:Node[],edges:Edge[],catalog:Catalog|null):string {
 return JSON.stringify([userId,workflowId,operation,authReady,catalog?.models.map(m=>[m.id,m.kind,m.executable,m.disabledReason,m.parameters,m.capabilities]),catalog?.nodeTypes,nodes.map(n=>[n.id,n.data.kind,n.data.modelId,n.data.prompt,n.data.parameters,n.data.assetId,n.data.outputText,n.data.stale,n.data.runReadError,(n.data.run as Run|undefined)?.id,(n.data.run as Run|undefined)?.status,(n.data.run as Run|undefined)?.stale,(n.data.run as Run|undefined)?.output,n.data.outputRun,n.data.uploadResolved]),edges.map(e=>[e.id,e.source,e.target,e.sourceHandle,e.targetHandle])]);
}

// CPY: app-session node clipboard. Module scope so the buffer survives editor
// unmount/remount when navigating between workflows in the same signed-in
// session; tagged with the copying user and dropped on account switch, and
// never written to localStorage or the OS clipboard (no cross-account or
// cross-session graph leakage). A full page reload clears it naturally.
type NodeClipData = { nodes: Array<{ kind: string; label?: string; prompt?: string; modelId?: string; parameters?: Record<string, unknown>; assetId?: string; dx: number; dy: number }>; edges: Array<{ source: number; target: number; sourceHandle?: string | null; targetHandle?: string | null }>; external: Array<{ dir: "in" | "out"; selIdx: number; otherId: string; sourceHandle?: string | null; targetHandle?: string | null }>; anchorX: number; anchorY: number; generation: number };
const nodeClipboardStore: { current: (NodeClipData & { userId: string | null }) | null } = { current: null };

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
// Fallback only - the server catalog's nodeTypes[].executable is the source of truth (preview is
// a non-executable utility kind there; quoting it server-side returns node_not_executable).
const RUNNABLE = (kind: string) => kind !== "text" && kind !== "upload" && kind !== "preview";

function related(nodeId: string, edges: Edge[], dir: "down" | "up"): string[] {
  const out: string[] = [];
  const seen = new Set<string>([nodeId]);
  let frontier = [nodeId];
  while (frontier.length) {
    const next: string[] = [];
    for (const e of edges) {
      const [from, to] = dir === "down" ? [e.source, e.target] : [e.target, e.source];
      if (frontier.includes(from) && !seen.has(to)) { seen.add(to); out.push(to); next.push(to); }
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
  for (const e of edges) if (set.has(e.source) && set.has(e.target)) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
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
  image: 400, video: 430, voice: 360, sfx: 340, bgm: 340, llm: 380, text: 300, preview: 380, upload: 320,
};
type Rect = { x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;

function freeSpot(prefer: { x: number; y: number }, kind: string, existing: Node[], maxX=Infinity): { x: number; y: number } {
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
        const x = prefer.x + dx * stepX, y = prefer.y + dy * stepY;
        slots.push({ x, y, d: (dx * stepX) ** 2 + (dy * stepY) ** 2 });
      }
    }
  }
  slots.sort((a, b) => a.d - b.d || b.x - a.x);
  for (const sl of slots) {
    const c: Rect = { x: sl.x, y: sl.y, w: cand.w, h: cand.h };
    if (c.x<=maxX&&!rects.some((r) => overlaps(c, r))) return { x: c.x, y: c.y };
  }
  // Fallback: below the lowest occupied bound.
  const bottom = Math.max(...rects.map((r) => r.y + r.h), prefer.y);
  return { x: prefer.x, y: bottom + GAP };
}

function stripRuntime(d: FlowNodeData & Record<string, unknown>): FlowNodeData {
  const { label, kind, modelId, prompt, parameters, assetId, selectedRunId } = d;
  const out: FlowNodeData = { label, kind };
  if (modelId) out.modelId = modelId;
  if (prompt) out.prompt = prompt;
  if (parameters) out.parameters = parameters;
  if (assetId) out.assetId = assetId;
  if (selectedRunId) out.selectedRunId = selectedRunId; // HIS: keep the history pin across saves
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
    return () => { zoomBus.subs.delete(f); };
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
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  els.forEach((el) => {
    const b = el.getBoundingClientRect();
    minX = Math.min(minX, b.left); minY = Math.min(minY, b.top);
    maxX = Math.max(maxX, b.right); maxY = Math.max(maxY, b.bottom);
  });
  const cw = maxX - minX, ch = maxY - minY;
  if (cw <= 0 || ch <= 0) return;
  const vp0 = rf.getViewport();
  const availW = prect.width * 0.92, availH = Math.max(prect.height - FIT_INSET_TOP - FIT_INSET_BOTTOM, 200);
  // DOM rects are already zoom-scaled: multiply the fit ratio by the CURRENT zoom.
  const z = Math.min(Math.max(vp0.zoom * Math.min(availW / cw, availH / ch), 0.1), 1.5);
  // world coords of the content center, then the viewport that places it at the inset center
  const wcx = (minX + maxX) / 2 - prect.left, wcy = (minY + maxY) / 2 - prect.top;
  const wx = (wcx - vp0.x) / vp0.zoom, wy = (wcy - vp0.y) / vp0.zoom;
  const tx = prect.width / 2 - wx * z, ty = FIT_INSET_TOP + availH / 2 - wy * z;
  rf.setViewport({ x: tx, y: ty, zoom: z });
}
function ZoomMenu() {
  const { t } = useTranslation();
  const bus = useZoomBus();
  const pct = Math.round(bus.zoom * 100);
  const itemStyle = { display: "block", width: "100%", padding: "8px 12px", minHeight: 40, borderRadius: 5, cursor: "pointer", outlineOffset: -2 };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button className="btn btn-sm" title={t("表示倍率")} aria-label={`${t("表示倍率")} ${pct}%`}>{pct}%<ChevronDown size={12} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="option-menu" align="end" sideOffset={6} collisionPadding={12} aria-label={t("表示倍率")} onKeyDown={e=>e.stopPropagation()} style={{minWidth:120}}>
        <DropdownMenu.RadioGroup value={String(pct)}>
          {[50, 75, 100, 125, 150, 200].map(z=><DropdownMenu.RadioItem key={z} value={String(z)} style={itemStyle} onSelect={()=>bus.rf?.zoomTo(z/100)}>{z}%<DropdownMenu.ItemIndicator> ✓</DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator style={{height:1,background:"var(--line)",margin:"4px 0"}}/>
        <DropdownMenu.Item style={itemStyle} onSelect={()=>{if(bus.rf)fitClearingChrome(bus.rf)}}>{t("全体を表示")}</DropdownMenu.Item>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Canvas() {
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
    if (router.history.canGoBack()) router.history.back(); else navigate({ to: "/studio" });
  };
  const rf = useReactFlow();
  zoomBus.rf = rf;

  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [filesOpen,setFilesOpen]=useState(false);
  const [filesVersion,setFilesVersion] = useState(0);
  const draggedFile=useRef<{asset:FileLibraryAsset;context:string}|null>(null);
  const reuseSequence=useRef(0);
  const loadFiles=useCallback<FileLibraryLoader>((query,signal)=>api<FileLibraryPage>("/api/studio/assets"+(Object.keys(query).length?"?"+new URLSearchParams(query):""),{signal}),[]);
  useEffect(() => { (window as any).__cat = catalog; }, [catalog]);
  const [nodes, setNodes] = useState<Node[]>([]);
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
    const onResize = () => { if (!userMoved.current) fitClearingChrome(rf); };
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
  const [mode, setMode] = useState<"select" | "pan">("pan");
  // BUY: saved-PM prerequisite (server code payment_method_required) opens the purchase
  // chooser instead of a dead-end toast. Purchase is always the user's explicit choice.
  const [purchaseOpen, setPurchaseOpen] = useState(false);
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
  const edgesRef = useRef<Edge[]>([]);
  nodesRef.current = nodes; edgesRef.current = edges; nameRef.current = name;

  const history = useRef<{ nodes: Node[]; edges: Edge[] }[]>([]);
  const historyIdx = useRef(-1);
  const lastHistPush = useRef(0);
  const histTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const usedConnectionMenu=useRef<string|null>(null);
  const activeConnectionMenu=useRef<string|null>(null);
  const closeConnectionMenu=()=>{activeConnectionMenu.current=null;setCtx(null);};
  const pendingFrom = useRef<{ nodeId: string; media: string; targetRole?:string; workflow:string; userId:string|null|undefined; operationEpoch:number; sourceModel:string } | null>(null);
  const uploadBusyRef = useRef(false);
  const [uploadStatus, setUploadStatus] = useState<Record<string, {busy:boolean;error?:string}>>({});
  const [saveBusyIds, setSaveBusyIds] = useState<Record<string, boolean>>({});
  const saveInFlight = useRef<Set<string>>(new Set());
  const pendingUploadNode = useRef<string | null>(null);
  const inputOperationEpoch = useRef(0);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const libFileInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const input = fileInput.current;
    const cancel = () => { pendingUploadNode.current = null; };
    input?.addEventListener("cancel", cancel);
    return () => input?.removeEventListener("cancel", cancel);
  }, [workflow]);

  // ---- serialized autosave queue: one in flight, coalesced, version-guarded ----
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const pendingSnap = useRef<{ key: string | null; userId: string | null; wfId: string; name: string; graph: Graph; seq: number; epoch: number } | null>(null);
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
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  // No editor mutation until the authenticated identity is resolved AND stable: an edit captured in
  // the cold pending window would carry no draft identity - lost work on flush and a cross-session
  // key risk. The veil below blocks pointer interaction; these guards block every mutation path.
  const authReady = authResolved && !!userId;
  const authReadyRef = useRef(authReady);
  authReadyRef.current = authReady;
  useEffect(()=>{closeConnectionMenu();return()=>{inputOperationEpoch.current+=1;pendingFrom.current=null;activeConnectionMenu.current=null;};},[workflowId,userId,catalog]);
  const draftKeyFor = (uid: string, wfId: string) => `adsurf.unsavedDraft.${uid}.${wfId}`;
  const [draft, setDraft] = useState<{ key: string; name: string; graph: Graph; baseVersion: number; savedAt: string; raw: string } | null>(null);
  // One snap object per edit, shared by dirtySnap and pendingSnap: an ack of an older save can never clear a newer edit.
  type Snap = { key: string | null; userId: string | null; wfId: string; name: string; graph: Graph; seq: number; epoch: number };
  const dirtySnap = useRef<Snap | null>(null);
  const editSeq = useRef(0);   // monotonic per edit: a late ack must never mark a newer edit as saved
  const epoch = useRef(0);     // bumped on every workflow switch: responses from the old workflow apply nothing
  // Preserve the draft locally FIRST, then attempt a keepalive save. Used by unmount, tab close, and A->B route changes.
  const unloadFlushed = useRef(new WeakSet<Snap>());
  const flushDirtySnap = (snap: Snap) => {
    // Mutations are gated on authReady, so every snap carries its captured identity key. This guard
    // is defensive only: a keyless snap must not write a draft under a key it cannot own.
    if (!snap.key || unloadFlushed.current.has(snap)) return;
    unloadFlushed.current.add(snap);
    const marker = JSON.stringify({ name: snap.name, graph: snap.graph, baseVersion: versionRef.current, savedAt: new Date().toISOString(), seq: snap.seq });
    try { localStorage.setItem(snap.key, marker); } catch {}
    void studio.saveWorkflow(snap.wfId, { name: snap.name, graph: snap.graph, expectedVersion: versionRef.current }, { keepalive: true })
      .then(() => {
        // remove only if the stored draft is still THIS edit - a newer edit (e.g. after bfcache restore) must survive
        try {
          const raw = snap.key ? localStorage.getItem(snap.key) : null;
          if (snap.key && raw === marker) localStorage.removeItem(snap.key);
        } catch {}
      })
      .catch(() => { unloadFlushed.current.delete(snap); /* draft stays preserved; later retry or explicit recovery */ });
  };

  const graphOf = (ns: Node[], es: Edge[]): Graph => ({
    nodes: ns.map((n) => ({ id: n.id, type: "studio", position: n.position, data: stripRuntime(n.data as FlowNodeData & Record<string, unknown>) })) as Graph["nodes"],
    edges: es.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined })),
  });

  const flushSaves = useCallback(async (): Promise<boolean> => {
    while (pendingSnap.current) {
      const snap = pendingSnap.current;
      if (snap.wfId !== workflowId) { pendingSnap.current = null; continue; } // stale snapshot from a previous workflow
      pendingSnap.current = null;
      setSaveState("saving");
      try {
        const { workflow: w } = await studio.saveWorkflow(snap.wfId, {
          name: snap.name, graph: snap.graph, expectedVersion: versionRef.current,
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
          try { if (snap.key) localStorage.removeItem(snap.key); } catch {}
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

  const enqueueSave = useCallback((snap?: Snap) => {
    pendingSnap.current = snap ?? dirtySnap.current ?? {
      key: userIdRef.current ? draftKeyFor(userIdRef.current, workflowId) : null,
      userId: userIdRef.current,
      wfId: workflowId, name: nameRef.current, graph: graphOf(nodesRef.current, edgesRef.current),
      seq: editSeq.current, epoch: epoch.current,
    };
    dirtySnap.current = pendingSnap.current;
    setSaveState("dirty");
    saveChain.current = saveChain.current.then(async () => { await flushSaves(); });
  }, [flushSaves, workflowId]);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleSave = useCallback((ns?: Node[], es?: Edge[], newName?: string) => {
    setSaveState("dirty");
    editSeq.current += 1;
    dirtySnap.current = {
      key: userIdRef.current ? draftKeyFor(userIdRef.current, workflowId) : null,
      userId: userIdRef.current,
      wfId: workflowId, name: newName ?? nameRef.current, graph: graphOf(ns ?? nodesRef.current, es ?? edgesRef.current),
      seq: editSeq.current, epoch: epoch.current,
    };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => enqueueSave(), 800);
  }, [enqueueSave, workflowId]);

  const flushNow = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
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
    saveChain.current = task.then(() => {}, () => {});
    return task.then(({ result, okEpoch }) => {
      if (!okEpoch) throw new StudioError(409, "workflow_changed", t("ワークフローが切り替わったため、結果を反映しませんでした。"));
      return result;
    });
  }, []);


  // ---- load (workflow + catalog + latest runs for output restore) ----
  useEffect(() => {
    let cancelled = false;
    epoch.current += 1; // invalidate in-flight saves from the previous workflow
    Promise.all([
      studio.getWorkflow(workflowId),
      studio.catalog(),
      studio.workflowRuns(workflowId).catch(() => ({ runs: [] as Run[] })),
    ]).then(async ([w, c, r]) => {
      // Execution status and retained output are independent. Load succeeded
      // history only where latest-per-node cannot supply the displayed output.
      const needHistory = w.workflow.graph.nodes.filter(n =>
        n.data.kind !== "upload" && n.data.kind !== "text" &&
        (r.runs.filter(x => x.nodeId === n.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0]?.status !== "succeeded" ||
          (!!n.data.selectedRunId && !r.runs.some(x => x.id === n.data.selectedRunId)))
      );
      const histories: { nodeId: string; runs: Run[] }[] = [];
      const historyReadFailed = new Set<string>();
      // Hydration only, max four concurrent history reads, never a poll loop.
      for (let i = 0; i < needHistory.length && !cancelled; i += 4) {
        histories.push(...await Promise.all(needHistory.slice(i, i + 4).map(async n => {
          try { return { nodeId: n.id, runs: (await studio.nodeRuns(workflowId, n.id)).runs }; }
          catch { historyReadFailed.add(n.id); return { nodeId: n.id, runs: [] as Run[] }; }
        })));
      }
      const retainedRuns = [...r.runs, ...histories.flatMap(h => h.runs)];
      // Explicit pins can be older than both list windows. Resolve their own
      // authenticated record, never substitute a different run behind the pin.
      const missingPins = w.workflow.graph.nodes.filter(n => n.data.selectedRunId &&
        !retainedRuns.some(r => r.id === n.data.selectedRunId));
      for (let i = 0; i < missingPins.length && !cancelled; i += 4) {
        await Promise.all(missingPins.slice(i, i + 4).map(async n => {
          try {
            const { run: pinned } = await studio.getRun(n.data.selectedRunId!);
            if (pinned.id === n.data.selectedRunId && pinned.workflowId === workflowId && pinned.nodeId === n.id && retainedOutputRun(pinned, n.data.kind)) retainedRuns.push(pinned);
          } catch (error) {
            if (!(error instanceof StudioError && error.status === 404)) historyReadFailed.add(n.id);
          }
        }));
      }
      if (cancelled) return;
      setWorkflow(w.workflow);
      versionRef.current = w.workflow.version;
      setName(w.workflow.name);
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
        const candidates = retainedRuns.filter(x => x.nodeId === n.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
        const latestSucceededRun = candidates.find(x => retainedOutputRun(x, n.data.kind)) ?? null;
        const pinned = n.data.selectedRunId ? candidates.find(x => x.id === n.data.selectedRunId) : null;
        const shown = retainedOutputRun(n.data.selectedRunId ? pinned : latestSucceededRun, n.data.kind);
        // The run list is authoritative for current output currency. Always
        // clear prior runtime state before overlaying only the returned run.
        const extra: Record<string, unknown> = {run:null,outputRun:shown,latestSucceededRun,outputUrl:null,outputDownloadUrl:null,outputKind:null,outputText:null,stale:false,runReadError:historyReadFailed.has(n.id) ? t("履歴を確認できません。再読み込みしてください。") : n.data.selectedRunId && !shown ? t("選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。") : null,uploadResolved:false};
        if (n.data.kind === "upload") {
          extra.outputKind=null; extra.outputUrl=null; extra.uploadResolved=false;
          const asset=n.data.assetId ? w.uploadAssets?.[n.data.assetId] : undefined;
          if(asset && asset.id===n.data.assetId && ["image","video","audio"].includes(asset.kind)) {
            extra.outputKind=asset.kind;
            extra.outputUrl=asset.url??null;
            extra.uploadResolved=true;
          }
        }
        if (run && n.data.kind !== "upload" && n.data.kind !== "text") {
          extra.run = run;
          extra.stale=run.stale===true;
        }
        if (shown && n.data.kind !== "upload" && n.data.kind !== "text") {
          const asset = shown.output?.assets?.[0];
          if (asset) { extra.outputUrl = asset.url; extra.outputDownloadUrl = asset.downloadUrl ?? null; extra.outputKind = asset.kind; }
          if (shown.output?.text) extra.outputText = shown.output.text;
          extra.stale = shown.stale === true || asset?.stale === true;
        }
        return { ...n, type: "studio", data: { ...n.data, ...extra } };
      });
      const es = w.workflow.graph.edges.map(e=>({...e}));
      setNodes(ns); setEdges(es);
      history.current = [{ nodes: ns, edges: es }];
      historyIdx.current = 0;
    }).catch((e) => {
      if (cancelled) return;
      toast(e.message ?? t("ワークフローを開けませんでした"), true);
      studio.catalog().then(setCatalog).catch((ce) => setCatalogErr(ce.message ?? t("カタログを取得できません")));
    });
    return () => {
      cancelled = true;
      if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; } // never fire a pending debounce into the next workflow
      // A->B route change is NOT an unmount: flush A's unsaved snapshot here, keyed to A only
      const snap = dirtySnap.current;
      if (snap && snap.wfId === workflowId) { dirtySnap.current = null; flushDirtySnap(snap); }
    };
  }, [workflowId]);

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
    if (!authReady || !userId || !draft || !workflow || workflow.id !== workflowId ||
        draft.key !== draftKeyFor(userId, workflowId)) return;
    if (draft.name !== workflow.name || canonicalDraftValue(draft.graph) !== canonicalDraftValue(workflow.graph)) return;
    try {
      if (localStorage.getItem(draft.key) !== draft.raw) return; // a newer marker must survive
      localStorage.removeItem(draft.key);
      setDraft(null);
    } catch {} // storage failure leaves explicit recovery available
  }, [authReady, userId, workflowId, workflow, draft]);

  // full unmount: flush the latest snapshot with keepalive; a failure leaves a visible recovery marker
  useEffect(() => () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const snap = dirtySnap.current;
    if (snap) { dirtySnap.current = null; flushDirtySnap(snap); }
  }, []);

  // tab close / reload: same keepalive flush
  useEffect(() => {
    const onUnload = () => {
      const snap = dirtySnap.current;
      if (!snap) return;
      flushDirtySnap(snap);
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    return () => { window.removeEventListener("beforeunload", onUnload); window.removeEventListener("pagehide", onUnload); };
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
    if (!throttle) { if (histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;} doPush(); return; }
    if (Date.now() - lastHistPush.current > 1500) doPush();
    else {
      if (histTimer.current) clearTimeout(histTimer.current);
      histTimer.current = setTimeout(()=>{histTimer.current=null;doPush();}, 1500);
    }
  }, []);

  const commit = useCallback((ns: Node[], es: Edge[], throttleHist = false) => {
    if (!authReadyRef.current) return; // no mutation before authenticated identity is stable
    if (publishOpenRef.current) return; // no graph mutation while a publish is open/in flight
    setNodes(ns); setEdges(es);
    pushHistory(ns, es, throttleHist);
    scheduleSave(ns, es);
  }, [pushHistory, scheduleSave]);

  const restoreHistory = (h:{nodes:Node[];edges:Edge[]}) => {
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;}
    const current=nodesRef.current,es=edgesRef.current;
    const signature=(n:Node,edges:Edge[])=>{const d=n.data;return canonicalDraftValue([{kind:d.kind,modelId:d.modelId??null,prompt:d.prompt??"",parameters:d.parameters??{},assetId:d.assetId??null},edges.filter(e=>e.target===n.id).map(e=>[e.source,e.sourceHandle??null,e.targetHandle??null])]);};
    const changed=h.nodes.filter(n=>{const old=current.find(x=>x.id===n.id);return !old||signature(old,es)!==signature(n,h.edges);});
    const affected=new Set(changed.flatMap(n=>[n.id,...related(n.id,[...es,...h.edges],"down")]));
    const runtimeKeys=["run","outputRun","latestSucceededRun","outputUrl","outputDownloadUrl","outputKind","outputText","stale","runReadError","uploadResolved"];
    const ns=h.nodes.map(n=>{const now=current.find(x=>x.id===n.id);const data={...n.data};if(now)for(const key of runtimeKeys)data[key]=now.data[key];
      if(data.kind==="upload"&&(!now||now.data.assetId!==data.assetId)){data.outputUrl=null;data.outputDownloadUrl=null;data.outputKind=null;data.uploadResolved=false;}
      // History restores graph edits, never output currency. Server invalidation
      // is monotonic until a new run; Undo must not resurrect an old fresh flag.
      if(affected.has(n.id)&&(data.outputUrl||data.outputText))data.stale=true;
      return {...n,data};
    });
    closeConnectionMenu();nodesRef.current=ns;edgesRef.current=h.edges;setNodes(ns);setEdges(h.edges);scheduleSave(ns,h.edges);
    // Restored input nodes need fresh server resolution, not a historical URL.
    // Never revive generated freshness or descendant outputs from Undo.
    const restoreContext=JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]);
    for(const n of ns.filter(n=>n.data.kind==="upload"&&n.data.assetId&&!n.data.uploadResolved)){
      const assetId=String(n.data.assetId);
      void flushNow().then(saved=>saved?studio.getWorkflow(workflowId):null).then(result=>{
        if(!authReadyRef.current||publishOpenRef.current||restoreContext!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
        const resolved=result?.uploadAssets?.[assetId];
        if(!resolved||!resolved.url||!["image","video","audio"].includes(resolved.kind))return;
        const hydrate=(current:Node[])=>current.map(node=>node.id===n.id&&node.data.kind==="upload"&&node.data.assetId===assetId?{...node,data:{...node.data,outputUrl:resolved.url,outputKind:resolved.kind,uploadResolved:true}}:node);
        nodesRef.current=hydrate(nodesRef.current);setNodes(current=>hydrate(current));
      }).catch(()=>{});
    }

  };

  const undo = () => {
    if (uploadBusyRef.current) return;
    if (!authReadyRef.current) return;
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;pushHistory(nodesRef.current,edgesRef.current);}
    if (historyIdx.current <= 0) return;
    historyIdx.current -= 1;
    const h = history.current[historyIdx.current];
    restoreHistory(h);
  };
  const redo = () => {
    if (uploadBusyRef.current) return;
    if (!authReadyRef.current) return;
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;pushHistory(nodesRef.current,edgesRef.current);return;}
    if (historyIdx.current >= history.current.length - 1) return;
    historyIdx.current += 1;
    const h = history.current[historyIdx.current];
    restoreHistory(h);
  };

  // ---- node callbacks ----
  const saveAssetToFiles = useCallback(async (assetId: string) => {
    if (catalog?.files?.reuseEnabled !== true || saveInFlight.current.has(assetId)) return;
    saveInFlight.current.add(assetId); setSaveBusyIds(s => ({...s, [assetId]: true}));
    try {
      const result = await api<{asset:{id:string;name:string};deduplicated?:boolean}>(`/api/studio/assets/${encodeURIComponent(assetId)}/save-to-files`,{method:"POST",body:JSON.stringify({})});
      toast(result.deduplicated ? t("この出力はすでにファイルに保存されています。") : t("ファイルに保存しました。ファイルから入力として使えます。"));
    } catch (error: any) { toast(error.message ?? t("ファイルを保存できませんでした。"), true); }
    finally { saveInFlight.current.delete(assetId); setSaveBusyIds(s => ({...s, [assetId]: false})); }
  }, [catalog]);
  nodeCallbacks.onSaveOutput = (id: string) => {
    const node = nodesRef.current.find(n => n.id === id);
    const runOut = (node?.data.run as Run | undefined)?.output as { assets?: Array<{ id: string; stale?: boolean }> } | undefined;
    const asset = (runOut?.assets ?? []).find(a => a.stale);
    if (!asset) { toast(t("保存できる出力がありません。"), true); return; }
    void saveAssetToFiles(asset.id);
  };
  nodeCallbacks.onChooseUpload = (id: string) => {
    if(!authReadyRef.current||publishOpenRef.current||!nodesRef.current.some(n=>n.id===id&&n.data.kind==="upload"))return;
    if (uploadBusyRef.current) { toast(t("アップロードが終わるまでお待ちください。")); return; }
    pendingUploadNode.current = id;
    fileInput.current?.click();
  };
  nodeCallbacks.models = useMemo(() => catalog?.models ?? [], [catalog]);
  nodeCallbacks.busyNodes = busyNodes;

  const markDownstreamStale = useCallback((id: string, ns: Node[], es: Edge[]) => {
    const down = new Set(related(id, es, "down"));
    return ns.map((n) => down.has(n.id) && ((n.data as any).outputUrl || (n.data as any).outputText) ? { ...n, data: { ...n.data, stale: true } } : n);
  }, []);

  // edits invalidate the node's own result too (it no longer reflects its inputs), not only downstream
  const markSelfAndDownstreamStale = useCallback((id: string, ns: Node[]): Node[] => {
    const marked = markDownstreamStale(id, ns, edgesRef.current);
    return marked.map((n) => {
      if (n.id !== id) return n;
      const d = n.data as FlowNodeData;
      return d.outputUrl || d.outputText ? { ...n, data: { ...d, stale: true } } : n;
    });
  }, [markDownstreamStale]);

  nodeCallbacks.onRename=(id,label,context)=>{
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current||context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
    const value=label.trim().slice(0,200);if(!value||!nodesRef.current.some(n=>n.id===id))return;
    const next=nodesRef.current.map(n=>n.id===id?{...n,data:{...n.data,label:value}}:n);
    nodesRef.current=next;pushHistory(next,edgesRef.current);scheduleSave(next,edgesRef.current);setNodes(next);
  };

  nodeCallbacks.onPromptChange = useCallback((id: string, prompt: string) => {
    setNodes((ns) => {
      const next = markSelfAndDownstreamStale(id, ns.map((n) => n.id === id ? { ...n, data: { ...n.data, prompt } } : n));
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  }, [markSelfAndDownstreamStale, pushHistory, scheduleSave]);


  nodeCallbacks.onModelChange = useCallback((id: string, modelId: string, context: string) => {
    const node=nodesRef.current.find(n=>n.id===id);
    const model=catalog?.models.find(m=>m.id===modelId && m.kind===node?.data.kind);
    if(!authReady || publishOpenRef.current || uploadBusyRef.current || !workflow || workflow.id!==workflowId || context!==JSON.stringify([userId,workflowId,inputOperationEpoch.current]) || !node || node.data.modelId===modelId || !model || model.executable===false || model.disabledReason) return;
    setNodes((ns) => {
      const next = markSelfAndDownstreamStale(id, ns.map((n) => n.id === id ? { ...n, data: { ...n.data, modelId, parameters: undefined } } : n));
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  }, [markSelfAndDownstreamStale, pushHistory, scheduleSave, catalog, authReady, workflow, workflowId, userId]);

  nodeCallbacks.onParamChange = useCallback((id: string, key: string, value: unknown, context:string|undefined, modelId:string|undefined) => {
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current||!workflow||workflow.id!==workflowId||context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current])||!nodesRef.current.some(n=>n.id===id&&n.data.modelId===modelId))return;
    setNodes((ns) => {
      const next = markSelfAndDownstreamStale(id, ns.map((n) => {
        if (n.id !== id) return n;
        const params = { ...(n.data as FlowNodeData).parameters };
        if (value === undefined) delete params[key]; else params[key] = value;
        return { ...n, data: { ...n.data, parameters: Object.keys(params).length ? params : undefined } };
      }));
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  }, [markSelfAndDownstreamStale, pushHistory, scheduleSave, workflow, workflowId]);

  // HIS: pin a history run as the node's displayed + dispatch-bound output.
  // run=null clears the pin (latest becomes current again). No stale cascade:
  // produced outputs are never invalidated by switching the pin.
  nodeCallbacks.onSelectRun = (id: string, run: Run | null, context?: string) => {
    if (!authReadyRef.current || publishOpenRef.current || uploadBusyRef.current || !workflow || workflow.id !== workflowId || context !== JSON.stringify([userIdRef.current, workflowId, inputOperationEpoch.current])) return;
    setNodes((ns) => {
      const next = ns.map((n) => {
        if (n.id !== id) return n;
        const source = retainedOutputRun(run ?? (n.data.latestSucceededRun as Run | null), n.data.kind);
        const asset = source?.output?.assets?.[0];
        const data: Record<string, unknown> = {
          ...n.data,
          outputRun: source,
          runReadError: run && !source ? t("選択した履歴の結果は利用できません。履歴から別の結果を選び直してください。") : null,
          outputUrl: asset?.url ?? null,
          outputDownloadUrl: asset?.downloadUrl ?? null,
          outputKind: asset?.kind ?? null,
          outputText: source?.output?.text ?? null,
          stale: source ? (source.stale === true || asset?.stale === true) : false,
        };
        if (run) data.selectedRunId = run.id; else delete (data as { selectedRunId?: string }).selectedRunId;
        return { ...n, data };
      });
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  };

  nodeCallbacks.onDelete = useCallback((id: string) => {
    if (uploadBusyRef.current) { toast(t("アップロードが終わるまでお待ちください。")); return; }
    const target = nodesRef.current.find((n) => n.id === id);
    if (!target) return;
    setDeleteConfirm({ nodes: [target], edges: edgesRef.current.filter((e) => e.source === id || e.target === id) });
  }, []);

  // Single graph/history transaction after the user confirms in the dialog.
  const performDelete = useCallback((removedNodes: Node[], removedEdges: Edge[]) => {
    const ids = new Set(removedNodes.map((n) => n.id)), edgeIds = new Set(removedEdges.map((e) => e.id));
    let ns = nodesRef.current;
    for (const id of ids) ns = markDownstreamStale(id, ns, edgesRef.current);
    for (const e of edgesRef.current.filter((e) => edgeIds.has(e.id))) ns = markSelfAndDownstreamStale(e.target, ns);
    ns = ns.filter((n) => !ids.has(n.id));
    const es = edgesRef.current.filter((e) => !edgeIds.has(e.id) && !ids.has(e.source) && !ids.has(e.target));
    // Panel close/focus can synchronously emit ReactFlow selection changes.
    // Publish the deleted graph to those callbacks before the React render.
    nodesRef.current = ns; edgesRef.current = es;
    commit(ns, es);
  }, [commit, markDownstreamStale, markSelfAndDownstreamStale]);

  // ---- run execution: fresh quotes -> immediate sequential topo runs (no pre-run dialog) ----
  const setNodeRun = useCallback((id: string, patch: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => n.id === id ? { ...n, data: { ...n.data, ...patch } } : n));
  }, []);

  const setBusy = useCallback((id: string, on: boolean) => {
    setBusyNodes((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  }, []);

  const applyTerminal = useCallback((nodeId: string, run: Run): boolean | "historical" => {
    if (run.status === "succeeded") {
      const asset = run.output?.assets?.[0];
      setNodes(ns => ns.map(n => n.id !== nodeId ? n : {
        ...n, data: { ...n.data, run, latestSucceededRun: run, runReadError: null,
          ...(n.data.selectedRunId ? {} : {
            outputRun: run, stale: run.stale === true || !!asset?.stale,
            outputUrl: asset?.url ?? null, outputDownloadUrl: asset?.downloadUrl ?? null,
            outputKind: asset?.kind ?? null, outputText: run.output?.text ?? null,
          }),
        },
      }));
      // FLS: surface the newly stored output asset in an open Files panel
      // without a browser reload - same invalidation the upload path uses.
      if (asset) setFilesVersion((v) => v + 1);
      if (run.storageBlocked) toast(t("保存容量を超過したため、結果を保存できませんでした。課金は実使用量のみです。プランを確認してください。"), true);
      // new upstream output invalidates downstream results (non-destructive: flag only)
      setNodes((ns) => markDownstreamStale(nodeId, ns, edgesRef.current));
      return true;
    }
    setNodeRun(nodeId, { run, runReadError: null });
    // refund is claimed only when the server reports billingStatus=refunded; never assumed
    toast(run.billingStatus === "refunded"
      ? t("生成に失敗しました。クレジットは返却されました。")
      : run.billingStatus === "none"
        ? t("生成に失敗しました。この実行ではクレジットは消費されていません。")
        : t("生成に失敗しました。クレジットの状況は残高・履歴で確認してください。"), true);
    return false;
  }, [setNodeRun, markDownstreamStale]);

  const restoredPolls = useRef(new Map<string, { runId: string; token: symbol; epoch: number; lifetime: number }>());
  const restoredPollLifetime = useRef(0);
  const stoppedRestoredPolls = useRef(new Set<string>());
  useEffect(() => {
    restoredPollLifetime.current += 1;
    restoredPolls.current.clear(); stoppedRestoredPolls.current.clear();
    return () => { restoredPollLifetime.current += 1; restoredPolls.current.clear(); };
  }, [workflowId, userId]);
  // Read-only recovery of a restored attempt. Never quote, authorize or resend.
  useEffect(() => {
    for (const node of nodes) {
      const initial = node.data.run as Run | null | undefined;
      if (!initial || stoppedRestoredPolls.current.has(initial.id) || !["queued", "running"].includes(initial.status) || activeRunLocks.current.has(node.id)) continue;
      const prior = restoredPolls.current.get(node.id);
      if (prior?.runId === initial.id && prior.epoch === epoch.current && prior.lifetime === restoredPollLifetime.current) continue;
      const lifetime = restoredPollLifetime.current, loadEpoch = epoch.current, identity = userIdRef.current;
      const token = Symbol(initial.id);
      const live = () => lifetime === restoredPollLifetime.current && loadEpoch === epoch.current && identity === userIdRef.current && authReadyRef.current &&
        !activeRunLocks.current.has(node.id) && nodesRef.current.some(n => n.id === node.id && n.data.kind === node.data.kind && (n.data.run as Run | undefined)?.id === initial.id);
      restoredPolls.current.set(node.id, { runId: initial.id, token, epoch: loadEpoch, lifetime });
      void (async () => {
        let current = initial, failures = 0, reads = 0;
        const deadline = Date.now() + 15 * 60 * 1000;
        try {
          while (["queued", "running"].includes(current.status)) {
            await new Promise(resolve => setTimeout(resolve, Math.min(2000 * (failures + 1) + Math.floor(reads / 10) * 1000, 10000)));
            if (!live()) return;
            if (Date.now() >= deadline) throw new Error("run read deadline");
            try { current = (await studio.getRun(initial.id)).run; failures = 0; reads += 1; }
            catch { if (++failures < 3) continue; throw new Error("run read failed"); }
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
  }, [nodes, workflowId, userId, applyTerminal, setNodeRun, t]);

  const runAndWait = useCallback(async (nodeId: string, quoteId: string | null): Promise<boolean | "historical" | "mismatch"> => {
    const existing=nodesRef.current.find(n=>n.id===nodeId)?.data.run as Run|undefined;
    if(activeRunLocks.current.has(nodeId)||existing?.status==="queued"||existing?.status==="running"){
      toast(t("このノードは実行中です。完了を待ってください。"), true);return false;
    }
    activeRunLocks.current.add(nodeId);
    setBusy(nodeId, true);
    let unknown = false;
    try {
      const { run } = await studio.runNode(workflowId, nodeId, quoteId, newId());
      // HIS: a fresh run becomes the node's output - clear any history pin so
      // the new result displays and binds once it succeeds.
      setNodeRun(nodeId, { run, runReadError: null, stale: run.stale===true, selectedRunId: undefined });
      let current = run;
      let readErrors = 0;
      while (current.status === "queued" || current.status === "running") {
        await new Promise((r) => setTimeout(r, Math.min(2000 * (readErrors + 1), 8000)));
        try {
          current = (await studio.getRun(run.id)).run;
          readErrors = 0;
          setNodeRun(nodeId, { run: current, runReadError: null, stale: current.stale===true });
        } catch (e: any) {
          // a poll read failure says nothing about the server-side run: never fabricate failure or refund
          readErrors += 1;
          const msg = t("実行状態を確認できません（{{error}}）。", { error: e.message ?? t("通信エラー") });
          if (readErrors < 5) {
            setNodeRun(nodeId, { runReadError: msg + t("再試行します。") });
            continue;
          }
          unknown = true;
          setNodeRun(nodeId, { runReadError: msg + t("サーバーで継続中の可能性があります。残高と履歴で確認するまで再実行しないでください。") });
          toast(t("実行状態を確認できません。完了・失敗のどちらとも判断していません。"), true);
          return false;
        }
      }
      return applyTerminal(nodeId, current);
    } catch (e: any) {
      if (pinComposeNotice(nodeId, e?.code)) return false;
      if (e?.code === "payment_method_required") { setPurchaseOpen(true); return false; }
      if (e?.code === "quote_mismatch") return "mismatch"; // caller re-quotes once against the latest saved graph
      toast(e.message ?? t("実行を開始できませんでした"), true);
      return false;
    } finally {
      // unknown acceptance keeps the node locked: no new paid run until the user reconciles via history/balance
      if (!unknown) {activeRunLocks.current.delete(nodeId);setBusy(nodeId, false);}
    }
  }, [workflowId, setBusy, setNodeRun, applyTerminal]);

  // Executable per server catalog when loaded; kind fallback otherwise. Utility/input kinds are
  // never quoted or run themselves.
  const isRunnable = useCallback((kind: string): boolean => {
    const t = (catalog?.nodeTypes ?? []).find((x) => x.kind === kind) as { executable?: unknown } | undefined;
    if (t && typeof t.executable === "boolean") return t.executable;
    return RUNNABLE(kind);
  }, [catalog]);

  const scopeTargets = useCallback((nodeId: string, scope: "one" | "from" | "till"): string[] => {
    if (scope === "one") return [nodeId];
    const ids = scope === "from"
      ? [nodeId, ...related(nodeId, edgesRef.current, "down")]
      : [...related(nodeId, edgesRef.current, "up"), nodeId];
    const runnable = ids.filter((id) => {
      const n = nodesRef.current.find((x) => x.id === id);
      return n && isRunnable((n.data as FlowNodeData).kind);
    });
    return topoOrder(runnable, edgesRef.current);
  }, [isRunnable]);

  nodeCallbacks.scopeCount = useCallback((nodeId: string, scope: "one" | "from" | "till") => scopeTargets(nodeId, scope).length, [scopeTargets]);

  // title autosize: grow the textarea to fit its content (no field-sizing dependency).
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  useEffect(() => { const el = titleRef.current; if (!el) return; el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }, [name, titleEditing]);

  // API v23: compose_recovering (admission stale-blocked, busy) and compose_unavailable
  // (runtime/gated) can come back from quote OR run. Pin the honest notice on the failing
  // preview node so Run disables and the separate 再確認 path becomes reachable; never
  // present quote/run as available. Returns true when the error was a compose state.
  const pinComposeNotice = useCallback((nodeId: string, code: unknown): boolean => {
    if (code !== "compose_recovering" && code !== "compose_unavailable") return false;
    const n = nodesRef.current.find((x) => x.id === nodeId);
    if (!n || (n.data as FlowNodeData).kind !== "preview") return false;
    const notice = code === "compose_recovering"
      ? t("合成は現在込み合っています。しばらくしてから再度お試しください。")
      : t("合成機能は現在利用できません。");
    setNodes((ns) => ns.map((x) => x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: notice } } : x));
    return true;
  }, []);

  const requestRun = useCallback(async (nodeId: string, scope: "one" | "from" | "till") => {
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    // RUN: immutable identity/cancellation guard only - auth, workflow and the operation
    // epoch abort the scope. Graph fields and node run state are deliberately NOT hashed:
    // a scope node's own progress must not count as a user graph change (previously the
    // hash included run status/output, so completing node 1 silently aborted the rest of
    // the scope). Each node's fresh quote below already binds the latest saved graph
    // version, which is where graph-change safety lives.
    const startIdentity=JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]);
    const stillCurrent=()=>authReadyRef.current&&!publishOpenRef.current&&!uploadBusyRef.current&&startIdentity===JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]);

    const planIds=scopeTargets(nodeId,scope);
    if(planIds.some(id=>{const run=nodesRef.current.find(n=>n.id===id)?.data.run as Run|undefined;return activeRunLocks.current.has(id)||run?.status==="queued"||run?.status==="running";})){
      toast(t("実行中のノードがあります。完了を待ってください。"), true);return;
    }
    if (planIds.some(id => (nodesRef.current.find(n => n.id === id)?.data.run as Run | undefined)?.composePaused)) { toast(t("保存処理を停止しています。再実行せずお待ちください。"), true); return; }
    const repaired=new Set<string>();
    for (const id of planIds) {
      const n=nodesRef.current.find(n=>n.id===id);
      if(!n)continue;
      const planned=scope==="one"?new Set<string>():repaired;
      const checks=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[],planned);
      const errors=nodePortErrors(n,checks,catalog?.models??[],nodesRef.current,planned);
      if(errors.length){toast(errors[0],true);return;}
      repaired.add(id);
    }

    const node = nodesRef.current.find((n) => n.id === nodeId);
    if (!node) return;
    const d = node.data as FlowNodeData;
    // preview nodes are not executable themselves, but "till" runs their upstream (Flows parity)
    if (!isRunnable(d.kind) && !(d.kind === "preview" && scope === "till") && !(["upload","text"].includes(d.kind) && scope === "from")) return;
    if (!d.modelId && d.kind !== "preview" && scope === "one") { toast(t("モデルを選択してください。"), true); return; }

    // 1. flush pending edits so the quote binds the latest saved graph
    const saved = await flushNow();
    if (!saved) { toast(t("保存を完了できないため実行できません。保存状態を確認してください。"), true); return; }

    if(!stillCurrent())return;
    // 2. quote every target fresh, then execute immediately. No pre-run confirmation
    //    dialog (user request); server-side quote and settlement accounting are unchanged.
    const ids = scopeTargets(nodeId, scope);
    if(!ids.length){toast(t("接続先に実行対象がありません。"), true);return;}
    const items: { id: string }[] = []; // quotes are taken per node right before its run: the binding includes the workflow save version
    for (const id of ids) {
      try {
        const ndRaw = nodesRef.current.find((x) => x.id === id)?.data as FlowNodeData | undefined;
        // displayNodes-only field: resolve connected text content here so required
        // prompt/text params are satisfied only by usable upstream text (mirrors
        // server effectiveNodePrompt: static text nodes, or current succeeded LLM output)
        const nd = ndRaw ? { ...ndRaw, connectedText: edgesRef.current.filter((e) => e.target === id && e.targetHandle === "prompt_context").map((e) => {
          const source = nodesRef.current.find((x) => x.id === e.source);
          const plain = source?.data.kind === "text";
          const text = plain ? String(source?.data.prompt ?? (source?.data.parameters as Record<string, unknown> | undefined)?.text ?? "") : String(source?.data.outputText ?? "");
          const available = plain ? !!text.trim() : (source?.data.kind === "llm" && (source.data.run as Run | undefined)?.status === "succeeded" && !source.data.runReadError && !!text.trim());
          return { edgeId: e.id, sourceId: e.source, label: "", text: text.trim(), available };
        }) } : ndRaw;
        const mdl = (catalog?.models ?? []).find((m) => m.id === nd?.modelId);
        const missing = Object.entries((mdl?.parameters ?? {}) as Record<string, any>)
          .filter(([k, spec]) => requiredParamMissing(k, spec, nd ?? {})) // required enum/numeric with no explicit choice: block instead of silently picking
          .map(([k]) => k);
        if (missing.length) { toast(t("{{label}}: 必須パラメータ（{{missing}}）を入力してください。", { label: nd?.label ?? id, missing: missing.map((m: string) => t(m)).join(", ") }), true); return; }
        items.push({ id });
      } catch (e: any) {
        toast(e.message ?? t("実行を開始できませんでした"), true);
        return;
      }
    }
    if(!stillCurrent())return;
    // Planning may defer a readiness deficit to an earlier node, but actual
    // execution must see that node's fresh successful output before running.
    for (const [index, item] of items.entries()) {
      const current=nodesRef.current.find(n=>n.id===item.id);
      const checks=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]);
      const errors=current ? nodePortErrors(current,checks,catalog?.models??[],nodesRef.current) : [t("ノードがありません")];
      if(errors.length){toast(errors[0],true);break;}
      // the quote binding includes the workflow save version, so quote each node
      // immediately before its own run: edits made while an earlier node generates
      // must not strand the rest of the scope with quote_mismatch. One re-quote
      // retry covers a save racing between quote and run; the guard is never bypassed.
      if(dirtySnap.current||pendingSnap.current){const savedNow=await flushNow();if(!savedNow){toast(t("保存を完了できないため実行できません。保存状態を確認してください。"),true);break;}}
      if(!stillCurrent())return;
      let okRun: boolean | "historical" | "mismatch" = "mismatch";
      for (let attempt = 0; attempt < 2 && okRun === "mismatch"; attempt++) {
        let quoteId: string | null = null;
        try {
          const { quote } = await studio.quoteNode(workflowId, item.id);
          if(!stillCurrent())return;
          // local-compose: quote is null (ticketless free run), so quoteId stays null
          quoteId = quote ? quote.id : null;
        } catch (e: any) {
          if (pinComposeNotice(item.id, e?.code)) return;
          if (e?.code === "payment_method_required") { setPurchaseOpen(true); return; }
          toast(e.message ?? t("クレジット見積もりを取得できませんでした"), true);
          return;
        }
        okRun = await runAndWait(item.id, quoteId);
        if (okRun === "mismatch" && attempt === 0 && (dirtySnap.current || pendingSnap.current)) await flushNow();
      }
      if (okRun !== true) {
        if(index<items.length-1)toast(okRun==="historical" ? t("更新が必要な結果のため、後続の実行を停止しました。") : t("実行を完了できなかったため、後続の実行を停止しました。"), true);
        break;
      }
    }
  }, [workflowId, flushNow, scopeTargets, catalog, pinComposeNotice, runAndWait]);

  nodeCallbacks.onRun = requestRun;
  nodeCallbacks.onRunAssetFrom=(id,context)=>{
    if(context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current])||!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    const source=nodesRef.current.find(n=>n.id===id);
    if(!source||source.data.kind!=="upload"||!usableMedia(source))return;
    void requestRun(id,"from");
  };
  nodeCallbacks.isExecutable = isRunnable;

  // quotes for hover/menu display (cached; execution always re-quotes fresh above)
  const quoteCache = useRef<Map<string, { credits: number; until: number; usageBased?: boolean }>>(new Map());
  const quotePending=useRef(new Map<string,Promise<DisplayQuote|null>>());
  const quoteRequests=useRef(new Map<string,number>());
  const quoteContextRef=useRef("");
  const quoteDisplayRevision=useRef(0);
  const renderedQuoteContext=quoteGraphContext(userId,workflowId,inputOperationEpoch.current,authReady,nodes,edges,catalog);
  if(quoteContextRef.current!==renderedQuoteContext)quoteDisplayRevision.current++;
  quoteContextRef.current=renderedQuoteContext;
  const quoteMounted=useRef(true);
  useEffect(()=>{quoteMounted.current=true;return()=>{quoteMounted.current=false;};},[]);
  const bgmQuoteNotices = useRef<Map<string, string>>(new Map());
  const fetchQuote = useCallback(async (nodeId: string, opts?: { fresh?: boolean }): Promise<DisplayQuote | null> => {
    const node = nodesRef.current.find((n) => n.id === nodeId);
    if (!node||!authReadyRef.current) return null;
    const d = node.data as FlowNodeData;
    if (!isRunnable(d.kind)) return null;
    if(activeRunLocks.current.has(nodeId)||d.run?.status==="queued"||d.run?.status==="running")return null;
    const startSeq=editSeq.current,myEpoch=epoch.current;
    const before=quoteContextRef.current;
    if(dirtySnap.current||pendingSnap.current){if(!await flushNow())return null;}else await saveChain.current;
    if(dirtySnap.current||editSeq.current!==startSeq||epoch.current!==myEpoch||quoteContextRef.current!==before)return null;
    const savedVersion=versionRef.current;
    const key = `${nodeId}:${d.modelId ?? ""}:${d.prompt ?? ""}:${JSON.stringify(d.parameters ?? {})}`;
    const upstreamIds = new Set<string>([nodeId]);
    if (d.kind === "bgm") {
      let changed = true;
      while (changed) {
        changed = false;
        for (const e of edgesRef.current) if (upstreamIds.has(e.target) && !upstreamIds.has(e.source)) {
          upstreamIds.add(e.source); changed = true;
        }
      }
    }
    const bgmNoticeKey = d.kind === "bgm" ? `${key}:${JSON.stringify(nodesRef.current.filter(n => upstreamIds.has(n.id)).map(n => [n.id, n.data.prompt, n.data.outputText, n.data.stale]))}:${JSON.stringify(edgesRef.current.filter(e => upstreamIds.has(e.target)))}` : "";
    const graphKey=quoteGraphContext(userId,workflowId,inputOperationEpoch.current,authReadyRef.current,nodesRef.current,edgesRef.current,catalog);
    const contextCurrent=()=>quoteMounted.current&&authReadyRef.current&&userIdRef.current===userId&&quoteContextRef.current===graphKey&&versionRef.current===savedVersion&&editSeq.current===startSeq&&!dirtySnap.current;
    const cacheKey = `${d.kind === "bgm" ? bgmNoticeKey : key}:${graphKey}:saved:${savedVersion}`;
    const hit = quoteCache.current.get(cacheKey);
    // The 30s entry is a hover-display cache only. A recovery recheck must reach the
    // network: a cached hit could otherwise suppress the fresh quote that clears the
    // pinned recovering state.
    if (!opts?.fresh && hit && Date.now() < hit.until) {
      if (d.kind === "bgm") bgmQuoteNotices.current.delete(nodeId);
      return hit;
    }
    const pending=quotePending.current.get(cacheKey);
    if(!opts?.fresh&&pending){const result=await pending;return contextCurrent()?result:null;}
    const requestVersion=(quoteRequests.current.get(cacheKey)??0)+1;
    quoteRequests.current.set(cacheKey,requestVersion);
    const current=()=>contextCurrent()&&quoteRequests.current.get(cacheKey)===requestVersion;
    const task=(async()=>{try {
      const { quote,estimate } = await studio.quoteNode(workflowId, nodeId);
      if(!quote&&!(d.kind==="preview"&&d.modelId==="local/ffmpeg-compose"&&estimate?.providerCredits===0&&estimate.exact===true))return null;
      if(quote&&(!Number.isFinite(quote.credits)||quote.credits<0))return null;
      if(!current())return null;
      if (d.kind === "preview" && (node.data as any).composeNotice) {
        setNodes((ns) => ns.map((x) => x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: undefined } } : x));
      }
      const credits = quote ? quote.credits : 0;
      const usageBased = estimate ? estimate.exact === false : false; // unknown cost (any basis) renders as usage-based actuals, never a number
      const until=Math.min(Date.now()+30_000,quote?Date.parse(quote.expiresAt):Date.now()+30_000);
      if(!Number.isFinite(until)||until<=Date.now())return null;
      quoteCache.current.set(cacheKey, { credits, until, usageBased });
      if (d.kind === "bgm") bgmQuoteNotices.current.delete(nodeId);
      return {credits,until,usageBased};
    } catch (e: any) {
      if(!current())return null;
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
        const notice = e.code === "compose_recovering"
          ? t("合成は現在込み合っています。しばらくしてから再度お試しください。")
          : t("合成機能は現在利用できません。");
        setNodes((ns) => ns.map((x) => x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: notice } } : x));
      }
      return null;
    }})();
    quotePending.current.set(cacheKey,task);
    try{return await task;}finally{if(quotePending.current.get(cacheKey)===task)quotePending.current.delete(cacheKey);}
  }, [workflowId, userId, catalog, isRunnable,flushNow]);

  nodeCallbacks.quoteNode = fetchQuote;
  nodeCallbacks.quoteScope = useCallback(async (nodeId: string, scope: "from" | "till") => {
    const context=quoteContextRef.current;
    const ids = scopeTargets(nodeId, scope);
    let total = 0,until=Infinity,anyUsageBased=false;
    for (const id of ids) {
      const c = await fetchQuote(id);
      if (context!==quoteContextRef.current || c === null) return null;
      total += c.credits;until=Math.min(until,c.until);if(c.usageBased)anyUsageBased=true;
    }
    return { credits: total, count: ids.length,until:Number.isFinite(until)?until:Date.now()+30_000,usageBased:anyUsageBased };
  }, [scopeTargets, fetchQuote]);

  // ---- canvas interactions ----
  const onNodesChange = useCallback((changes: any[]) => {
    if (uploadBusyRef.current && changes.some(c => c.type === "remove")) return;
    if (!authReadyRef.current) changes = changes.filter((c) => c.type === "select"); // selection only before auth settles
    if (publishOpenRef.current && changes.some((c) => c.type === "remove")) return; // Delete/Backspace during publish
    let next=applyNodeChanges(changes,nodesRef.current);
    if(changes.some(c=>c.type==="remove")){
      for(const c of changes.filter(c=>c.type==="remove"))next=markDownstreamStale(c.id,next,edgesRef.current);
      const es=edgesRef.current.filter(e=>next.some(n=>n.id===e.source)&&next.some(n=>n.id===e.target));
      nodesRef.current=next;edgesRef.current=es;commit(next,es);
    }else{
      nodesRef.current=next;setNodes(next);
      if(changes.some(c=>c.type==="position"&&c.dragging===false)){pushHistory(next,edgesRef.current);scheduleSave(next,edgesRef.current);}
    }
  }, [commit,pushHistory,scheduleSave,markDownstreamStale]);

  const onEdgesChange = useCallback((changes: any[]) => {
    if (!authReadyRef.current) changes = changes.filter((c) => c.type === "select");
    if (publishOpenRef.current && changes.some((c) => c.type === "remove")) return;
    const es=edgesRef.current;
    let next=es;
    for(const c of changes){if(c.type==="select")next=next.map(e=>e.id===c.id?{...e,selected:c.selected}:e);if(c.type==="remove")next=next.filter(e=>e.id!==c.id);}
    if(changes.some(c=>c.type==="remove")){
      let ns=nodesRef.current;for(const e of es.filter(e=>changes.some(c=>c.type==="remove"&&c.id===e.id)))ns=markSelfAndDownstreamStale(e.target,ns);
      nodesRef.current=ns;edgesRef.current=next;commit(ns,next);
    }else{edgesRef.current=next;setEdges(next);}

  }, [commit,markSelfAndDownstreamStale]);

  // All entry paths use the same model-role validator. Invalid existing edges
  // remain in the graph and are shown explicitly, never silently dropped.
  const onConnect = useCallback((conn: Connection) => {
    if (!authReadyRef.current || publishOpenRef.current || !conn.source || !conn.target) return;
    // A node's own output can never feed its own input (user CON follow-up).
    if (conn.source === conn.target) { toast(t("同じノード同士は接続できません。"), true); return; }
    const target=nodesRef.current.find(n=>n.id===conn.target);
    if(!target)return;
    const intent=conn.targetHandle?inputIntent(target,conn.targetHandle,catalog?.models??[]):null;
    const normalized=intent?{...conn,targetHandle:intent.role}:conn;
    const test = { ...normalized, id: `e-${newId()}` } as Edge;
    const check = checkEdges(nodesRef.current, [...edgesRef.current, test], catalog?.models ?? []);
    const result = check.find(c=>c.edge.id===test.id)!;
    if (!result.valid || check.some(c=>!c.valid && edgesRef.current.some(e=>e.id===c.edge.id) && checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]).find(x=>x.edge.id===c.edge.id)?.valid)) {
      toast(result.reason ?? t("入力モードまたは接続数が合いません。"), true); return;
    }
    const es = [...edgesRef.current, result.edge];
    const ns = markDownstreamStale(conn.target, nodesRef.current.map(n=>n.id===conn.target?{...n,data:{...n.data,stale:((n.data as any).outputUrl||(n.data as any).outputText)?true:(n.data as any).stale}}:n),es);
    commit(ns,es);
  }, [catalog,commit,markDownstreamStale]);

  nodeCallbacks.onDeleteConnection = (edgeId,context,expected) => {
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    if(context!==undefined&&context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
    const edge=edgesRef.current.find(e=>e.id===edgeId);
    if(!edge || (expected&&(edge.source!==expected.source||edge.target!==expected.target||(edge.targetHandle??"")!==expected.role)))return;
    const es=edgesRef.current.filter(e=>e.id!==edgeId);
    const ns=markSelfAndDownstreamStale(edge.target,nodesRef.current);
    nodesRef.current=ns;edgesRef.current=es;
    commit(ns,es);
  };

  const onConnectStart: OnConnectStart = useCallback((_e, params) => {
    pendingFrom.current=null;closeConnectionMenu();
    if (!authReadyRef.current||publishOpenRef.current)return;
    if (params?.nodeId && params.handleType === "source") {
      const n=nodesRef.current.find(x=>x.id===params.nodeId),media=n?outputType(n,catalog?.models??[]):null;
      if(media)pendingFrom.current={nodeId:params.nodeId,media,workflow:workflowId,userId:userIdRef.current,operationEpoch:inputOperationEpoch.current,sourceModel:String(n?.data.modelId??"")};
    }else if(params?.nodeId&&params.handleType==="target"&&params.handleId){
      const n=nodesRef.current.find(x=>x.id===params.nodeId),role=n?inputIntent(n,params.handleId,catalog?.models??[]):null;
      if(role&&role.accepts.length===1)pendingFrom.current={nodeId:params.nodeId,media:role.accepts[0],targetRole:params.handleId,workflow:workflowId,userId:userIdRef.current,operationEpoch:inputOperationEpoch.current,sourceModel:String(n?.data.modelId??"")};
    }
  },[catalog,workflowId]);
  const onConnectEnd: OnConnectEnd = useCallback((event, connectionState)=>{
    const from=pendingFrom.current;pendingFrom.current=null;
    // User report 2026-11-08: dropping near a socket still connected via the
    // snap radius while the pointer-up landed on the pane, wrongly opening the
    // add-node menu after a successful (or attempted socket) connection.
    if (connectionState && "toNode" in connectionState && connectionState.toNode) return;
    if(!from||!authReadyRef.current||publishOpenRef.current||from.workflow!==workflowId||from.userId!==userIdRef.current||from.operationEpoch!==inputOperationEpoch.current)return;
    const point=connectionEndPoint(event);if(!point)return;
    for(const control of document.querySelectorAll(".editor-topbar,.actb-bar,.react-flow__controls,[role=dialog],[role=menu]")){
      const r=control.getBoundingClientRect();if(point.x>=r.left&&point.x<=r.right&&point.y>=r.top&&point.y<=r.bottom)return;
    }
    const hit=document.elementFromPoint(point.x,point.y);
    if(!hit?.classList?.contains("react-flow__pane"))return;
    const source=nodesRef.current.find(n=>n.id===from.nodeId);
    if(!source||String(source.data.modelId??"")!==from.sourceModel)return;
    if(from.targetRole){const role=inputIntent(source,from.targetRole,catalog?.models??[]);if(!role||role.accepts.length!==1||role.accepts[0]!==from.media)return;}
    else if(outputType(source,catalog?.models??[])!==from.media)return;
    const flow=rf.screenToFlowPosition(point);
    const session=newId();activeConnectionMenu.current=session;
    setCtx({session,x:point.x,y:point.y,flowX:flow.x,flowY:flow.y,fromNodeId:from.targetRole?undefined:from.nodeId,toNodeId:from.targetRole?from.nodeId:undefined,toRole:from.targetRole,targetModel:from.targetRole?from.sourceModel:undefined,suggestMedia:from.media as WireType,sourceModel:String(source.data.modelId??""),operationEpoch:inputOperationEpoch.current,workflow:workflowId,userId:userIdRef.current});
  },[catalog,rf,workflowId]);

  const addNode = useCallback((kind: string, at?: { x: number; y: number }, choice?:ConnectionChoice, opts?: { autoPick?: boolean }): string | undefined => {
    if(!authReadyRef.current||publishOpenRef.current)return;
    if (kind === "upload" && uploadBusyRef.current) { toast(t("アップロードが終わるまでお待ちください。")); return; }
    // The first node has no spatial relationship to preserve. Give it a stable
    // graph origin, not the screen-space palette button's right-edge anchor.
    // Initial framing centers the measured node and repeats on hard reload.
    const prefer = nodesRef.current.length === 0 ? { x: 0, y: 0 } : at ?? rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const reverseTarget=ctx?.toNodeId?nodesRef.current.find(n=>n.id===ctx.toNodeId):null;
    const placement=reverseTarget?{x:Math.min(prefer.x-NODE_W,reverseTarget.position.x-NODE_W-GAP),y:prefer.y}:prefer;
    const defaults = catalog?.models.filter((m) => m.kind === kind);
    const node: Node = {
      id: `n-${newId()}`,
      type: "studio",
      position: freeSpot(placement, kind, nodesRef.current,reverseTarget?reverseTarget.position.x-NODE_W-GAP:Infinity),
      data: { label: kindLabel(kind), kind, modelId: choice?.modelId??defaults?.[0]?.id, prompt: "" },
    };
    let es = edgesRef.current;
    let ns = [...nodesRef.current, node];
    if(ctx?.toNodeId&&ctx.toRole&&ctx.suggestMedia){
      if(!ctx.session||usedConnectionMenu.current===ctx.session||activeConnectionMenu.current!==ctx.session)return;
      const target=nodesRef.current.find(n=>n.id===ctx.toNodeId),role=target?inputIntent(target,ctx.toRole,catalog?.models??[]):null;
      const valid=choice&&inputConnectionChoices(ctx.suggestMedia,catalog?.models??[]).find(c=>c.key===choice.key);
      if(!choice||!valid||ctx.workflow!==workflowId||ctx.userId!==userIdRef.current||ctx.operationEpoch!==inputOperationEpoch.current||!target||String(target.data.modelId??"")!==ctx.targetModel||!role||role.accepts.length!==1||role.accepts[0]!==choice.wire){toast(t("入力の条件が変わりました。もう一度ドラッグしてください。"), true);return;}
      const edge:Edge={id:`e-${newId()}`,source:node.id,target:target.id,sourceHandle:choice.wire,targetHandle:role.role};
      const old=checkEdges(nodesRef.current,es,catalog?.models??[]),checks=checkEdges(ns,[...es,edge],catalog?.models??[]),result=checks.find(c=>c.edge.id===edge.id);
      if(!result?.valid||checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid))){toast(result?.reason ?? t("入力の条件を確認してください。"), true);return;}
      es=[...es,result.edge];
      ns=markSelfAndDownstreamStale(target.id,ns);
      usedConnectionMenu.current=ctx.session;
    }
    if (ctx?.fromNodeId && ctx.suggestMedia) {
      const fail=(reason:string)=>{toast(reason,true);};
      if(!ctx.session||usedConnectionMenu.current===ctx.session||activeConnectionMenu.current!==ctx.session)return;
      if(!choice||ctx.workflow!==workflowId||ctx.userId!==userIdRef.current||ctx.operationEpoch!==inputOperationEpoch.current){fail(t("接続先が変わりました。もう一度ドラッグしてください。"));return;}
      const source=nodesRef.current.find(n=>n.id===ctx.fromNodeId);
      const validChoice=connectionChoices(ctx.suggestMedia,catalog?.models??[]).find(c=>c.key===choice.key);
      if(!source||String(source.data.modelId??"")!==ctx.sourceModel||outputType(source,catalog?.models??[])!==ctx.suggestMedia||!validChoice||validChoice.modelId!==choice.modelId||validChoice.role!==choice.role){fail(t("接続の条件が変わりました。もう一度選んでください。"));return;}
      const edge:Edge={id:`e-${newId()}`,source:source.id,target:node.id,sourceHandle:choice.wire,targetHandle:choice.role};
      const old=checkEdges(nodesRef.current,es,catalog?.models??[]),checks=checkEdges(ns,[...es,edge],catalog?.models??[]),result=checks.find(c=>c.edge.id===edge.id);
      if(!result?.valid||checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid))){fail(result?.reason ?? t("接続の条件を確認してください。"));return;}
      es=[...es,result.edge];
      usedConnectionMenu.current=ctx.session; // Consume synchronously, before React can render away a double selection.
    }
    closeConnectionMenu();
    commit(ns, es);
    // Reveal only this new card after measurement. Keep zoom and do not override a
    // viewport gesture made while React is mounting/measuring the node.
    const createdViewport = rf.getViewport();
    let attempts = 0;
    const reveal = () => {
      const vp = rf.getViewport();
      if (Math.abs(vp.x - createdViewport.x) > 1 || Math.abs(vp.y - createdViewport.y) > 1 || Math.abs(vp.zoom - createdViewport.zoom) > .001) return;
      const el = document.querySelector<HTMLElement>(`[data-id="${node.id}"]`);
      const flow = el?.closest(".react-flow");
      const r = el?.getBoundingClientRect();
      if (!r || !flow || r.width < 1 || r.height < 1) {
        if (++attempts < 12) requestAnimationFrame(reveal);
        return;
      }
      const f = flow.getBoundingClientRect();
      const left = f.left + 24, right = f.right - 24;
      const top = f.top + 76, bottom = f.bottom - 128;
      // Minimal screen-pixel pan. Oversized cards align their start rather than
      // zooming out or fitting the entire graph (which destroys manual context).
      const dx = r.width > right - left ? left - r.left : r.left < left ? left - r.left : r.right > right ? right - r.right : 0;
      const dy = r.height > bottom - top ? top - r.top : r.top < top ? top - r.top : r.bottom > bottom ? bottom - r.bottom : 0;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) void rf.setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy });
    };
    requestAnimationFrame(() => requestAnimationFrame(reveal));
    if (kind === "upload") {
      if (opts?.autoPick !== false) toast(STUDIO_UPLOAD_LIMIT_LABEL);
      pendingUploadNode.current = node.id;
      if (opts?.autoPick !== false) setTimeout(() => fileInput.current?.click(), 50);
    }
    return node.id;
  }, [catalog, rf, ctx, commit, workflowId]);

  const reuseFile=async(asset:FileLibraryAsset,context:string,point?:{x:number;y:number})=>{
    const current=()=>authReadyRef.current&&!publishOpenRef.current&&!uploadBusyRef.current&&catalog?.files?.reuseEnabled===true&&workflow?.id===workflowId&&context===JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]);
    if(!current())return;
    const token=++reuseSequence.current;
    const owner=userIdRef.current;
    try{
      const result=await api<{asset:{id:string;kind:WireType;name:string;url:string;expiresAt:string|null;previewExpiresAt:string}}>(`/api/studio/assets/${encodeURIComponent(asset.id)}/reuse`,{method:"POST",body:JSON.stringify({workflowId})});
      if(token!==reuseSequence.current||owner!==userIdRef.current||!current())return;
      const fresh=result.asset;
      if(fresh.id!==asset.id||fresh.kind!==asset.kind||!["image","video","audio"].includes(fresh.kind)||!fresh.url||!Number.isFinite(Date.parse(fresh.previewExpiresAt))||Date.parse(fresh.previewExpiresAt)<=Date.now()||(fresh.expiresAt!==null&&(!Number.isFinite(Date.parse(fresh.expiresAt))||Date.parse(fresh.expiresAt)<=Date.now())))throw new Error(t("ファイルが更新されました。一覧を再読み込みしてください。"));
      const at=point?rf.screenToFlowPosition(point):rf.screenToFlowPosition({x:window.innerWidth/2,y:window.innerHeight/2});
      const node:Node={id:`n-${newId()}`,type:"studio",position:freeSpot(at,"upload",nodesRef.current),data:{label:(fresh.name.replace(/\.[^.]+$/,"")||fresh.name||kindLabel("upload")),kind:"upload",prompt:fresh.name,assetId:fresh.id,outputKind:fresh.kind,outputUrl:fresh.url,uploadResolved:true}};
      nodesRef.current=[...nodesRef.current,node];commit(nodesRef.current,edgesRef.current);
      if(window.matchMedia("(max-width:600px)").matches)setFilesOpen(false);
    }catch(error:any){if(token===reuseSequence.current&&current())toast(error.message ?? t("ファイルを追加できません。"), true);}
  };
  const dropLibraryFile=(event:React.DragEvent<HTMLDivElement>)=>{
    const drag=draggedFile.current;draggedFile.current=null;
    if(!event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE))return;
    event.preventDefault();event.stopPropagation();
    if(!drag)return;
    const raw=event.dataTransfer.getData(FILE_LIBRARY_DRAG_TYPE);if(raw.length>1024)return;
    let payload:any;try{payload=JSON.parse(raw);}catch{return;}
    if(!payload||Object.keys(payload).length!==3||payload.version!==1||payload.assetId!==drag.asset.id||payload.contextKey!==drag.context)return;
    void reuseFile(drag.asset,drag.context,{x:event.clientX,y:event.clientY});
  };

  // OS file drop on the canvas: each media file becomes an upload node at the
  // drop point and goes through the same validation/probe path as the picker.
  const dropOsFiles=async(event:React.DragEvent<HTMLDivElement>)=>{
    if(!event.dataTransfer.types.includes("Files"))return;
    event.preventDefault();event.stopPropagation();
    if(!authReadyRef.current||publishOpenRef.current)return;
    const files=[...event.dataTransfer.files].filter(f=>/^(image|video|audio)\//.test(f.type));
    if(!files.length){toast(t("画像・動画・音声ファイルをドロップしてください。"),true);return;}
    const at=rf.screenToFlowPosition({x:event.clientX,y:event.clientY});
    for(const file of files){
      if(uploadBusyRef.current)break;
      const id=addNode("upload",at,undefined,{autoPick:false});
      if(!id)break;
      await onUploadFile(file);
    }
  };

  // OS file drop on the files sidebar: upload straight into the library.
  const uploadToLibrary=async(files:File[])=>{
    if(!authReadyRef.current||publishOpenRef.current)return;
    const valid=files.filter(f=>/^(image|video|audio)\//.test(f.type));
    if(!valid.length){toast(t("画像・動画・音声ファイルをドロップしてください。"),true);return;}
    for(const f of valid){
      const cap1=STUDIO_UPLOAD_KIND_MAX_BYTES[f.type.split("/")[0]]??15_000_000;
      if(f.size>cap1){toast(t("ファイルが大きすぎます（画像30MB・音声15MB・動画200MBまで）。"),true);return;}
      try{await studio.upload(f,workflowId);}catch(e:any){toast(e.message ?? t("アップロードに失敗しました"),true);return;}
    }
    toast(t("アップロードしました。"));
    setFilesVersion(v=>v+1);
  };

  const onPaneContextMenu = useCallback((e: MouseEvent | React.MouseEvent) => {
    e.preventDefault();
    const { x, y } = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    activeConnectionMenu.current=null;
    setCtx({ x: e.clientX, y: e.clientY, flowX: x, flowY: y });
  }, [rf]);

  // CPY: node copy/paste (user request 2026-11-08) - right-click menu plus
  // Cmd/Ctrl+C/V. Only persistable data crosses the clipboard (kind/label/
  // prompt/modelId/parameters/assetId); run state, history pins and
  // display-derived fields never do. Edges between copied nodes are kept.
  const clipReady = !!(nodeClipboardStore.current && nodeClipboardStore.current.userId === userId && nodeClipboardStore.current.nodes.length);
  const [nodeCtx, setNodeCtx] = useState<{ x: number; y: number } | null>(null);

  const copySelectedNodes = useCallback(() => {
    const sel = nodesRef.current.filter((n) => n.selected);
    if (!sel.length) return false;
    const minX = Math.min(...sel.map((n) => n.position.x)), minY = Math.min(...sel.map((n) => n.position.y));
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
        .map((e) => ({ source: sel.findIndex((n) => n.id === e.source), target: sel.findIndex((n) => n.id === e.target), sourceHandle: e.sourceHandle, targetHandle: e.targetHandle })),
      // User decision 2026-11-08 (iMessage): pasted nodes keep INCOMING connections only,
      // so a copy gets the same inputs without changing what downstream nodes receive.
      external: edgesRef.current
        .filter((e) => ids.has(e.target) && !ids.has(e.source))
        .map((e) => ({ dir: "in" as const, selIdx: sel.findIndex((n) => n.id === e.target), otherId: e.source, sourceHandle: e.sourceHandle, targetHandle: e.targetHandle })),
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
    if (clip && clip.userId !== userId) { nodeClipboardStore.current = null; clip = null; }
    if (!clip || !clip.nodes.length) return;
    clip.generation += 1;
    const off = 40 * clip.generation;
    const newIds = clip.nodes.map(() => `n-${newId()}`);
    const pasted: Node[] = clip.nodes.map((c, i) => ({
      id: newIds[i],
      type: "studio",
      position: { x: clip.anchorX + c.dx + off, y: clip.anchorY + c.dy + off },
      selected: true,
      data: { kind: c.kind, label: c.label, prompt: c.prompt, modelId: c.modelId, parameters: c.parameters ? JSON.parse(JSON.stringify(c.parameters)) : undefined, assetId: c.assetId },
    }));
    let ns = [...nodesRef.current.map((n) => ({ ...n, selected: false })), ...pasted];
    let es = edgesRef.current;
    const pastedEdges: Edge[] = clip.edges.map((e) => ({ id: `e-${newId()}`, source: newIds[e.source], target: newIds[e.target], sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined }));
    // Pasted internal edges mirror a structure that was valid at copy time, so paste them
    // as-is; the editor's continuous validation surfaces real problems. Gating on a fresh
    // checkEdges here would drop edges whose pasted source asset has not re-resolved yet.
    es = [...es, ...pastedEdges];
    // External edges: re-connect pasted nodes to the same other-end nodes when those
    // still exist here (same workflow), gated by the normal connection rules. The
    // unresolved-asset reason is transient for pasted sources, so it does not block.
    const unresolvedReason = t("入出力の仕様またはファイル種類が未確認です");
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
      const extChecks = checkEdges(ns, [...es, ...extCand], catalog?.models ?? []);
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
  const onNodeClick = useCallback((e: React.MouseEvent, node: Node) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const ns = nodesRef.current.map((n) => ({ ...n, selected: n.id === node.id }));
    const es = edgesRef.current.map((e2) => (e2.selected ? { ...e2, selected: false } : e2));
    nodesRef.current = ns; edgesRef.current = es; setNodes(ns); setEdges(es);
  }, []);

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
      if (k === "c") { if (copySelectedNodes()) e.preventDefault(); }
      else { e.preventDefault(); pasteNodes(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [copySelectedNodes, pasteNodes]);

  const onUploadFile = async (file: File | undefined) => {
    const targetId = pendingUploadNode.current;
    pendingUploadNode.current = null;
    if (!file || !targetId || uploadBusyRef.current) return;
    const fileCap = STUDIO_UPLOAD_KIND_MAX_BYTES[file.type.split("/")[0]] ?? 15_000_000;
    if (file.size > fileCap) {
      const error = t("ファイルが大きすぎます（画像30MB・音声15MB・動画200MBまで）。");
      setUploadStatus(s => ({...s,[targetId]:{busy:false,error}})); toast(error,true); return;
    }
    const uploadStart={workflow:workflowId,userId:userIdRef.current,epoch:epoch.current,operationEpoch:inputOperationEpoch.current,assetId:nodesRef.current.find(n=>n.id===targetId)?.data.assetId};
    uploadBusyRef.current = true;
    setUploadStatus(s => ({...s,[targetId]:{busy:true}}));
    try {
      const { asset } = await studio.upload(file, workflowId);
      if(!authReadyRef.current||publishOpenRef.current||uploadStart.workflow!==workflowId||uploadStart.userId!==userIdRef.current||uploadStart.epoch!==epoch.current||uploadStart.operationEpoch!==inputOperationEpoch.current)throw new Error(t("アップロード中に編集先が変わりました。保存済みファイルは未接続です。"));
      const currentUpload=nodesRef.current.find(n=>n.id===targetId);
      if(currentUpload?.data.assetId!==uploadStart.assetId||!asset.id||!asset.url||!["image","video","audio"].includes(asset.mimeType.split("/")[0]))throw new Error(t("ファイルまたは入力が変わりました。保存済みファイルは未接続です。"));
      if (!nodesRef.current.some(n => n.id === targetId && n.data.kind === "upload")) {
        const error = t("アップロード先が変更されたため、ファイルを接続できませんでした。保存済みファイルの確認が必要です。");
        setUploadStatus(s => ({...s,[targetId]:{busy:false,error}}));
        toast(error,true); return;
      }
      const next=nodesRef.current.map(n=>n.id===targetId?{...n,data:{...n.data,label:(asset.name.replace(/\.[^.]+$/,"")||asset.name||kindLabel("upload")),assetId:asset.id,outputUrl:asset.url,outputKind:asset.mimeType.split("/")[0],uploadResolved:true,prompt:asset.name}}:n);
      const marked=markDownstreamStale(targetId,next,edgesRef.current);
      nodesRef.current=marked;commit(marked,edgesRef.current);
      setUploadStatus(s => ({...s,[targetId]:{busy:false}}));
      toast(t("アップロードしました。"));
    } catch (e: any) {
      const error = e.message ?? t("アップロードに失敗しました");
      setUploadStatus(s => ({...s,[targetId]:{busy:false,error}}));
      toast(error, true);
    } finally { uploadBusyRef.current = false; }
  };

  // Pending-edge cancel: Escape dismisses the compatible-node chooser (and the
  // right-click Add menu) without creating anything.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { pendingFrom.current=null;closeConnectionMenu(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveName = (v: string) => { setName(v); scheduleSave(undefined, undefined, v); };

  if (!workflow) return <div className="auth-wrap"><span className="muted">{t("読み込み中…")}</span></div>;

  const palette = PALETTE_ORDER.filter((k) => !catalog || catalog.nodeTypes.length === 0 || catalog.nodeTypes.some((t) => t.kind === k));
  const typedChoices=ctx?.suggestMedia?(ctx.toNodeId?inputConnectionChoices(ctx.suggestMedia,catalog?.models??[]):connectionChoices(ctx.suggestMedia,catalog?.models??[])):[];
  // Human labels are matched on cards and choices; stable id sort is only an internal tie-breaker.
  const labels=new Map<string,string>();
  const groups=new Map<string,Node[]>();
  for(const n of nodes){const label=(n.data as FlowNodeData).label||kindLabel((n.data as FlowNodeData).kind);groups.set(label,[...(groups.get(label)??[]),n]);}
  const usedNames=new Set(groups.keys());
  for(const[label,group]of groups)group.sort((a,b)=>a.id.localeCompare(b.id)).forEach((n,i)=>{let name=label;if(group.length>1){let suffix=i+1;do{name=`${label} · ${suffix++}`;}while(usedNames.has(name));usedNames.add(name);}labels.set(n.id,name);});
  const edgeChecks = checkEdges(nodes,edges,catalog?.models??[]);
  const quoteDisplayContext=String(quoteDisplayRevision.current);
  const displayNodes = nodes.map(n=>{
    const caps=capabilities(n,catalog?.models??[]);
    const incoming=edgeChecks.filter(c=>c.edge.target===n.id);
    const counts:Record<string,number>={};
    incoming.filter(c=>c.valid).forEach(c=>{const r=c.edge.targetHandle!;counts[r]=(counts[r]??0)+1;});
    return {...n,data:{...n.data,quoteDisplayContext,modelPickerContext:JSON.stringify([userId,workflowId,inputOperationEpoch.current]),modelPickerDisabled:!authReady||publishOpen||uploadBusyRef.current||workflow.id!==workflowId,displayLabel:labels.get(n.id),uploadBusy:uploadStatus[n.id]?.busy??false,runFromBusy:(()=>{if(n.data.kind!=="upload")return false;return related(n.id,edges,"down").some(id2=>{const st=(nodes.find(x=>x.id===id2)?.data.run as Run|undefined)?.status;return st==="queued"||st==="running";});})(),runFromStatus:(()=>{if(n.data.kind!=="upload")return undefined;for(const id2 of related(n.id,edges,"down")){const r=nodes.find(x=>x.id===id2)?.data.run as Run|undefined;if(r&&(r.status==="queued"||r.status==="running"))return r.status;}return undefined;})(),saveBusy:((((n.data.run as Run|undefined)?.output) as {assets?:Array<{id:string}>}|undefined)?.assets??[]).some(a=>!!saveBusyIds[a.id]),uploadError:uploadStatus[n.id]?.error,portCaps:caps,portOutput:outputType(n,catalog?.models??[]),portCounts:counts,portBoundRoles:incoming.map(c=>c.edge.targetHandle).filter(Boolean),portErrors:nodePortErrors(n,edgeChecks,catalog?.models??[],nodes).map(reason=>reason===SOURCE_OUTPUT_UNVERIFIED ? t("{{sources}}の出力が必要です。先に生成またはアップロードしてください。", { sources: [...new Set(incoming.filter(c=>c.valid).map(c=>c.edge.source))].map(id=>nodes.find(x=>x.id===id)).filter(x=>x&&!usableMedia(x)&&!["text","llm"].includes(String(x.data.kind))).map(x=>labels.get(x!.id) ?? t("接続元")).join("・") || t("接続元") }) : t(reason)),
      connectedText:incoming.filter(c=>c.edge.targetHandle==="prompt_context").map(c=>{const source=nodes.find(x=>x.id===c.edge.source);const plain=source?.data.kind==="text";const text=plain?String(source?.data.prompt??(source?.data.parameters as Record<string,unknown>|undefined)?.text??""):String(source?.data.outputText??"");return {edgeId:c.edge.id,label:labels.get(c.edge.source) ?? t("テキスト"),text:text.trim(),available:c.valid&&(plain?!!text.trim():(source?.data.kind==="llm"&&((source.data.outputRun === undefined ? source.data.run : source.data.outputRun) as Run|undefined)?.status==="succeeded"&&!source.data.runReadError&&!!text.trim())),sourceId:c.edge.source};}),
      invalidTargetHandles:[...new Set(incoming.filter(c=>!c.valid&&!caps?.inputs.some(r=>r.role===c.edge.targetHandle)).map(c=>c.edge.targetHandle??null))],
      invalidSourceHandles:[...new Set(edgeChecks.filter(c=>!c.valid&&c.edge.source===n.id&&c.edge.sourceHandle!==outputType(n,catalog?.models??[])).map(c=>c.edge.sourceHandle??null))]}};
  });
  // z-index contract: only an explicitly selected wire rises above nodes
  // (2000 > selected node z 1000); unselected wires stay at 0 behind nodes,
  // even when an incident node is selected or dragged.
  const displayEdges=edgeChecks.map(c=>({...c.edge,targetHandle:c.edge.targetHandle,type:"connection",zIndex:c.edge.selected?2000:0,ariaLabel:t("{{source}}から{{target}}の{{role}}への接続", { source: labels.get(c.edge.source) ?? t("接続元"), target: labels.get(c.edge.target) ?? t("接続先"), role: roleLabel(c.edge.targetHandle??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, t("入力")) }),data:{...c.edge.data,invalid:!c.valid,description:t("{{source}}から{{target}}の{{role}}への接続", { source: labels.get(c.edge.source) ?? t("接続元"), target: labels.get(c.edge.target) ?? t("接続先"), role: roleLabel(c.edge.targetHandle??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, t("入力")) })},style:c.valid?{...c.edge.style,stroke:({image:"#80bce5",video:"#b69ae5",audio:"#ce93c9",text:"#9296a0"} as Record<string,string>)[String(c.edge.sourceHandle)]??"#9296a0",strokeWidth:2}:{stroke:"var(--red)",strokeWidth:2.5,strokeDasharray:"5 4"},label: c.valid ? undefined : t("要確認"),labelStyle:c.valid?undefined:{fill:"var(--red)",fontSize:10},labelBgPadding:[3,2] as [number,number]}));

  return (
    <div className={`editor-root${filesOpen&&!publishOpen?" files-open":""}`}>
      <div className="editor-topbar">
        <div className="editor-group">
          <button className="editor-back" onClick={goBack} title={t("戻る")} aria-label={t("戻る")}>
            <ArrowLeft size={16} />
            <span className="editor-brand" aria-hidden="true"><img src="/brand-mark.png" alt="" className="brand-img" /></span>
          </button>
          <div className="editor-title-cell">
            {titleEditing ? (
              <textarea ref={titleRef} className="editor-title" rows={1} autoFocus value={name} disabled={!authReady} onFocus={(e) => { const el = e.currentTarget; el.setSelectionRange(el.value.length, el.value.length); }} onChange={(e) => saveName(e.target.value.replace(/\n/g, " "))} onBlur={() => setTitleEditing(false)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
            ) : (
              // bounded display: real ellipsis signals truncation; tap opens the full title for editing
              <div className="editor-title editor-title-display nodrag" role="button" tabIndex={0} aria-label={t("ワークフロー名を編集")} onClick={() => { if (authReady) setTitleEditing(true); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (authReady) setTitleEditing(true); } }}>{name}</div>
            )}
          </div>
          <button className="btn btn-sm btn-primary editor-share-mobile" disabled={!authReady} onClick={() => setPublishOpen(true)}><Share2 size={13} />{t("公開・共有")}</button>
          <span className="save-state">{saveState === "saving" ? t("保存中…") : saveState === "dirty" ? t("未保存") : saveState === "error" ? t("保存エラー") : t("保存済み")}</span>
        </div>
        <div className="editor-group">
          <button className="btn btn-sm" disabled={!authReady} aria-label={t("ファイル")} title={t("ファイル")} aria-expanded={filesOpen} onClick={()=>setFilesOpen(v=>!v)}><Folder size={15}/></button>
          <ZoomMenu />
          <button className="icon-btn" onClick={undo} title={t("元に戻す")}><Undo2 size={15} /></button>
          <button className="icon-btn" onClick={redo} title={t("やり直す")}><Redo2 size={15} /></button>
          <button className="btn btn-sm btn-primary editor-share-desktop" disabled={!authReady} onClick={() => setPublishOpen(true)}><Share2 size={13} />{t("公開・共有")}</button>
        </div>
      </div>
      <div className="canvas-files-row">
      <div className="canvas-wrap" onDragOver={event=>{if(event.dataTransfer.types.includes("Files")||(event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE)&&catalog?.files?.reuseEnabled)){event.preventDefault();event.dataTransfer.dropEffect="copy";}}} onDrop={event=>{if(event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE))dropLibraryFile(event);else void dropOsFiles(event);}}>
        <ReactFlow
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          edgeTypes={connectionEdgeTypes}
          onBeforeDelete={async ({nodes:removedNodes,edges:removedEdges})=>{
            if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return false;
            if(!removedNodes.length&&!removedEdges.length)return false;
            setDeleteConfirm({nodes:removedNodes,edges:removedEdges});
            return false; // actual removal happens only via the confirm dialog
          }}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          connectionLineStyle={{ strokeDasharray: "6 4", strokeWidth: 2 }}
          onMoveStart={() => { userMoved.current = true; }}
          onPaneContextMenu={onPaneContextMenu}
          onNodeContextMenu={onNodeContextMenu}
          onPaneClick={closeConnectionMenu}
          onNodeClick={onNodeClick}
          panOnDrag={mode === "pan" ? true : [1, 2]}
          selectionOnDrag={mode === "select"}
          onInit={(rfi) => { zoomBus.rf = rfi; }}
          minZoom={0.1}
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--ed-dot, var(--canvas-dot))" />
        </ReactFlow>
        <ZoomSync />

        <CanvasToolbar mode={mode} onModeChange={setMode} onAddNode={kind=>addNode(kind)} availableKinds={palette} disabled={!authReady||publishOpen||workflow.id!==workflowId} />

        {ctx && (
          <>
            <div className="popup-veil popup-veil--menu" style={{ zIndex: 39 }} onClick={closeConnectionMenu} aria-hidden />
            <div className="ctx-menu" style={{ left: Math.max(8, Math.min(ctx.x, window.innerWidth - 336)), width: Math.min(328,window.innerWidth-16), maxHeight: Math.max(0,window.innerHeight-24-Math.max(8,Math.min(ctx.y,window.innerHeight-340))), overflowY:"auto", top: Math.max(8, Math.min(ctx.y, window.innerHeight - 340)) }}>
              <div className="ctx-title">{ctx.suggestMedia ? t("次のノードを追加") : t("ノードを追加")}</div>
              {!ctx.suggestMedia && clipReady && <button className="ctx-item" onClick={() => { pasteNodes(); setCtx(null); }}>{t("貼り付け")}</button>}
              {ctx.suggestMedia ? <>
                {ctx.choiceKind&&<button className="ctx-item" onClick={()=>setCtx(current=>current&&current.session===ctx.session&&activeConnectionMenu.current===ctx.session&&usedConnectionMenu.current!==ctx.session?{...current,choiceKind:undefined}:current)}>‹ {t("ノードの種類")}</button>}
                {ctx.choiceKind?typedChoices.filter(c=>c.kind===ctx.choiceKind).map(choice=>{const I=kindIcon(choice.kind);return <button key={choice.key} className="ctx-item" style={{whiteSpace:"normal",textAlign:"left"}} onClick={()=>addNode(choice.kind,{x:ctx.flowX,y:ctx.flowY},choice)}><I size={15}/>{choice.label}</button>}):[...new Set(typedChoices.map(c=>c.kind))].map(kind=>{const choices=typedChoices.filter(c=>c.kind===kind),I=kindIcon(kind),label=kind==="image"&&ctx.suggestMedia==="image"&&!ctx.toNodeId ? t("画像を編集") : kindLabel(kind);return <button key={kind} className="ctx-item" onClick={()=>{if(choices.length===1)addNode(kind,{x:ctx.flowX,y:ctx.flowY},choices[0]);else setCtx(current=>current&&current.session===ctx.session&&activeConnectionMenu.current===ctx.session&&usedConnectionMenu.current!==ctx.session?{...current,choiceKind:kind}:current);}}><I size={15}/>{label}{choices.length>1?" ›":""}</button>})}
                {!typedChoices.length&&<div role="status" className="muted" style={{padding:12}}>{t("この出力から作成できるノードはありません。既存ノードの入力へ接続してください。")}</div>}
              </> : palette.map(k=>{const I=kindIcon(k);return <button key={k} className="ctx-item" onClick={()=>addNode(k,{x:ctx.flowX,y:ctx.flowY})}><I size={15}/>{kindLabel(k)}</button>})}
            </div>
          </>
        )}

        {nodeCtx && (
          <>
            <div className="popup-veil popup-veil--menu" style={{ zIndex: 39 }} onClick={() => setNodeCtx(null)} aria-hidden />
            <div className="ctx-menu" style={{ left: Math.max(8, Math.min(nodeCtx.x, window.innerWidth - 200)), top: Math.max(8, Math.min(nodeCtx.y, window.innerHeight - 120)) }}>
              <button className="ctx-item" onClick={() => { copySelectedNodes(); setNodeCtx(null); }}>{t("コピー")}</button>
              {clipReady && <button className="ctx-item" onClick={() => { pasteNodes(); setNodeCtx(null); }}>{t("貼り付け")}</button>}
            </div>
          </>
        )}

        {catalogErr && <div className="toast err" style={{ position: "absolute", top: 14, left: 14, zIndex: 50 }}>{t("カタログを取得できません:")} {catalogErr}</div>}
      </div>

      {filesOpen&&<FilesSidebar key={JSON.stringify([userId,workflowId,inputOperationEpoch.current])} currentWorkflowId={workflowId} contextKey={JSON.stringify([userId,workflowId,inputOperationEpoch.current])} loadPage={loadFiles} active={authReady&&workflow.id===workflowId&&!publishOpen} onClose={()=>setFilesOpen(false)} reloadSignal={filesVersion} onDropFiles={files=>void uploadToLibrary(files)} reuseEnabled={catalog?.files?.reuseEnabled===true} generatedDropsEnabled={catalog?.files?.reuseEnabled===true} onSelect={asset=>void reuseFile(asset,JSON.stringify([userId,workflowId,inputOperationEpoch.current]))} onSaveAsset={asset=>void saveAssetToFiles(asset.id)} onDragAsset={asset=>{draggedFile.current=asset?{asset,context:JSON.stringify([userId,workflowId,inputOperationEpoch.current])}:null;}} onUpload={()=>libFileInput.current?.click()} />}
      </div>

      <input ref={fileInput} type="file" accept="image/*,video/*,audio/*" style={{ display: "none" }} onChange={(e) => { onUploadFile(e.target.files?.[0]); e.target.value = ""; }} />
      <input ref={libFileInput} type="file" multiple accept="image/*,video/*,audio/*" style={{ display: "none" }} onChange={(e) => { void uploadToLibrary([...(e.target.files ?? [])]); e.target.value = ""; }} />

      {draft && (
        <div className="card" style={{ position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)", zIndex: 45, display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px", maxWidth: 560, width: "min(560px, calc(100% - 28px))" }}>
          <span style={{ fontSize: 12, lineHeight: 1.6 }}>
            {workflow && draft.baseVersion === workflow.version
              ? t("保存できなかった編集があります（{{when}}）。", { when: new Date(draft.savedAt).toLocaleString(dateLocale()) })
              : t("保存できなかった編集がありますが、サーバー上に新しい変更があるため自動では復元できません。")}
          </span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {workflow && draft.baseVersion !== workflow.version && (
            <button className="btn btn-sm" onClick={() => {
              const blob = new Blob([JSON.stringify({ name: draft.name, graph: draft.graph, savedAt: draft.savedAt }, null, 2)], { type: "application/json" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = `${draft.name || "workflow"}-unsaved-draft.json`;
              a.click();
              URL.revokeObjectURL(a.href);
            }}>{t("下書きを保存（DL）")}</button>
          )}
          {workflow && draft.baseVersion !== workflow.version && (
            <button className="btn btn-sm btn-primary" onClick={async () => {
              try {
                const { workflow: created } = await studio.createWorkflow(t("{{name}}（復元）", { name: draft.name || name }), draft.graph);
                try { localStorage.removeItem(draft.key); } catch {}
                setDraft(null);
                toast(t("未保存の編集を新しいワークフローとして復元しました。"));
                navigate({ to: "/studio/$workflowId", params: { workflowId: created.id } });
              } catch (e: any) {
                toast(e.message ?? t("復元できませんでした"), true);
              }
            }}>{t("新規として復元")}</button>
          )}
          {workflow && draft.baseVersion === workflow.version && (
            <button className="btn btn-sm btn-primary" onClick={() => {
              const ns = draft.graph.nodes.map((n) => ({ ...n, type: "studio" })) as Node[];
              const es = draft.graph.edges.map((e) => ({ ...e })) as Edge[];
              setNodes(ns); setEdges(es);
              if (draft.name) setName(draft.name);
              pushHistory(ns, es);
              scheduleSave(ns, es, draft.name);
              setDraft(null);
              try { localStorage.removeItem(draft.key); } catch {}
              toast(t("未保存の編集を復元しました。保存状態を確認してください。"));
            }}>{t("復元する")}</button>
          )}
          <button className="btn btn-sm" onClick={() => { setDraft(null); try { localStorage.removeItem(draft.key); } catch {} }}>{t("破棄")}</button>
          </div>
        </div>
      )}

      {!authReady && (
        <div style={{ position: "absolute", inset: 0, zIndex: 70, display: "grid", placeItems: "center", background: "var(--canvas)" }}>
          <span className="muted">{t("認証を確認しています…")}</span>
        </div>
      )}

      {purchaseOpen && (
        <PurchaseModal workflowId={workflowId} onClose={() => setPurchaseOpen(false)} />
      )}
      {deleteConfirm && (
        <VeilDialog label={t("削除の確認")} onClose={() => setDeleteConfirm(null)}>
            <h2>{t("ノードを削除しますか？")}</h2>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              {deleteConfirm.nodes.length > 1
                ? t("{{count}}件のノードと接続が削除されます。", { count: deleteConfirm.nodes.length })
                : deleteConfirm.nodes.length === 1
                  ? t("「{{label}}」とその接続が削除されます。", { label: String(deleteConfirm.nodes[0]?.data?.displayLabel ?? deleteConfirm.nodes[0]?.data?.label ?? "") })
                  : t("接続を削除しますか？")}
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={() => setDeleteConfirm(null)}>{t("キャンセル")}</button>
              <button className="btn btn-sm btn-primary" onClick={() => { const d = deleteConfirm; setDeleteConfirm(null); performDelete(d.nodes, d.edges); }}>{t("削除する")}</button>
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

import { remapPromptReferences, parsePromptReferences } from "./reference-mentions";
import { CanvasToolbar } from "./canvas-toolbar";
import { FilesSidebar } from "./files-sidebar";
import { FILE_LIBRARY_DRAG_TYPE } from "./files-library-contract";
import type { FileLibraryAsset, FileLibraryLoader, FileLibraryPage } from "./files-library-contract";
import { compositionIntent,resolveInputIntent,COMPOSE_AUDIO_PORT,COMPOSE_VIDEO_PORT } from "./composition-port-intent";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, ReactFlowProvider, Background, BackgroundVariant, applyNodeChanges, useReactFlow, useViewport, type Edge, type Node, type Connection, type OnConnectStart, type OnConnectEnd } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useNavigate, useParams } from "@tanstack/react-router";
import { ArrowLeft, Undo2, Redo2, Share2, Folder, MessageSquarePlus, ChevronDown } from "lucide-react";
import {
  api, studio, STUDIO_UPLOAD_MAX_BYTES, STUDIO_UPLOAD_LIMIT_LABEL, type Catalog, type FlowNodeData, type Graph, type WireType, type Run, type Workflow, StudioError,
} from "../api";
import { connectionEdgeTypes } from "./connection-edge";
import { nodeTypes, nodeCallbacks, type UpstreamItem,type DisplayQuote } from "./nodes";
import { roleLabel, capabilities, outputType, usableMedia, checkEdges, nodePortErrors } from "./model-ports";
import { PALETTE_ORDER, kindIcon, kindLabel, mediaOfKind } from "./node-defs";
import { toast } from "../toasts";
import { authClient } from "../auth";

import { connectionChoices, inputConnectionChoices, connectionEndPoint, type ConnectionChoice } from "./connection-menu-plan";

type CtxMenu = { x: number; y: number; flowX: number; flowY: number; fromNodeId?: string; toNodeId?:string; toRole?:string; targetModel?:string; choiceKind?:string; session?:string; suggestMedia?: WireType; sourceModel?:string; operationEpoch?:number; workflow?:string; userId?:string|null } | null;
type ConfirmRun = { nodeId: string; scope: "one" | "from" | "till"; items: { id: string; quoteId: string | null; credits: number; label: string; snippet: string; exact: boolean; basis?: string | null }[]; total: number } | null;

// Sort object keys only. Array order and every persisted graph value remain significant.
function canonicalDraftValue(value: unknown): string {
  const normalize = (v: any): any => Array.isArray(v) ? v.map(normalize) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, normalize(v[k])])) : v;
  return JSON.stringify(normalize(value));
}

function quoteGraphContext(userId:string|null|undefined,workflowId:string,operation:number,authReady:boolean,nodes:Node[],edges:Edge[],catalog:Catalog|null):string {
 return JSON.stringify([userId,workflowId,operation,authReady,catalog?.models.map(m=>[m.id,m.kind,m.executable,m.disabledReason,m.parameters,m.capabilities]),catalog?.nodeTypes,nodes.map(n=>[n.id,n.data.kind,n.data.modelId,n.data.prompt,n.data.parameters,n.data.promptReferences,n.data.assetId,n.data.outputText,n.data.stale,n.data.runReadError,(n.data.run as Run|undefined)?.id,(n.data.run as Run|undefined)?.status,(n.data.run as Run|undefined)?.stale,(n.data.run as Run|undefined)?.output,n.data.uploadResolved]),edges.map(e=>[e.id,e.source,e.target,e.sourceHandle,e.targetHandle])]);
}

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
  for (let ring = 1; ring <= 24; ring++) {
    for (let dy = 0; dy <= ring; dy++) {
      for (const dx of [ring - dy, -(ring - dy)]) {
        const c: Rect = { x: prefer.x + dx * stepX, y: prefer.y + dy * (KIND_H[kind] ?? 340) + dy * GAP, w: cand.w, h: cand.h };
        if (c.x<=maxX&&!rects.some((r) => overlaps(c, r))) return { x: c.x, y: c.y };
      }
    }
  }
  // Fallback: below the lowest occupied bound.
  const bottom = Math.max(...rects.map((r) => r.y + r.h), prefer.y);
  return { x: prefer.x, y: bottom + GAP };
}

function stripRuntime(d: FlowNodeData & Record<string, unknown>): FlowNodeData {
  const { label, kind, modelId, prompt, promptReferences, parameters, assetId } = d;
  const out: FlowNodeData = { label, kind };
  if (modelId) out.modelId = modelId;
  if (prompt) out.prompt = prompt;
  if (promptReferences) out.promptReferences=promptReferences;
  if (parameters) out.parameters = parameters;
  if (assetId) out.assetId = assetId;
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
  const bus = useZoomBus();
  const pct = Math.round(bus.zoom * 100);
  const itemStyle = { display: "block", width: "100%", padding: "8px 12px", minHeight: 40, borderRadius: 5, cursor: "pointer", outlineOffset: -2 };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><button className="btn btn-sm" title="表示倍率" aria-label={`表示倍率 ${pct}%`}>{pct}%<ChevronDown size={12} /></button></DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="option-menu" align="end" sideOffset={6} collisionPadding={12} aria-label="表示倍率" onKeyDown={e=>e.stopPropagation()} style={{minWidth:120}}>
        <DropdownMenu.RadioGroup value={String(pct)}>
          {[50, 75, 100, 125, 150, 200].map(z=><DropdownMenu.RadioItem key={z} value={String(z)} style={itemStyle} onSelect={()=>bus.rf?.zoomTo(z/100)}>{z}%<DropdownMenu.ItemIndicator> ✓</DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator style={{height:1,background:"var(--line)",margin:"4px 0"}}/>
        <DropdownMenu.Item style={itemStyle} onSelect={()=>{if(bus.rf)fitClearingChrome(bus.rf)}}>全体を表示</DropdownMenu.Item>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Canvas() {
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const navigate = useNavigate();
  const rf = useReactFlow();
  zoomBus.rf = rf;

  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogErr, setCatalogErr] = useState("");
  const [filesOpen,setFilesOpen]=useState(false);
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
  const [mode, setMode] = useState<"select" | "pan">("select");
  const [confirm, setConfirm] = useState<ConfirmRun>(null);
  const confirmRef = useRef<ConfirmRun>(null);
  confirmRef.current = confirm;
  // Any graph mutation invalidates an open estimate: never execute a graph different from the quoted one.
  const invalidateConfirm = useCallback(() => {
    if (confirmRef.current) {
      setConfirm(null);
      toast("内容が変更されたため、実行前の見積もりを取り直してください。", true);
    }
  }, []);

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
  const pendingUploadNode = useRef<string | null>(null);
  const pendingInputUpload = useRef<{target:string;role:string;media:WireType;workflow:string;epoch:number;operationEpoch:number;userId:string|null}|null>(null);
  const inputOperationEpoch = useRef(0);
  const fileInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const input = fileInput.current;
    const cancel = () => { pendingUploadNode.current = null; pendingInputUpload.current = null; };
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
  useEffect(()=>{closeConnectionMenu();return()=>{inputOperationEpoch.current+=1;pendingInputUpload.current=null;pendingFrom.current=null;activeConnectionMenu.current=null;};},[workflowId,userId,catalog]);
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
          toast("他の変更と競合しました。最新の状態を読み込み直してください。", true);
        } else {
          toast(e.message ?? "保存に失敗しました", true);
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
      if (!okEpoch) throw new StudioError(409, "workflow_changed", "ワークフローが切り替わったため、結果を反映しませんでした。");
      return result;
    });
  }, []);

  // ---- composition preview: mirror connected upstream outputs into preview node data ----
  // Runtime-only (stripRuntime drops it on save). Recomputed on any node/edge change, guarded by a
  // content signature so the effect never loops.
  useEffect(() => {
    setNodes((ns) => {
      let changed = false;
      const next = ns.map((n) => {
        const d = n.data as FlowNodeData & { outputUrl?: string | null; outputText?: string | null; stale?: boolean; run?: Run | null; upstream?: UpstreamItem[]; __upSig?: string };
        if (d.kind !== "preview") return n;
        // Direct inputs only (matches the API compose contract), deduplicated by source id
        // keeping first-occurrence edge order - duplicate edges must not double a clip.
        const seenSrc = new Set<string>();
        const up: UpstreamItem[] = edges
          .filter((e) => e.target === n.id)
          .filter((e) => { if (seenSrc.has(e.source)) return false; seenSrc.add(e.source); return true; })
          .map((e) => ns.find((x) => x.id === e.source))
          .filter((x): x is Node => !!x)
          .map((x) => {
            const xd = x.data as FlowNodeData & { outputUrl?: string | null; outputText?: string | null; stale?: boolean; run?: Run | null };
            return {
              id: x.id, label: xd.label, kind: xd.kind, media: mediaOfKind(xd.kind),
              url: xd.outputUrl ?? null, text: xd.outputText ?? null,
              stale: !!xd.stale, running: xd.run?.status === "running" || xd.run?.status === "queued",
            };
          });
        const sig = JSON.stringify(up);
        // Hydration is runtime-only. Never rewrite the saved graph on read.
        // Missing/unranked clips use stable incoming-edge order on client and API;
        // explicit reorder controls persist clipOrder through onParamChange.
        if (d.__upSig === sig) return n;
        changed = true;
        return { ...n, data: { ...d, __upSig: sig, upstream: up } };
      });
      return changed ? next : ns;
    });
  }, [nodes, edges]);

  // ---- load (workflow + catalog + latest runs for output restore) ----
  useEffect(() => {
    let cancelled = false;
    epoch.current += 1; // invalidate in-flight saves from the previous workflow
    Promise.all([
      studio.getWorkflow(workflowId),
      studio.catalog(),
      studio.workflowRuns(workflowId).catch(() => ({ runs: [] as Run[] })),
    ]).then(([w, c, r]) => {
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
        // The run list is authoritative for current output currency. Always
        // clear prior runtime state before overlaying only the returned run.
        const extra: Record<string, unknown> = {run:null,outputUrl:null,outputDownloadUrl:null,outputKind:null,outputText:null,stale:false,runReadError:null,uploadResolved:false};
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
          if ((run.status === "queued" || run.status === "running") && (n.data.kind === "image" || n.data.kind === "video")) {
            // Historical presentation only while the latest run is active. The
            // running status keeps this asset unusable as a current graph output.
            const previous = r.runs.filter(item=>item.nodeId===n.id&&item.status==="succeeded"&&item.createdAt<run.createdAt).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
            const asset = previous?.output?.assets?.[0];
            if(asset && asset.kind===n.data.kind){extra.outputUrl=asset.url;extra.outputKind=asset.kind;}
          }
          if (run.status === "succeeded") {
            const asset = run.output?.assets?.[0];
            if (asset) { extra.outputUrl = asset.url; extra.outputDownloadUrl = asset.downloadUrl ?? null; extra.outputKind = asset.kind; if (asset.stale) extra.stale = true; }
            if (run.output?.text) extra.outputText = run.output.text;
          }
        }
        return { ...n, type: "studio", data: { ...n.data, ...extra } };
      });
      const es = w.workflow.graph.edges.map(e=>({...e}));
      setNodes(ns); setEdges(es);
      history.current = [{ nodes: ns, edges: es }];
      historyIdx.current = 0;
    }).catch((e) => {
      if (cancelled) return;
      toast(e.message ?? "ワークフローを開けませんでした", true);
      studio.catalog().then(setCatalog).catch((ce) => setCatalogErr(ce.message ?? "カタログを取得できません"));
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
    invalidateConfirm();
    pushHistory(ns, es, throttleHist);
    scheduleSave(ns, es);
  }, [pushHistory, scheduleSave, invalidateConfirm]);

  const restoreHistory = (h:{nodes:Node[];edges:Edge[]}) => {
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;}
    const current=nodesRef.current,es=edgesRef.current;
    const signature=(n:Node,edges:Edge[])=>{const d=n.data;return canonicalDraftValue([{kind:d.kind,modelId:d.modelId??null,prompt:d.prompt??"",...((d.promptReferences as FlowNodeData["promptReferences"])?.mentions.length?{promptReferences:d.promptReferences}:{}),parameters:d.parameters??{},assetId:d.assetId??null},edges.filter(e=>e.target===n.id).map(e=>[e.source,e.sourceHandle??null,e.targetHandle??null])]);};
    const changed=h.nodes.filter(n=>{const old=current.find(x=>x.id===n.id);return !old||signature(old,es)!==signature(n,h.edges);});
    const affected=new Set(changed.flatMap(n=>[n.id,...related(n.id,[...es,...h.edges],"down")]));
    const runtimeKeys=["run","outputUrl","outputDownloadUrl","outputKind","outputText","stale","runReadError","uploadResolved"];
    const ns=h.nodes.map(n=>{const now=current.find(x=>x.id===n.id);const data={...n.data};if(now)for(const key of runtimeKeys)data[key]=now.data[key];
      if(data.kind==="upload"&&(!now||now.data.assetId!==data.assetId)){data.outputUrl=null;data.outputDownloadUrl=null;data.outputKind=null;data.uploadResolved=false;}
      // History restores graph edits, never output currency. Server invalidation
      // is monotonic until a new run; Undo must not resurrect an old fresh flag.
      if(affected.has(n.id)&&(data.outputUrl||data.outputText))data.stale=true;
      return {...n,data};
    });
    invalidateConfirm();closeConnectionMenu();nodesRef.current=ns;edgesRef.current=h.edges;setNodes(ns);setEdges(h.edges);scheduleSave(ns,h.edges);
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
  nodeCallbacks.onChooseUpload = (id: string) => {
    if(!authReadyRef.current||publishOpenRef.current||!nodesRef.current.some(n=>n.id===id&&n.data.kind==="upload"))return;
    if (uploadBusyRef.current) { toast("アップロードが終わるまでお待ちください。"); return; }
    pendingInputUpload.current = null;
    pendingUploadNode.current = id;
    fileInput.current?.click();
  };
  nodeCallbacks.models = useMemo(() => catalog?.models ?? [], [catalog]);
  nodeCallbacks.busyNodes = busyNodes;
  nodeCallbacks.hasInput = useCallback((id: string) => edgesRef.current.some((e) => e.target === id), []);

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
    const value=label.trim().slice(0,200);if(!value||!nodesRef.current.some(n=>n.id===id&&n.data.kind==="sfx"))return;
    const next=nodesRef.current.map(n=>n.id===id?{...n,data:{...n.data,label:value}}:n);
    nodesRef.current=next;pushHistory(next,edgesRef.current);scheduleSave(next,edgesRef.current);setNodes(next);
  };

  nodeCallbacks.onPromptChange = useCallback((id: string, prompt: string) => {
    setNodes((ns) => {
      const next = markSelfAndDownstreamStale(id, ns.map((n) => n.id === id ? { ...n, data: { ...n.data, prompt, ...(n.data.promptReferences?{promptReferences:remapPromptReferences(String(n.data.prompt??""),prompt,n.data.promptReferences as any)}:{}) } } : n));
      pushHistory(next, edgesRef.current, true);
      scheduleSave(next, edgesRef.current);
      return next;
    });
  }, [markSelfAndDownstreamStale, pushHistory, scheduleSave]);

  nodeCallbacks.onMentionSelect=(id,selection,range,context,origin)=>{
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current||context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
    const node=nodesRef.current.find(n=>n.id===id),edge=edgesRef.current.find(e=>e.id===selection.edgeId);
    if(!node||node.data.modelId!==origin.modelId||String(node.data.prompt??"")!==origin.prompt||node.data.modelId!=="grok-imagine-image-to-image"||!edge||edge.target!==id||edge.source!==selection.sourceId||(edge.targetHandle??"")!==selection.role)return;
    const source=nodesRef.current.find(n=>n.id===selection.sourceId);
    const check=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]).find(c=>c.edge.id===selection.edgeId);
    if(!source||!check?.valid||!usableMedia(source)||source.data.stale||(source.data.run as Run|undefined)?.stale||outputType(source,catalog?.models??[])!=="image")return;
    const input={filename:source.data.kind==="upload"?String(source.data.prompt??""):undefined,label:String(source.data.label??"参照")};
    const prompt=String(node.data.prompt??"");
    if(!Number.isInteger(range.start)||!Number.isInteger(range.end)||range.start<0||range.end<range.start||range.end>prompt.length||!/^@[^\s@]*$/u.test(prompt.slice(range.start,range.end)))return;
    let token="@"+Array.from(String(input.filename||input.label||"reference").replace(/\s+/gu,"_").replace(/@/g,"")).slice(0,99).join("");
    if(!/^@[^\s@]+$/u.test(token))token="@reference";
    try{parsePromptReferences({version:1,modelId:String(node.data.modelId),mentions:[{...selection,start:0,end:token.length,text:token}]},token);}catch{token="@reference";}
    const nextPrompt=prompt.slice(0,range.start)+token+prompt.slice(range.end);
    const stored=node.data.promptReferences as FlowNodeData["promptReferences"];
    const prior=stored?.modelId===node.data.modelId?stored:undefined;
    const remapped=prior?remapPromptReferences(prompt,nextPrompt,prior):{version:1 as const,modelId:String(node.data.modelId),mentions:[]};
    const mentions=[...remapped.mentions,{...selection,start:range.start,end:range.start+token.length,text:token}].sort((a,b)=>a.start-b.start);
    const next=markSelfAndDownstreamStale(id,nodesRef.current.map(n=>n.id===id?{...n,data:{...n.data,prompt:nextPrompt,promptReferences:{version:1,modelId:String(node.data.modelId),mentions}}}:n));
    // Selection is its own undo step, after the exact current typed prompt.
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;}
    pushHistory(nodesRef.current,edgesRef.current);
    nodesRef.current=next;setNodes(next);invalidateConfirm();pushHistory(next,edgesRef.current);scheduleSave(next,edgesRef.current);
  };

  nodeCallbacks.onClearMentions=(id,context)=>{
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current||context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
    const node=nodesRef.current.find(n=>n.id===id);if(!node?.data.promptReferences)return;
    const next=markSelfAndDownstreamStale(id,nodesRef.current.map(n=>{if(n.id!==id)return n;const data={...n.data};delete data.promptReferences;return{...n,data};}));
    if(histTimer.current){clearTimeout(histTimer.current);histTimer.current=null;}
    pushHistory(nodesRef.current,edgesRef.current);nodesRef.current=next;setNodes(next);invalidateConfirm();pushHistory(next,edgesRef.current);scheduleSave(next,edgesRef.current);
  };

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

  nodeCallbacks.onDelete = useCallback((id: string) => {
    if (uploadBusyRef.current) { toast("アップロードが終わるまでお待ちください。"); return; }
    const ns = markDownstreamStale(id,nodesRef.current,edgesRef.current).filter((n) => n.id !== id);
    const es = edgesRef.current.filter((e) => e.source !== id && e.target !== id);
    // Panel close/focus can synchronously emit ReactFlow selection changes.
    // Publish the deleted graph to those callbacks before the React render.
    nodesRef.current=ns;edgesRef.current=es;
    commit(ns, es);
  }, [commit,markDownstreamStale]);

  // ---- run execution: quote -> visible estimate -> confirm -> sequential topo runs ----
  const setNodeRun = useCallback((id: string, patch: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => n.id === id ? { ...n, data: { ...n.data, ...patch } } : n));
  }, []);

  const setBusy = useCallback((id: string, on: boolean) => {
    setBusyNodes((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  }, []);

  const applyTerminal = useCallback((nodeId: string, run: Run): boolean | "historical" => {
    if (run.status === "succeeded") {
      const asset = run.output?.assets?.[0];
      setNodeRun(nodeId, {
        run, runReadError: null, stale: run.stale===true || !!asset?.stale,
        outputUrl: asset?.url ?? null,
        outputDownloadUrl: asset?.downloadUrl ?? null,
        outputKind: asset?.kind ?? null,
        outputText: run.output?.text ?? null,
      });
      if (run.storageBlocked) toast("保存容量を超過したため、結果を保存できませんでした。課金は実使用量のみです。プランを確認してください。", true);
      // new upstream output invalidates downstream results (non-destructive: flag only)
      setNodes((ns) => markDownstreamStale(nodeId, ns, edgesRef.current));
      if(run.stale || asset?.stale) { toast("入力の更新が必要なため、この結果は履歴として保存されました。再生成してください。",true); return "historical"; }
      return true;
    }
    setNodeRun(nodeId, { run, runReadError: null });
    // refund is claimed only when the server reports billingStatus=refunded; never assumed
    toast(run.billingStatus === "refunded"
      ? "生成に失敗しました。クレジットは返却されました。"
      : run.billingStatus === "none"
        ? "生成に失敗しました。この実行ではクレジットは消費されていません。"
        : "生成に失敗しました。クレジットの状況は残高・履歴で確認してください。", true);
    return false;
  }, [setNodeRun, markDownstreamStale]);

  const runAndWait = useCallback(async (nodeId: string, quoteId: string | null): Promise<boolean | "historical"> => {
    setBusy(nodeId, true);
    let unknown = false;
    try {
      const { run } = await studio.runNode(workflowId, nodeId, quoteId, newId());
      setNodeRun(nodeId, { run, runReadError: null, stale: run.stale===true });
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
          const msg = `実行状態を確認できません（${e.message ?? "通信エラー"}）。`;
          if (readErrors < 5) {
            setNodeRun(nodeId, { runReadError: msg + "再試行します。" });
            continue;
          }
          unknown = true;
          setNodeRun(nodeId, { runReadError: msg + "サーバーで継続中の可能性があります。残高と履歴で確認するまで再実行しないでください。" });
          toast("実行状態を確認できません。完了・失敗のどちらとも判断していません。", true);
          return false;
        }
      }
      return applyTerminal(nodeId, current);
    } catch (e: any) {
      if (pinComposeNotice(nodeId, e?.code)) return false;
      toast(e.message ?? "実行を開始できませんでした", true);
      return false;
    } finally {
      // unknown acceptance keeps the node locked: no new paid run until the user reconciles via history/balance
      if (!unknown) setBusy(nodeId, false);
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

  // API v23: compose_recovering (admission stale-blocked, busy) and compose_unavailable
  // (runtime/gated) can come back from quote OR run. Pin the honest notice on the failing
  // preview node so Run disables and the separate 再確認 path becomes reachable; never
  // present quote/run as available. Returns true when the error was a compose state.
  const pinComposeNotice = useCallback((nodeId: string, code: unknown): boolean => {
    if (code !== "compose_recovering" && code !== "compose_unavailable") return false;
    const n = nodesRef.current.find((x) => x.id === nodeId);
    if (!n || (n.data as FlowNodeData).kind !== "preview") return false;
    const notice = code === "compose_recovering"
      ? "合成は現在込み合っています。しばらくしてから再度お試しください。"
      : "合成機能は現在利用できません。";
    setNodes((ns) => ns.map((x) => x.id === nodeId ? { ...x, data: { ...x.data, composeNotice: notice } } : x));
    return true;
  }, []);

  const requestRun = useCallback(async (nodeId: string, scope: "one" | "from" | "till") => {
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    const startContext=quoteGraphContext(userIdRef.current,workflowId,inputOperationEpoch.current,authReadyRef.current,nodesRef.current,edgesRef.current,catalog);
    const stillCurrent=()=>authReadyRef.current&&!publishOpenRef.current&&!uploadBusyRef.current&&startContext===quoteGraphContext(userIdRef.current,workflowId,inputOperationEpoch.current,authReadyRef.current,nodesRef.current,edgesRef.current,catalog);

    const planIds=scopeTargets(nodeId,scope);
    if (planIds.some(id => (nodesRef.current.find(n => n.id === id)?.data.run as Run | undefined)?.composePaused)) { toast("保存処理を停止しています。再実行せずお待ちください。",true); return; }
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
    if (!d.modelId && d.kind !== "preview" && scope === "one") { toast("モデルを選択してください。", true); return; }

    // 1. flush pending edits so the quote binds the latest saved graph
    const saved = await flushNow();
    if (!saved) { toast("保存を完了できないため実行できません。保存状態を確認してください。", true); return; }

    if(!stillCurrent())return;
    // 2. quote every target fresh, then show the estimate BEFORE any execution
    const ids = scopeTargets(nodeId, scope);
    if(!ids.length){toast("接続先に実行対象がありません。",true);return;}
    const items: { id: string; quoteId: string | null; credits: number; label: string; snippet: string; exact: boolean; basis?: string | null }[] = [];
    let total = 0;
    for (const id of ids) {
      try {
        const nd = nodesRef.current.find((x) => x.id === id)?.data as FlowNodeData | undefined;
        const mdl = (catalog?.models ?? []).find((m) => m.id === nd?.modelId);
        const missing = Object.entries((mdl?.parameters ?? {}) as Record<string, any>)
          .filter(([, spec]) => spec && typeof spec === "object" && spec.required === true)
          .filter(([k, spec]) => {
            const v = (nd?.parameters as any)?.[k];
            if (spec.type === "string") return !String(v ?? "").trim();
            return v === undefined; // required enum/numeric with no explicit choice: block instead of silently picking
          })
          .map(([k]) => k);
        if (missing.length) { toast(`${nd?.label ?? id}: 必須パラメータ（${missing.join(", ")}）を入力してください。`, true); return; }
        const { quote, estimate } = await studio.quoteNode(workflowId, id);
        if(!stillCurrent())return;
        // local-compose: quote is null, estimate carries providerCredits 0 (ticketless free run)
        items.push({ id, quoteId: quote ? quote.id : null, credits: quote ? quote.credits : (estimate?.providerCredits ?? 0), label: nd?.label ?? id, snippet: (nd?.prompt ?? "").slice(0, 40), exact: estimate ? estimate.exact !== false : true, basis: estimate?.basis ?? null });
        total += quote ? quote.credits : 0;
      } catch (e: any) {
        if (pinComposeNotice(id, e?.code)) return;
        toast(e.message ?? "クレジット見積もりを取得できませんでした", true);
        return;
      }
    }
    if(stillCurrent())setConfirm({ nodeId, scope, items, total });
  }, [workflowId, flushNow, scopeTargets, catalog, pinComposeNotice]);

  const executeConfirmed = useCallback(async () => {
    const c = confirm;
    setConfirm(null);
    if (!c) return;
    for (const [index,item] of c.items.entries()) {
      // Planning may defer a readiness deficit to an earlier node, but actual
      // execution must see that node's fresh successful output before running.
      const current=nodesRef.current.find(n=>n.id===item.id);
      const checks=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]);
      const errors=current ? nodePortErrors(current,checks,catalog?.models??[],nodesRef.current) : ["ノードがありません"];
      if(errors.length){toast(errors[0],true);break;}
      const okRun = await runAndWait(item.id, item.quoteId);
      if (okRun !== true) {
        if(index<c.items.length-1)toast(okRun==="historical" ? "更新が必要な結果のため、後続の実行を停止しました。" : "実行を完了できなかったため、後続の実行を停止しました。",true);
        break;
      }
    }
  }, [confirm, runAndWait,catalog]);

  nodeCallbacks.onRun = requestRun;
  nodeCallbacks.onRunAssetFrom=(id,context)=>{
    if(context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current])||!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    const source=nodesRef.current.find(n=>n.id===id);
    if(!source||source.data.kind!=="upload"||!usableMedia(source)||source.data.stale)return;
    void requestRun(id,"from");
  };
  nodeCallbacks.isExecutable = isRunnable;

  // quotes for hover/menu display (cached; execution always re-quotes fresh above)
  const quoteCache = useRef<Map<string, { credits: number; until: number }>>(new Map());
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
      const until=Math.min(Date.now()+30_000,quote?Date.parse(quote.expiresAt):Date.now()+30_000);
      if(!Number.isFinite(until)||until<=Date.now())return null;
      quoteCache.current.set(cacheKey, { credits, until });
      if (d.kind === "bgm") bgmQuoteNotices.current.delete(nodeId);
      return {credits,until};
    } catch (e: any) {
      if(!current())return null;
      if (d.kind === "bgm" && e?.code === "invalid_parameters") {
        if (bgmQuoteNotices.current.get(nodeId) !== bgmNoticeKey) {
          toast(e.message ?? "BGMの入力を確認してください。", true);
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
          ? "合成は現在込み合っています。しばらくしてから再度お試しください。"
          : "合成機能は現在利用できません。";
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
    let total = 0,until=Infinity;
    for (const id of ids) {
      const c = await fetchQuote(id);
      if (context!==quoteContextRef.current || c === null) return null;
      total += c.credits;until=Math.min(until,c.until);
    }
    return { credits: total, count: ids.length,until:Number.isFinite(until)?until:Date.now()+30_000 };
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
    const target=nodesRef.current.find(n=>n.id===conn.target);
    if(!target)return;
    const intent=conn.targetHandle?resolveInputIntent(target,conn.targetHandle,catalog?.models??[]):null;
    if(compositionIntent(conn.targetHandle)&&(!intent||!conn.sourceHandle||!intent.accepts.includes(conn.sourceHandle as WireType))){toast("入力と出力の種類が合いません。",true);return;}
    const normalized=intent?{...conn,targetHandle:intent.role}:conn;
    const test = { ...normalized, id: `e-${newId()}` } as Edge;
    const check = checkEdges(nodesRef.current, [...edgesRef.current, test], catalog?.models ?? []);
    const result = check.find(c=>c.edge.id===test.id)!;
    if (!result.valid || check.some(c=>!c.valid && edgesRef.current.some(e=>e.id===c.edge.id) && checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]).find(x=>x.edge.id===c.edge.id)?.valid)) {
      toast(result.reason ?? "入力モードまたは接続数が合いません。", true); return;
    }
    invalidateConfirm();
    const es = [...edgesRef.current, result.edge];
    const ns = markDownstreamStale(conn.target, nodesRef.current.map(n=>n.id===conn.target?{...n,data:{...n.data,stale:((n.data as any).outputUrl||(n.data as any).outputText)?true:(n.data as any).stale}}:n),es);
    commit(ns,es);
  }, [catalog,commit,markDownstreamStale,invalidateConfirm]);

  nodeCallbacks.onFocusNode = id => {
    if(window.matchMedia("(max-width: 699px), (pointer: coarse)").matches)return; // Responsive node controls use a viewport dialog, not canvas zoom.
    const n=nodesRef.current.find(x=>x.id===id),canvas=document.querySelector(".canvas-wrap");
    if(!n||!canvas)return;
    const rect=canvas.getBoundingClientRect(),w=n.measured?.width??340;
    const zoom=Math.min(1,Math.max(.85,(rect.width-32)/w));
    const height=(n.measured?.height??340)+270;
    const current=rf.getViewport();
    const top=window.innerWidth<700?120:75;
    const left=n.position.x*current.zoom+current.x, y=n.position.y*current.zoom+current.y;
    if(current.zoom<.85||left<16||left+w*current.zoom>rect.width-16||y<top||y+height*current.zoom>rect.height-90)
      void rf.setViewport({zoom,x:rect.width/2-(n.position.x+w/2)*zoom,y:top-n.position.y*zoom},{duration:180});
  };
  nodeCallbacks.onConnectInput = (source,target,role) => {
    const n=nodesRef.current.find(x=>x.id===source);
    const type=n?outputType(n,catalog?.models??[]):null;
    if(type)onConnect({source,target,sourceHandle:type,targetHandle:role});
  };
  // Empty-input creation uses the same role/count/exclusion validator as dragging.
  const inputRole = (targetId:string,role:string) => {
    const target=nodesRef.current.find(n=>n.id===targetId);
    const spec=target?capabilities(target,catalog?.models??[])?.inputs.find(r=>r.role===role):undefined;
    if(!target||!spec||spec.enabled===false||edgesRef.current.some(e=>e.target===targetId&&(!e.targetHandle||e.targetHandle===role)))return null;
    return {target,spec};
  };
  const inputSource = (targetId:string,role:string,kind:string) => {
    const input=inputRole(targetId,role);
    if(!input||input.spec.accepts.length!==1||input.spec.accepts[0]!=="image"||kind!=="image")return null;
    for(const model of catalog?.models.filter(m=>m.kind===kind&&m.executable!==false&&!(m.capabilities?.inputs??[]).some(r=>r.enabled!==false&&(r.required||r.min>0)))??[]){
      const node:Node={id:`n-${newId()}`,type:"studio",position:freeSpot({x:input.target.position.x-460,y:input.target.position.y},kind,nodesRef.current),data:{label:kindLabel(kind),kind,modelId:model.id,prompt:""}};
      const type=outputType(node,catalog?.models??[]);
      if(!type)continue;
      const edge:Edge={id:`e-${newId()}`,source:node.id,target:targetId,sourceHandle:type,targetHandle:role};
      const ns=[...nodesRef.current,node],checks=checkEdges(ns,[...edgesRef.current,edge],catalog?.models??[]),old=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]);
      const result=checks.find(c=>c.edge.id===edge.id);
      if(result?.valid&&!checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid)))return {node,edge:result.edge};
    }
    return null;
  };
  const uploadInputEligible=(targetId:string,role:string,media:WireType)=>{
    const input=inputRole(targetId,role);
    if(!input||media!=="image"||input.spec.accepts.length!==1||input.spec.accepts[0]!==media)return false;
    // Validation-only hypothetical source, never persisted or shown as an uploaded asset.
    const node:Node={id:"__input_upload_validation__",type:"studio",position:{x:0,y:0},data:{kind:"upload",assetId:"validation",outputKind:media,outputUrl:"validation",uploadResolved:true}};
    const edge:Edge={id:"__input_upload_edge_validation__",source:node.id,target:targetId,sourceHandle:media,targetHandle:role};
    const checks=checkEdges([...nodesRef.current,node],[...edgesRef.current,edge],catalog?.models??[]),old=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]);
    return !!checks.find(c=>c.edge.id===edge.id)?.valid&&!checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid));
  };
  nodeCallbacks.canUploadInputSource=(targetId,role,media)=>!uploadBusyRef.current&&uploadInputEligible(targetId,role,media);
  nodeCallbacks.getInputSourceKinds=(targetId,role)=>inputSource(targetId,role,"image")?["image"]:[];
  nodeCallbacks.onCreateInputSource=(targetId,role,kind)=>{
    if(!authReadyRef.current||publishOpenRef.current)return false;
    const created=inputSource(targetId,role,kind);if(!created)return false;
    const ns=markSelfAndDownstreamStale(targetId,[...nodesRef.current,created.node]);
    const es=[...edgesRef.current,created.edge];
    nodesRef.current=ns;edgesRef.current=es;commit(ns,es);return true;
  };
  nodeCallbacks.onUploadInputSource=(targetId,role,media)=>{
    if(!authReadyRef.current||publishOpenRef.current)return;
    if(uploadBusyRef.current){toast("アップロードが終わるまでお待ちください。");return;}
    if(!uploadInputEligible(targetId,role,media)){toast("この入力には現在追加できません。接続条件を確認してください。",true);return;}
    pendingUploadNode.current=null;
    pendingInputUpload.current={target:targetId,role,media,workflow:workflowId,epoch:epoch.current,operationEpoch:inputOperationEpoch.current,userId:userIdRef.current};
    fileInput.current?.click();
  };
  nodeCallbacks.onDeleteConnection = (edgeId,context,expected) => {
    if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return;
    if(context!==undefined&&context!==JSON.stringify([userIdRef.current,workflowId,inputOperationEpoch.current]))return;
    const edge=edgesRef.current.find(e=>e.id===edgeId);
    if(!edge || (expected&&(edge.source!==expected.source||edge.target!==expected.target||(edge.targetHandle??"")!==expected.role)))return;
    const es=edgesRef.current.filter(e=>e.id!==edgeId);
    const ns=markSelfAndDownstreamStale(edge.target,nodesRef.current);
    nodesRef.current=ns;edgesRef.current=es;
    invalidateConfirm();commit(ns,es);
  };

  const onConnectStart: OnConnectStart = useCallback((_e, params) => {
    pendingFrom.current=null;closeConnectionMenu();
    if (!authReadyRef.current||publishOpenRef.current)return;
    if (params?.nodeId && params.handleType === "source") {
      const n=nodesRef.current.find(x=>x.id===params.nodeId),media=n?outputType(n,catalog?.models??[]):null;
      if(media)pendingFrom.current={nodeId:params.nodeId,media,workflow:workflowId,userId:userIdRef.current,operationEpoch:inputOperationEpoch.current,sourceModel:String(n?.data.modelId??"")};
    }else if(params?.nodeId&&params.handleType==="target"&&params.handleId){
      const n=nodesRef.current.find(x=>x.id===params.nodeId),role=n?resolveInputIntent(n,params.handleId,catalog?.models??[]):null;
      if(role&&role.accepts.length===1)pendingFrom.current={nodeId:params.nodeId,media:role.accepts[0],targetRole:params.handleId,workflow:workflowId,userId:userIdRef.current,operationEpoch:inputOperationEpoch.current,sourceModel:String(n?.data.modelId??"")};
    }
  },[catalog,workflowId]);
  const onConnectEnd: OnConnectEnd = useCallback(event=>{
    const from=pendingFrom.current;pendingFrom.current=null;
    if(!from||!authReadyRef.current||publishOpenRef.current||from.workflow!==workflowId||from.userId!==userIdRef.current||from.operationEpoch!==inputOperationEpoch.current)return;
    const point=connectionEndPoint(event);if(!point)return;
    for(const control of document.querySelectorAll(".editor-topbar,.actb-bar,.react-flow__controls,[role=dialog],[role=menu]")){
      const r=control.getBoundingClientRect();if(point.x>=r.left&&point.x<=r.right&&point.y>=r.top&&point.y<=r.bottom)return;
    }
    const hit=document.elementFromPoint(point.x,point.y);
    if(!hit?.classList?.contains("react-flow__pane"))return;
    const source=nodesRef.current.find(n=>n.id===from.nodeId);
    if(!source||String(source.data.modelId??"")!==from.sourceModel)return;
    if(from.targetRole){const role=resolveInputIntent(source,from.targetRole,catalog?.models??[]);if(!role||role.accepts.length!==1||role.accepts[0]!==from.media)return;}
    else if(outputType(source,catalog?.models??[])!==from.media)return;
    const flow=rf.screenToFlowPosition(point);
    const session=newId();activeConnectionMenu.current=session;
    setCtx({session,x:point.x,y:point.y,flowX:flow.x,flowY:flow.y,fromNodeId:from.targetRole?undefined:from.nodeId,toNodeId:from.targetRole?from.nodeId:undefined,toRole:from.targetRole,targetModel:from.targetRole?from.sourceModel:undefined,suggestMedia:from.media as WireType,sourceModel:String(source.data.modelId??""),operationEpoch:inputOperationEpoch.current,workflow:workflowId,userId:userIdRef.current});
  },[catalog,rf,workflowId]);

  const addNode = useCallback((kind: string, at?: { x: number; y: number }, choice?:ConnectionChoice) => {
    if(!authReadyRef.current||publishOpenRef.current)return;
    if (kind === "upload" && uploadBusyRef.current) { toast("アップロードが終わるまでお待ちください。"); return; }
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
      const target=nodesRef.current.find(n=>n.id===ctx.toNodeId),role=target?resolveInputIntent(target,ctx.toRole,catalog?.models??[]):null;
      const valid=choice&&inputConnectionChoices(ctx.suggestMedia,catalog?.models??[]).find(c=>c.key===choice.key);
      if(!choice||!valid||ctx.workflow!==workflowId||ctx.userId!==userIdRef.current||ctx.operationEpoch!==inputOperationEpoch.current||!target||String(target.data.modelId??"")!==ctx.targetModel||!role||role.accepts.length!==1||role.accepts[0]!==choice.wire){toast("入力の条件が変わりました。もう一度ドラッグしてください。",true);return;}
      const edge:Edge={id:`e-${newId()}`,source:node.id,target:target.id,sourceHandle:choice.wire,targetHandle:role.role};
      const old=checkEdges(nodesRef.current,es,catalog?.models??[]),checks=checkEdges(ns,[...es,edge],catalog?.models??[]),result=checks.find(c=>c.edge.id===edge.id);
      if(!result?.valid||checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid))){toast(result?.reason??"入力の条件を確認してください。",true);return;}
      es=[...es,result.edge];
      ns=markSelfAndDownstreamStale(target.id,ns);
      usedConnectionMenu.current=ctx.session;
    }
    if (ctx?.fromNodeId && ctx.suggestMedia) {
      const fail=(reason:string)=>{toast(reason,true);};
      if(!ctx.session||usedConnectionMenu.current===ctx.session||activeConnectionMenu.current!==ctx.session)return;
      if(!choice||ctx.workflow!==workflowId||ctx.userId!==userIdRef.current||ctx.operationEpoch!==inputOperationEpoch.current){fail("接続先が変わりました。もう一度ドラッグしてください。");return;}
      const source=nodesRef.current.find(n=>n.id===ctx.fromNodeId);
      const validChoice=connectionChoices(ctx.suggestMedia,catalog?.models??[]).find(c=>c.key===choice.key);
      if(!source||String(source.data.modelId??"")!==ctx.sourceModel||outputType(source,catalog?.models??[])!==ctx.suggestMedia||!validChoice||validChoice.modelId!==choice.modelId||validChoice.role!==choice.role){fail("接続の条件が変わりました。もう一度選んでください。");return;}
      const edge:Edge={id:`e-${newId()}`,source:source.id,target:node.id,sourceHandle:choice.wire,targetHandle:choice.role};
      const old=checkEdges(nodesRef.current,es,catalog?.models??[]),checks=checkEdges(ns,[...es,edge],catalog?.models??[]),result=checks.find(c=>c.edge.id===edge.id);
      if(!result?.valid||checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid))){fail(result?.reason??"接続の条件を確認してください。");return;}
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
      toast(STUDIO_UPLOAD_LIMIT_LABEL);
      pendingUploadNode.current = node.id;
      setTimeout(() => fileInput.current?.click(), 50);
    }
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
      if(fresh.id!==asset.id||fresh.kind!==asset.kind||!["image","video","audio"].includes(fresh.kind)||!fresh.url||!Number.isFinite(Date.parse(fresh.previewExpiresAt))||Date.parse(fresh.previewExpiresAt)<=Date.now()||(fresh.expiresAt!==null&&(!Number.isFinite(Date.parse(fresh.expiresAt))||Date.parse(fresh.expiresAt)<=Date.now())))throw new Error("ファイルが更新されました。一覧を再読み込みしてください。");
      const at=point?rf.screenToFlowPosition(point):rf.screenToFlowPosition({x:window.innerWidth/2,y:window.innerHeight/2});
      const node:Node={id:`n-${newId()}`,type:"studio",position:freeSpot(at,"upload",nodesRef.current),data:{label:(fresh.name.replace(/\.[^.]+$/,"")||fresh.name||kindLabel("upload")),kind:"upload",prompt:fresh.name,assetId:fresh.id,outputKind:fresh.kind,outputUrl:fresh.url,uploadResolved:true}};
      nodesRef.current=[...nodesRef.current,node];commit(nodesRef.current,edgesRef.current);
      if(window.matchMedia("(max-width:600px)").matches)setFilesOpen(false);
      requestAnimationFrame(()=>requestAnimationFrame(()=>{if(current())void fitClearingChrome(rf);}));
    }catch(error:any){if(token===reuseSequence.current&&current())toast(error.message??"ファイルを追加できません。",true);}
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

  const onPaneContextMenu = useCallback((e: MouseEvent | React.MouseEvent) => {
    e.preventDefault();
    const { x, y } = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    activeConnectionMenu.current=null;
    setCtx({ x: e.clientX, y: e.clientY, flowX: x, flowY: y });
  }, [rf]);

  const onUploadFile = async (file: File | undefined) => {
    const targetId = pendingUploadNode.current;
    const inputIntent = pendingInputUpload.current;
    pendingUploadNode.current = null; pendingInputUpload.current = null;
    if (!file || (!targetId && !inputIntent) || uploadBusyRef.current) return;
    if(inputIntent){
      if(file.size>STUDIO_UPLOAD_MAX_BYTES){toast("ファイルが大きすぎます。12 MiB以下のファイルを選んでください。",true);return;}
      if(!file.type.startsWith(inputIntent.media+"/")){toast("画像ファイルを選択してください。",true);return;}
      uploadBusyRef.current=true;
      setUploadStatus(s=>({...s,[inputIntent.target]:{busy:true}}));
      try{
        const {asset}=await studio.upload(file);
        if(!authReadyRef.current||publishOpenRef.current||inputIntent.operationEpoch!==inputOperationEpoch.current||inputIntent.userId!==userIdRef.current||inputIntent.workflow!==workflowId||inputIntent.epoch!==epoch.current)throw new Error("アップロード中に編集先が変わりました。保存済みファイルは未接続です。");
        const input=inputRole(inputIntent.target,inputIntent.role);
        if(!uploadInputEligible(inputIntent.target,inputIntent.role,inputIntent.media)||!input||!asset.id||!asset.url||asset.mimeType.split("/")[0]!==inputIntent.media)throw new Error("入力またはファイル種類が変わったため、保存済みファイルは未接続です。");
        const node:Node={id:`n-${newId()}`,type:"studio",position:freeSpot({x:input.target.position.x-460,y:input.target.position.y},"upload",nodesRef.current),data:{label:(asset.name.replace(/\.[^.]+$/,"")||asset.name||kindLabel("upload")),kind:"upload",prompt:asset.name,assetId:asset.id,outputKind:inputIntent.media,outputUrl:asset.url,uploadResolved:true}};
        const ns=[...nodesRef.current,node],edge:Edge={id:`e-${newId()}`,source:node.id,target:inputIntent.target,sourceHandle:inputIntent.media,targetHandle:inputIntent.role};
        const checks=checkEdges(ns,[...edgesRef.current,edge],catalog?.models??[]),old=checkEdges(nodesRef.current,edgesRef.current,catalog?.models??[]),result=checks.find(c=>c.edge.id===edge.id);
        if(!result?.valid||checks.some(c=>!c.valid&&old.some(o=>o.edge.id===c.edge.id&&o.valid)))throw new Error("入力の接続条件が変わったため、保存済みファイルは未接続です。");
        const committed=markSelfAndDownstreamStale(inputIntent.target,ns),es=[...edgesRef.current,result.edge];
        nodesRef.current=committed;edgesRef.current=es;commit(committed,es);
        setUploadStatus(s=>({...s,[inputIntent.target]:{busy:false}}));
        toast("アップロードして接続しました。");
      }catch(e:any){const error=e.message??"アップロードに失敗しました。";setUploadStatus(s=>({...s,[inputIntent.target]:{busy:false,error}}));toast(error,true)}finally{uploadBusyRef.current=false;}
      return;
    }
    if(!targetId)return;
    if (file.size > STUDIO_UPLOAD_MAX_BYTES) {
      const error = "ファイルが大きすぎます。12 MiB以下のファイルを選んでください。";
      setUploadStatus(s => ({...s,[targetId]:{busy:false,error}})); toast(error,true); return;
    }
    const uploadStart={workflow:workflowId,userId:userIdRef.current,epoch:epoch.current,operationEpoch:inputOperationEpoch.current,assetId:nodesRef.current.find(n=>n.id===targetId)?.data.assetId};
    uploadBusyRef.current = true;
    setUploadStatus(s => ({...s,[targetId]:{busy:true}}));
    try {
      const { asset } = await studio.upload(file);
      if(!authReadyRef.current||publishOpenRef.current||uploadStart.workflow!==workflowId||uploadStart.userId!==userIdRef.current||uploadStart.epoch!==epoch.current||uploadStart.operationEpoch!==inputOperationEpoch.current)throw new Error("アップロード中に編集先が変わりました。保存済みファイルは未接続です。");
      const currentUpload=nodesRef.current.find(n=>n.id===targetId);
      if(currentUpload?.data.assetId!==uploadStart.assetId||!asset.id||!asset.url||!["image","video","audio"].includes(asset.mimeType.split("/")[0]))throw new Error("ファイルまたは入力が変わりました。保存済みファイルは未接続です。");
      if (!nodesRef.current.some(n => n.id === targetId && n.data.kind === "upload")) {
        const error = "アップロード先が変更されたため、ファイルを接続できませんでした。保存済みファイルの確認が必要です。";
        setUploadStatus(s => ({...s,[targetId]:{busy:false,error}}));
        toast(error,true); return;
      }
      const next=nodesRef.current.map(n=>n.id===targetId?{...n,data:{...n.data,label:(asset.name.replace(/\.[^.]+$/,"")||asset.name||kindLabel("upload")),assetId:asset.id,outputUrl:asset.url,outputKind:asset.mimeType.split("/")[0],uploadResolved:true,prompt:asset.name}}:n);
      const marked=markDownstreamStale(targetId,next,edgesRef.current);
      nodesRef.current=marked;commit(marked,edgesRef.current);
      setUploadStatus(s => ({...s,[targetId]:{busy:false}}));
      toast("アップロードしました。");
    } catch (e: any) {
      const error = e.message ?? "アップロードに失敗しました";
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

  if (!workflow) return <div className="auth-wrap"><span className="muted">読み込み中…</span></div>;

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
    if(n.data.kind==="preview"&&n.data.modelId==="local/ffmpeg-compose")for(const c of incoming.filter(c=>c.valid&&c.edge.targetHandle==="clips")){const key=c.edge.sourceHandle==="audio"?COMPOSE_AUDIO_PORT:c.edge.sourceHandle==="video"?COMPOSE_VIDEO_PORT:null;if(key)counts[key]=(counts[key]??0)+1;}
    return {...n,data:{...n.data,quoteDisplayContext,modelPickerContext:JSON.stringify([userId,workflowId,inputOperationEpoch.current]),modelPickerDisabled:!authReady||publishOpen||uploadBusyRef.current||workflow.id!==workflowId,displayLabel:labels.get(n.id),uploadBusy:uploadStatus[n.id]?.busy??false,uploadError:uploadStatus[n.id]?.error,upstream:(n.data.upstream as UpstreamItem[]|undefined)?.map(u=>({...u,label:labels.get(u.id)??u.label})),portCaps:caps,portOutput:outputType(n,catalog?.models??[]),portCounts:counts,portBoundRoles:incoming.map(c=>c.edge.targetHandle).filter(Boolean),portErrors:nodePortErrors(n,edgeChecks,catalog?.models??[],nodes).map(reason=>reason==="接続元の出力が未確認です。生成またはアップロードを完了してください"?`${[...new Set(incoming.filter(c=>c.valid).map(c=>c.edge.source))].map(id=>nodes.find(x=>x.id===id)).filter(x=>x&&!usableMedia(x)&&!["text","llm"].includes(String(x.data.kind))).map(x=>labels.get(x!.id)??"接続元").join("・")||"接続元"}の出力が必要です。先に生成またはアップロードしてください。`:reason),
      connectionSources:nodes.filter(x=>x.id!==n.id).flatMap(x=>{const type=outputType(x,catalog?.models??[]);return type?[{id:x.id,label:labels.get(x.id)??kindLabel((x.data as FlowNodeData).kind),type,preview:String(x.data.prompt??x.data.outputText??"").replace(/\s+/g," ").trim().slice(0,48)}]:[];}),
      connectedText:incoming.filter(c=>c.edge.targetHandle==="prompt_context").map(c=>{const source=nodes.find(x=>x.id===c.edge.source);const plain=source?.data.kind==="text";const text=plain?String(source?.data.prompt??(source?.data.parameters as Record<string,unknown>|undefined)?.text??""):String(source?.data.outputText??"");return {edgeId:c.edge.id,label:labels.get(c.edge.source)??"テキスト",text:text.trim(),available:c.valid&&(plain||(source?.data.kind==="llm"&&(source.data.run as Run|undefined)?.status==="succeeded"&&!(source.data.run as Run|undefined)?.stale&&!source.data.stale&&!source.data.runReadError&&!!text.trim())),sourceId:c.edge.source};}),
      referenceInputs:incoming.map(c=>{const source=nodes.find(x=>x.id===c.edge.source);const type=source?outputType(source,catalog?.models??[]):null;return {edgeId:c.edge.id,sourceId:c.edge.source,role:c.edge.targetHandle??"",label:labels.get(c.edge.source)??"参照",mediaType:type,url:source&&usableMedia(source)&&typeof source.data.outputUrl==="string"?source.data.outputUrl:null,stale:source?.data.stale===true||(source?.data.run as Run|undefined)?.stale===true,valid:c.valid,reason:c.reason,...(source?.data.kind==="upload"&&source.data.prompt?{filename:String(source.data.prompt)}:{})};}),
      incomingConnections:incoming.map(c=>({id:c.edge.id,label:labels.get(c.edge.source)??"ノード",role:c.edge.targetHandle??"用途未設定",valid:c.valid,reason:c.reason})),
      invalidTargetHandles:[...new Set(incoming.filter(c=>!c.valid&&!caps?.inputs.some(r=>r.role===c.edge.targetHandle)).map(c=>c.edge.targetHandle??null))],
      invalidSourceHandles:[...new Set(edgeChecks.filter(c=>!c.valid&&c.edge.source===n.id&&c.edge.sourceHandle!==outputType(n,catalog?.models??[])).map(c=>c.edge.sourceHandle??null))]}};
  });
  const displayEdges=edgeChecks.map(c=>({...c.edge,targetHandle:c.valid&&c.edge.targetHandle==="clips"&&nodes.some(n=>n.id===c.edge.target&&n.data.kind==="preview"&&n.data.modelId==="local/ffmpeg-compose")?(c.edge.sourceHandle==="audio"?COMPOSE_AUDIO_PORT:c.edge.sourceHandle==="video"?COMPOSE_VIDEO_PORT:c.edge.targetHandle):c.edge.targetHandle,type:"connection",ariaLabel:`${labels.get(c.edge.source)??"接続元"}から${labels.get(c.edge.target)??"接続先"}の${roleLabel(c.edge.targetHandle??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, "入力")}への接続`,data:{...c.edge.data,invalid:!c.valid,description:`${labels.get(c.edge.source)??"接続元"}から${labels.get(c.edge.target)??"接続先"}の${roleLabel(c.edge.targetHandle??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, "入力")}への接続`},style:c.valid?{...c.edge.style,stroke:({image:"#80bce5",video:"#b69ae5",audio:"#ce93c9",text:"#9296a0"} as Record<string,string>)[String(c.edge.sourceHandle)]??"#9296a0",strokeWidth:2}:{stroke:"var(--red)",strokeWidth:2.5,strokeDasharray:"5 4"},label:c.valid?undefined:"要確認",labelStyle:c.valid?undefined:{fill:"var(--red)",fontSize:10},labelBgPadding:[3,2] as [number,number]}));

  return (
    <div className={`editor-root${filesOpen&&!publishOpen?" files-open":""}`}>
      <div className="editor-topbar">
        <div className="editor-group">
          <button className="icon-btn" onClick={() => navigate({ to: "/studio" })} title="戻る"><ArrowLeft size={16} /></button>
          <div className="editor-brand"><img src="/brand-mark.png" alt="" />AdSurf</div>
          <input className="editor-title" value={name} disabled={!authReady} onChange={(e) => saveName(e.target.value)} />
          <span className="save-state">{saveState === "saving" ? "保存中…" : saveState === "dirty" ? "未保存" : saveState === "error" ? "保存エラー" : "保存済み"}</span>
        </div>
        <div className="editor-group">
          <button className="btn btn-sm" disabled={!authReady} aria-label="ファイル" title="ファイル" aria-expanded={filesOpen} onClick={()=>setFilesOpen(v=>!v)}><Folder size={15}/></button>
          <ZoomMenu />
          <button className="icon-btn" onClick={undo} title="元に戻す"><Undo2 size={15} /></button>
          <button className="icon-btn" onClick={redo} title="やり直す"><Redo2 size={15} /></button>
          <button className="btn btn-sm btn-primary" disabled={!authReady} onClick={() => setPublishOpen(true)}><Share2 size={13} />公開・共有</button>
        </div>
      </div>
      <div className="canvas-files-row">
      <div className="canvas-wrap" onDragOver={event=>{if(event.dataTransfer.types.includes(FILE_LIBRARY_DRAG_TYPE)&&catalog?.files?.reuseEnabled){event.preventDefault();event.dataTransfer.dropEffect="copy";}}} onDrop={dropLibraryFile}>
        <ReactFlow
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          edgeTypes={connectionEdgeTypes}
          onBeforeDelete={async ({nodes:removedNodes,edges:removedEdges})=>{
            if(!authReadyRef.current||publishOpenRef.current||uploadBusyRef.current)return false;
            if(!removedNodes.length&&!removedEdges.length)return false;
            const ids=new Set(removedNodes.map(n=>n.id)),edgeIds=new Set(removedEdges.map(e=>e.id));
            let ns=nodesRef.current;
            for(const id of ids)ns=markDownstreamStale(id,ns,edgesRef.current);
            for(const e of edgesRef.current.filter(e=>edgeIds.has(e.id)))ns=markSelfAndDownstreamStale(e.target,ns);
            ns=ns.filter(n=>!ids.has(n.id));
            const es=edgesRef.current.filter(e=>!edgeIds.has(e.id)&&!ids.has(e.source)&&!ids.has(e.target));
            commit(ns,es);return false; // one graph/history transaction, not separate node/edge removals
          }}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          connectionLineStyle={{ strokeDasharray: "6 4", strokeWidth: 2 }}
          onMoveStart={() => { userMoved.current = true; }}
          onPaneContextMenu={onPaneContextMenu}
          onPaneClick={closeConnectionMenu}
          panOnDrag={mode === "pan" ? true : [1, 2]}
          selectionOnDrag={mode === "select"}
          onInit={(rfi) => { zoomBus.rf = rfi; }}
          proOptions={{ hideAttribution: true }}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--canvas-dot)" />
        </ReactFlow>
        <ZoomSync />

        {nodes.length === 0 && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", zIndex: 5 }}>
            <div className="empty-flow-start">
              <MessageSquarePlus size={18}/><span>最初のノードを追加して、制作を始める</span>
              <button className="btn btn-sm" onClick={() => addNode("upload")}>添付</button>
              <button className="empty-flow-add" aria-label="ノードを選ぶ" onClick={(e) => { const r=e.currentTarget.getBoundingClientRect();const p=rf.screenToFlowPosition({x:r.x,y:r.y});activeConnectionMenu.current=null;setCtx({x:r.x,y:r.y-340,flowX:p?.x??0,flowY:p?.y??0}); }}>＋</button>
            </div>
          </div>
        )}

        <CanvasToolbar mode={mode} onModeChange={setMode} onAddNode={kind=>addNode(kind)} availableKinds={palette} disabled={!authReady||publishOpen||workflow.id!==workflowId} />

        {ctx && (
          <>
            <button style={{ position: "fixed", inset: 0, zIndex: 39, background: "none", border: "none", cursor: "default" }} onClick={closeConnectionMenu} aria-hidden />
            <div className="ctx-menu" style={{ left: Math.max(8, Math.min(ctx.x, window.innerWidth - 336)), width: Math.min(328,window.innerWidth-16), maxHeight: Math.max(0,window.innerHeight-24-Math.max(8,Math.min(ctx.y,window.innerHeight-340))), overflowY:"auto", top: Math.max(8, Math.min(ctx.y, window.innerHeight - 340)) }}>
              <div className="ctx-title">{ctx.suggestMedia ? "次のノードを追加" : "ノードを追加"}</div>
              {ctx.suggestMedia ? <>
                {ctx.choiceKind&&<button className="ctx-item" onClick={()=>setCtx(current=>current&&current.session===ctx.session&&activeConnectionMenu.current===ctx.session&&usedConnectionMenu.current!==ctx.session?{...current,choiceKind:undefined}:current)}>‹ ノードの種類</button>}
                {ctx.choiceKind?typedChoices.filter(c=>c.kind===ctx.choiceKind).map(choice=>{const I=kindIcon(choice.kind);return <button key={choice.key} className="ctx-item" style={{whiteSpace:"normal",textAlign:"left"}} onClick={()=>addNode(choice.kind,{x:ctx.flowX,y:ctx.flowY},choice)}><I size={15}/>{choice.label}</button>}):[...new Set(typedChoices.map(c=>c.kind))].map(kind=>{const choices=typedChoices.filter(c=>c.kind===kind),I=kindIcon(kind),label=kind==="image"&&ctx.suggestMedia==="image"&&!ctx.toNodeId?"画像を編集":kindLabel(kind);return <button key={kind} className="ctx-item" onClick={()=>{if(choices.length===1)addNode(kind,{x:ctx.flowX,y:ctx.flowY},choices[0]);else setCtx(current=>current&&current.session===ctx.session&&activeConnectionMenu.current===ctx.session&&usedConnectionMenu.current!==ctx.session?{...current,choiceKind:kind}:current);}}><I size={15}/>{label}{choices.length>1?" ›":""}</button>})}
                {!typedChoices.length&&<div role="status" className="muted" style={{padding:12}}>この出力から作成できるノードはありません。既存ノードの入力へ接続してください。</div>}
              </> : palette.map(k=>{const I=kindIcon(k);return <button key={k} className="ctx-item" onClick={()=>addNode(k,{x:ctx.flowX,y:ctx.flowY})}><I size={15}/>{kindLabel(k)}</button>})}
            </div>
          </>
        )}

        {catalogErr && <div className="toast err" style={{ position: "absolute", top: 14, left: 14, zIndex: 50 }}>カタログを取得できません: {catalogErr}</div>}
      </div>

      {filesOpen&&<FilesSidebar key={JSON.stringify([userId,workflowId,inputOperationEpoch.current])} contextKey={JSON.stringify([userId,workflowId,inputOperationEpoch.current])} loadPage={loadFiles} active={authReady&&workflow.id===workflowId&&!publishOpen} onClose={()=>setFilesOpen(false)} reuseEnabled={catalog?.files?.reuseEnabled===true} generatedDropsEnabled={catalog?.files?.reuseEnabled===true} onSelect={asset=>void reuseFile(asset,JSON.stringify([userId,workflowId,inputOperationEpoch.current]))} onDragAsset={asset=>{draggedFile.current=asset?{asset,context:JSON.stringify([userId,workflowId,inputOperationEpoch.current])}:null;}} uploadDisabledReason="アップロードは現在停止中です。" />}
      </div>

      <input ref={fileInput} type="file" accept="image/*,video/*,audio/*" style={{ display: "none" }} onChange={(e) => { onUploadFile(e.target.files?.[0]); e.target.value = ""; }} />

      {draft && (
        <div className="card" style={{ position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)", zIndex: 45, display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px", maxWidth: 560, width: "min(560px, calc(100% - 28px))" }}>
          <span style={{ fontSize: 12, lineHeight: 1.6 }}>
            {workflow && draft.baseVersion === workflow.version
              ? `保存できなかった編集があります（${new Date(draft.savedAt).toLocaleString("ja-JP")}）。`
              : "保存できなかった編集がありますが、サーバー上に新しい変更があるため自動では復元できません。"}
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
            }}>下書きを保存（DL）</button>
          )}
          {workflow && draft.baseVersion !== workflow.version && (
            <button className="btn btn-sm btn-primary" onClick={async () => {
              try {
                const { workflow: created } = await studio.createWorkflow(`${draft.name || name}（復元）`, draft.graph);
                try { localStorage.removeItem(draft.key); } catch {}
                setDraft(null);
                toast("未保存の編集を新しいワークフローとして復元しました。");
                navigate({ to: "/studio/$workflowId", params: { workflowId: created.id } });
              } catch (e: any) {
                toast(e.message ?? "復元できませんでした", true);
              }
            }}>新規として復元</button>
          )}
          {workflow && draft.baseVersion === workflow.version && (
            <button className="btn btn-sm btn-primary" onClick={() => {
              const ns = draft.graph.nodes.map((n) => ({ ...n, type: "studio" })) as Node[];
              const es = draft.graph.edges.map((e) => ({ ...e })) as Edge[];
              setNodes(ns); setEdges(es);
              if (draft.name) setName(draft.name);
              pushHistory(ns, es);
              invalidateConfirm();
              scheduleSave(ns, es, draft.name);
              setDraft(null);
              try { localStorage.removeItem(draft.key); } catch {}
              toast("未保存の編集を復元しました。保存状態を確認してください。");
            }}>復元する</button>
          )}
          <button className="btn btn-sm" onClick={() => { setDraft(null); try { localStorage.removeItem(draft.key); } catch {} }}>破棄</button>
          </div>
        </div>
      )}

      {!authReady && (
        <div style={{ position: "absolute", inset: 0, zIndex: 70, display: "grid", placeItems: "center", background: "var(--canvas)" }}>
          <span className="muted">認証を確認しています…</span>
        </div>
      )}

      {confirm && (
        <div className="dialog-veil" onClick={() => setConfirm(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h2>実行の確認</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {confirm.items.map((it, i) => (
                <div key={it.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 13 }}>
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {i + 1}. {it.label}{it.snippet ? <span className="muted" style={{ fontSize: 11 }}> — {it.snippet}</span> : null}
                  </span>
                  <b>{it.exact ? "" : "約"}{it.credits} cr{it.exact ? "" : "（見積）"}</b>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--line)", paddingTop: 10, fontWeight: 700 }}>
              <span>合計</span><span>{confirm.items.some((i) => !i.exact) ? "約" : ""}{confirm.total} クレジット{confirm.items.some((i) => !i.exact) ? "（見積もり・実使用量で確定）" : ""}</span>
            </div>
            {[...new Set(confirm.items.map((i) => i.basis).filter((b): b is string => !!b))].map((b) => (
              // Known basis codes render as accurate Japanese; unknown codes get a safe generic
              // fallback - never the raw English code, never an upper-bound/guarantee claim.
              <p key={b} className="muted" style={{ fontSize: 11, margin: 0 }}>{
                b.startsWith("conservative_block_estimate")
                  ? "1,000文字単位で切り上げた参考見積もりです。実際の課金単位は未確認のため、確定した使用量で精算します。"
                  : b.startsWith("free_local_composition")
                    ? "ローカル合成のため、クレジットは発生しません。"
                    : "このクレジット表示は参考見積もりです。確定した使用量で精算します。"
              }</p>
            ))}
            <p className="muted" style={{ fontSize: 11, margin: 0 }}>失敗がサーバーで確定した場合は返却対象です。結果を確認できない場合は実使用量が発生することがあります。最終的な課金・返却は履歴と残高で確認してください。</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={() => setConfirm(null)}>キャンセル</button>
              <button className="btn btn-sm btn-primary" onClick={executeConfirmed}>実行する</button>
            </div>
          </div>
        </div>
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

function PublishDialog({ workflow, onClose, onFlush, runSerialized, onSaved }: { workflow: Workflow; onClose: () => void; onFlush: () => Promise<boolean>; runSerialized: <T>(fn: () => Promise<T>) => Promise<T>; onSaved: (w: Workflow) => void }) {
  const [visibility, setVisibility] = useState<"private" | "public">(workflow.visibility);
  const free = workflow.priceCredits === 0;
  // explicit public creator name; blank stays null (server must never fall back to the private account name)
  // API output key is creatorDisplayName (request key is displayName - verified in API v6 routes.ts)
  const [displayName, setDisplayName] = useState((workflow as Workflow & { creatorDisplayName?: string | null }).creatorDisplayName ?? "");
  const [busy, setBusy] = useState(false);
  const shareUrl = `${window.location.origin}/w/${workflow.id}`;

  const save = async () => {
    setBusy(true);
    try {
      // flush pending edits, then publish INSIDE the same serialized chain: an edit made while the
      // publish request is in flight queues behind it instead of racing it on a stale version
      if (!(await onFlush())) {
        toast("保存を完了できないため公開設定を変更できません。保存状態を確認してください。", true);
        setBusy(false);
        return;
      }
      const { workflow: w } = await runSerialized(() => studio.publishWorkflow(workflow.id, visibility, workflow.priceCredits, displayName.trim()));
      toast(visibility === "public" ? "公開しました。" : "非公開にしました。");
      onSaved(w);
    } catch (e: any) {
      toast(e.message ?? "公開設定を保存できませんでした", true);
      setBusy(false);
    }
  };

  return (
    <div className="dialog-veil" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>公開・共有</h2>
        <div className="seg">
          <button className={visibility === "private" ? "active" : ""} onClick={() => setVisibility("private")}>非公開</button>
          <button className={visibility === "public" ? "active" : ""} onClick={() => setVisibility("public")}>リンクで公開</button>
        </div>
        {visibility === "public" && (
          <>
            <div role="status" className="muted" style={{ fontSize: 12 }}>
              <p>{free ? "現在の設定: 無料" : "現在の設定: 有料（旧設定を保持）"}</p>
              <p>現金での販売設定は準備中です。価格や無料・有料の変更はまだできません。</p>
              <p>この保存では公開範囲と作者名のみを変更し、既存の販売設定は保持します。</p>
            </div>
            <label style={{ fontSize: 12, fontWeight: 600 }}>
              公開する作者名（任意）
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="未入力なら名前は公開されません" style={{ marginTop: 6 }} maxLength={60} />
            </label>
            <div>
              <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>共有リンク（未ログインにはぼかし表示{!free && "・購入前は内容を非表示"}）</div>
              <input className="input" readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
            </div>
          </>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className="btn btn-sm" onClick={onClose}>閉じる</button>
          <button className="btn btn-sm btn-primary" onClick={save} disabled={busy}>{busy ? "保存中…" : "保存"}</button>
        </div>
      </div>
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

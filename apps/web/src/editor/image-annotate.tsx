import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Canvas, FabricImage, IText, PencilBrush } from "fabric";
import { Check, LassoSelect, MousePointer2, Pen, RotateCcw, Scaling, Trash2, Type, X } from "lucide-react";
import { AnnotationHistory, TransparentAreaBrush } from "./transparent-area";
import { studio, StudioError, type Asset, type Run } from "../api";

// ANN (ADS-91; user 2026-11-09): draw/type annotation editor for canvas images.
// IPV (todo-01M71J8HN23VM274FQ641K28Y4; user 2026-11-09): entered explicitly
// from the read-only preview's edit button; Cancel returns to that preview.
// The source loads through the same-origin media proxy (signed storage URLs
// carry no CORS headers and would taint the canvas). Annotations are flattened
// client-side at the image's NATIVE pixel size (the canvas backing store is
// the source resolution; only the CSS display is scaled), and saving posts to
// the annotations route which records the result as a new version (a run for
// generated nodes, an asset for uploads). Retries are idempotent via saveToken.
export type AnnotateTarget = {
  url: string;
  label?: string;
  workflowId: string;
  nodeId: string;
  sourceAssetId: string;
  /** Currently displayed run for generated nodes; fenced server-side (409 on drift). */
  expectedRunId?: string;
  isUpload: boolean;
  context?: string;
};

export type AnnotateResult = { asset: Asset; run?: Run };

// Same-origin proxy URL for storage-signed media URLs. Matches the object-key
// shapes the proxy route authorizes (upload + generated namespaces), independent
// of the storage driver or hostname; anything unrecognized is kept as-is.
const PROXY_KEY =
  /^(studio-(?:uploads|publications)\/[A-Za-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9._-]*|studio\/[0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;

function canvasSafeUrl(url: string): string {
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin === window.location.origin) return url;
    const key = u.pathname.replace(/^\/+/, "");
    if (PROXY_KEY.test(key)) return `/api/studio/media/${key}`;
  } catch {
    /* keep original URL */
  }

  return url;
}

// Memory-bounded source policy: edit at native resolution up to the media
// pipeline's own cap (MEDIA_PROBE_LIMITS.maxDimension = 8192) and a 24 MP
// canvas backing budget (~96 MB RGBA); larger sources are refused with a
// clear message, never silently downscaled.
const MAX_SIDE = 8192;
const MAX_PIXELS = 24_000_000;
const MAX_DISPLAY = 880;
const COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#30a46c", "#0090ff", "#ffffff", "#111111"];

export function ImageAnnotator({
  target,
  onSaved,
  onClose,
}: {
  target: AnnotateTarget;
  onSaved: (result: AnnotateResult) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const areaOverlay = useRef<SVGSVGElement | null>(null);
  const canvasEl = useRef<HTMLCanvasElement | null>(null);
  const fabricRef = useRef<Canvas | null>(null);
  const displayScale = useRef(1); // css px per backing px
  const [tool, setTool] = useState<"pen" | "transparent" | "text" | "select" | "resize">("pen");
  const areaBrush = useRef<TransparentAreaBrush | null>(null);
  const history = useRef<AnnotationHistory | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const undoingRef = useRef(false);
  const [drawingArea, setDrawingArea] = useState(false);
  const [areaRejected, setAreaRejected] = useState(false);
  const [color, setColor] = useState(COLORS[0]);
  const [brushWidth, setBrushWidth] = useState(4); // in display px
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveErrorRef = useRef<string | null>(null);
  saveErrorRef.current = saveError;
  const savingRef = useRef(false);
  savingRef.current = saving;
  // One token per editor session: retries after an ambiguous failure return
  // the version the first attempt created instead of duplicating it.
  const saveToken = useRef(crypto.randomUUID());
  // RSZ (#87): the resizer only changes the EXPORT size. The backing store
  // and every annotation stay at native resolution (vector objects re-render
  // crisp on upscale); at save the canvas is exported with multiplier
  // targetW/backingW. Aspect stays locked to the source: one number in,
  // the other follows. Null = export at native size, exactly as before.
  const nativeSize = useRef<{ w: number; h: number } | null>(null);
  const [exportSize, setExportSize] = useState<{ w: number; h: number } | null>(null);
  const exportSizeRef = useRef(exportSize);
  exportSizeRef.current = exportSize;
  const [resizeW, setResizeW] = useState("");
  const [resizeH, setResizeH] = useState("");
  const toolRef = useRef(tool);
  const colorRef = useRef(color);
  const widthRef = useRef(brushWidth);
  toolRef.current = tool;
  colorRef.current = color;
  widthRef.current = brushWidth;

  useEffect(() => {
    let disposed = false;
    const canvas = new Canvas(canvasEl.current!, {
      selection: true,
      preserveObjectStacking: true,
      uniformScaling: false,
      enableRetinaScaling: false,
    });
    fabricRef.current = canvas;
    canvas.freeDrawingBrush = new PencilBrush(canvas);
    history.current = new AnnotationHistory(canvas, setCanUndo);
    areaBrush.current = new TransparentAreaBrush(
      canvas,
      () =>
        (canvas.upperCanvasEl.getBoundingClientRect().width / canvas.getWidth() || displayScale.current) *
        canvas.getZoom(),
      (drawing, rejected = false) => {
        setDrawingArea(drawing);
        setAreaRejected(rejected);
      },
      (points) => {
        const svg = areaOverlay.current;
        if (!svg) return;
        const host = svg.getBoundingClientRect(),
          image = canvas.upperCanvasEl.getBoundingClientRect();
        const scale = image.width / canvas.getWidth();
        const mapped = points.map((p) => ({
          x: image.left - host.left + p.x * scale,
          y: image.top - host.top + p.y * scale,
        }));
        svg.querySelector("polyline")?.setAttribute("points", mapped.map((p) => `${p.x},${p.y}`).join(" "));
        const start = svg.querySelector("circle");
        start?.setAttribute("visibility", mapped.length ? "visible" : "hidden");
        if (mapped.length) {
          start?.setAttribute("cx", String(mapped[0].x));
          start?.setAttribute("cy", String(mapped[0].y));
        }
      },
    );
    const overlay = areaOverlay.current!;
    let pointer: number | null = null;
    const claim = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const down = (e: PointerEvent) => {
      if (
        toolRef.current !== "transparent" ||
        savingRef.current ||
        undoingRef.current ||
        pointer !== null ||
        (e.pointerType === "mouse" && e.button !== 0)
      )
        return;
      claim(e);
      pointer = e.pointerId;
      overlay.setPointerCapture(e.pointerId);
      areaBrush.current?.onMouseDown(canvas.getScenePoint(e), { e });
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      claim(e);
      areaBrush.current?.onMouseMove(canvas.getScenePoint(e), { e });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      claim(e);
      areaBrush.current?.onMouseMove(canvas.getScenePoint(e), { e });
      areaBrush.current?.onMouseUp({ e });
      pointer = null;
      if (overlay.hasPointerCapture(e.pointerId)) overlay.releasePointerCapture(e.pointerId);
    };
    const cancelPointer = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      areaBrush.current?.cancel();
      pointer = null;
    };
    overlay.addEventListener("pointerdown", down);
    overlay.addEventListener("pointermove", move);
    overlay.addEventListener("pointerup", up);
    overlay.addEventListener("pointercancel", cancelPointer);
    overlay.addEventListener("lostpointercapture", cancelPointer);
    const capture = () => history.current?.capture();
    canvas.on("object:added", capture);
    canvas.on("object:removed", capture);
    canvas.on("object:modified", capture);
    canvas.on("text:editing:exited", capture);
    (async () => {
      try {
        const img = await FabricImage.fromURL(canvasSafeUrl(target.url));
        if (disposed) return;
        const w = img.width || 1,
          h = img.height || 1;
        if (Math.max(w, h) > MAX_SIDE || w * h > MAX_PIXELS) {
          setLoadError(t("画像が大きすぎます（8192px・2400万画素まで）。別のエディタで縮小してからお試しください。"));
          return;
        }

        // Backing store at native resolution; CSS display scaled to fit.
        // IPV: fit to the actual canvas wrap (near-full-page dialog), not a
        // fixed display cap, so the editing surface uses the available space.
        canvas.setDimensions({ width: w, height: h });
        const host = canvasEl.current?.closest(".ia-canvas-wrap");
        const availW = (host?.clientWidth || MAX_DISPLAY) - 4;
        const availH = (host?.clientHeight || window.innerHeight * 0.6) - 4;
        const fit = Math.min(1, availW / w, availH / h);
        displayScale.current = fit;
        canvas.setDimensions({ width: Math.round(w * fit), height: Math.round(h * fit) }, { cssOnly: true });
        // Fabric 7 anchors objects at their center by default; pin the source
        // image top-left to the canvas origin or only one quadrant of it lands
        // in the backing store (and in the saved export).
        img.set({ originX: "left", originY: "top", left: 0, top: 0 });
        canvas.backgroundImage = img;
        canvas.renderAll();
        nativeSize.current = { w, h };
        setResizeW(String(w));
        setResizeH(String(h));
        setReady(true);
      } catch {
        if (!disposed) setLoadError(t("画像を読み込めませんでした。再読み込みしてください。"));
      }
    })();
    // Tap-to-place text: the event fires for touch as well as mouse.
    canvas.on("mouse:down", (opt) => {
      if (toolRef.current !== "text" || savingRef.current || undoingRef.current) return;
      const p = opt.scenePoint;
      const text = new IText(t("テキスト"), {
        left: p.x,
        top: p.y,
        fill: colorRef.current,
        fontSize: Math.max(18, Math.round(canvas.getWidth() / 28)),
        fontFamily: "sans-serif",
      });
      canvas.add(text);
      canvas.setActiveObject(text);
      setTool("select");
      text.enterEditing();
      text.selectAll();
      canvas.renderAll();
    });
    const onKey = (e: KeyboardEvent) => {
      // The existing preview keeps this editor mounted but hidden. Its keys
      // must not consume preview Esc or alter hidden edits.
      if (!canvas.upperCanvasEl.getClientRects().length) return;
      if (e.key === "Escape" && toolRef.current === "transparent" && areaBrush.current?.drawing) {
        areaBrush.current?.cancel();
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if (savingRef.current || undoingRef.current) return; // edits during a save would not be in the export
      const active = canvas.getActiveObject() as { isEditing?: boolean } | null;
      if (active?.isEditing) return;
      history.current?.transaction(() => canvas.getActiveObjects().forEach((o) => canvas.remove(o)));
      canvas.discardActiveObject();
      canvas.renderAll();
    };
    const rotateToken = () => {
      if (saveErrorRef.current) {
        saveToken.current = crypto.randomUUID();
        saveErrorRef.current = null;
        setSaveError(null);
      }
    };
    canvas.on("object:added", rotateToken);
    canvas.on("object:modified", rotateToken);
    canvas.on("object:removed", rotateToken);
    canvas.on("text:changed", rotateToken);
    canvas.on("path:created", rotateToken);
    window.addEventListener("keydown", onKey, true);
    const cancelDraft = () => areaBrush.current?.cancel();
    canvas.upperCanvasEl.addEventListener("touchcancel", cancelDraft);
    canvas.upperCanvasEl.addEventListener("pointercancel", cancelDraft);
    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey, true);
      canvas.upperCanvasEl.removeEventListener("touchcancel", cancelDraft);
      canvas.upperCanvasEl.removeEventListener("pointercancel", cancelDraft);
      overlay.removeEventListener("pointerdown", down);
      overlay.removeEventListener("pointermove", move);
      overlay.removeEventListener("pointerup", up);
      overlay.removeEventListener("pointercancel", cancelPointer);
      overlay.removeEventListener("lostpointercapture", cancelPointer);
      areaBrush.current?.cancel();
      areaBrush.current = null;
      history.current?.dispose();
      history.current = null;
      canvas.dispose();
      fabricRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const canvas = fabricRef.current;
    if (!canvas) return;
    // Saving locks the canvas: edits made during the (possibly retried)
    // request would not be in the exported blob and would be lost on success.
    areaBrush.current?.cancel();
    const drawing = tool === "pen" || tool === "transparent";
    canvas.freeDrawingBrush = tool === "transparent" ? areaBrush.current! : new PencilBrush(canvas);
    canvas.isDrawingMode = tool === "pen" && !saving && !undoing;
    canvas.skipTargetFind = drawing || saving || undoing;
    canvas.selection = !saving && !undoing && !drawing;
    if (drawing) canvas.discardActiveObject();
    if (canvas.freeDrawingBrush) {
      canvas.freeDrawingBrush.color = color;
      canvas.freeDrawingBrush.width = Math.max(1, brushWidth / (displayScale.current || 1));
    }
  }, [tool, color, brushWidth, ready, saving, undoing]);

  const undo = async () => {
    const canvas = fabricRef.current;
    if (!canvas || savingRef.current || undoingRef.current) return;
    areaBrush.current?.cancel();
    const editing = canvas.getActiveObject() as { isEditing?: boolean; exitEditing?: () => void } | null;
    if (editing?.isEditing) editing.exitEditing?.();
    undoingRef.current = true;
    setUndoing(true);
    canvas.isDrawingMode = false;
    canvas.skipTargetFind = true;
    canvas.selection = false;
    try {
      await history.current?.undo();
    } finally {
      undoingRef.current = false;
      if (fabricRef.current === canvas) setUndoing(false);
    }
  };

  const applyResize = () => {
    const nat = nativeSize.current;
    if (!nat) return;
    const w = Math.round(Number(resizeW)),
      h = Math.round(Number(resizeH));
    if (
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w < 1 ||
      h < 1 ||
      w > MAX_SIDE ||
      h > MAX_SIDE ||
      w * h > MAX_PIXELS
    )
      return;
    // The export multiplies the native canvas uniformly (canvas
    // .toCanvasElement floors each side), so the chip shows the floored size
    // the PNG will actually get - what you see is what saves.
    const mult = w / nat.w;
    const size = { w: Math.floor(nat.w * mult), h: Math.floor(nat.h * mult) };
    // Applying the native size clears the pending resize instead of pinning
    // a no-op "new size" that matches the original.
    setExportSize(size.w === nat.w && size.h === nat.h ? null : size);
  };
  const resetResize = () => {
    const nat = nativeSize.current;
    setExportSize(null);
    if (nat) {
      setResizeW(String(nat.w));
      setResizeH(String(nat.h));
    }
  };
  // Aspect stays locked to the source: editing one side derives the other,
  // snapped to the size uniform scaling will actually export (floor), so the
  // inputs, the chip and the saved PNG always agree.
  const onResizeW = (v: string) => {
    setResizeW(v);
    const nat = nativeSize.current,
      w = Number(v);
    if (nat && Number.isFinite(w) && w > 0) setResizeH(String(Math.max(1, Math.floor((w * nat.h) / nat.w))));
  };
  const onResizeH = (v: string) => {
    const nat = nativeSize.current,
      h = Number(v);
    if (!nat || !Number.isFinite(h) || h <= 0) {
      setResizeH(v);
      return;
    }

    const w = Math.max(1, Math.floor((h * nat.w) / nat.h));
    setResizeW(String(w));
    setResizeH(String(Math.max(1, Math.floor((w * nat.h) / nat.w))));
  };
  const resizeWNum = Math.round(Number(resizeW)),
    resizeHNum = Math.round(Number(resizeH));
  const resizeValid =
    Number.isFinite(resizeWNum) &&
    Number.isFinite(resizeHNum) &&
    resizeWNum >= 1 &&
    resizeHNum >= 1 &&
    resizeWNum <= MAX_SIDE &&
    resizeHNum <= MAX_SIDE &&
    resizeWNum * resizeHNum <= MAX_PIXELS;
  // Apply only when applying would change something: the floored size the
  // inputs would export differs from the current state (the pending export
  // size, or the native size when none is pending). Typing back to the
  // applied or native size disables Apply instead of re-applying a no-op.
  // Which field is bad, for the error border: the field whose own value is
  // empty/out of range; both when only the combination breaks the pixel cap.
  const resizeWBad =
    resizeW.trim() === "" ||
    !Number.isFinite(resizeWNum) ||
    resizeWNum < 1 ||
    resizeWNum > MAX_SIDE ||
    (resizeValid === false &&
      resizeWNum >= 1 &&
      resizeWNum <= MAX_SIDE &&
      resizeHNum >= 1 &&
      resizeHNum <= MAX_SIDE &&
      resizeWNum * resizeHNum > MAX_PIXELS);
  const resizeHBad =
    resizeH.trim() === "" ||
    !Number.isFinite(resizeHNum) ||
    resizeHNum < 1 ||
    resizeHNum > MAX_SIDE ||
    (resizeValid === false &&
      resizeWNum >= 1 &&
      resizeWNum <= MAX_SIDE &&
      resizeHNum >= 1 &&
      resizeHNum <= MAX_SIDE &&
      resizeWNum * resizeHNum > MAX_PIXELS);
  const resizePending = (() => {
    const nat = nativeSize.current;
    if (!nat || !resizeValid) return false;
    const mult = resizeWNum / nat.w;
    const w = Math.floor(nat.w * mult),
      h = Math.floor(nat.h * mult);
    const cur = exportSize ?? nat;
    return w !== cur.w || h !== cur.h;
  })();

  const removeSelected = () => {
    const canvas = fabricRef.current;
    if (!canvas) return;
    history.current?.transaction(() => canvas.getActiveObjects().forEach((o) => canvas.remove(o)));
    canvas.discardActiveObject();
    canvas.renderAll();
  };

  const save = async () => {
    const canvas = fabricRef.current;
    if (!canvas || savingRef.current || undoingRef.current || drawingArea) return;
    savingRef.current = true; // synchronous: the state below lands a render later
    saveErrorRef.current = null; // synchronous: exitEditing can fire text:changed - a stale error here would rotate the token mid-retry
    setSaving(true);
    setSaveError(null);
    // Start from a stable canvas and engage the interaction lock NOW (the
    // effect below only maintains it across re-renders): commit in-progress
    // text editing into the export, drop the active selection, and stop
    // drawing / object targeting / group selection for the save window.
    const editing = canvas.getActiveObject() as { isEditing?: boolean; exitEditing?: () => void } | null;
    if (editing?.isEditing) editing.exitEditing?.();
    canvas.discardActiveObject();
    canvas.isDrawingMode = false;
    canvas.skipTargetFind = true;
    canvas.selection = false;
    canvas.renderAll();
    // Failure exits restore the current tool's modes synchronously; the
    // effect then keeps state consistent across the re-render.
    const unlock = () => {
      const drawing = toolRef.current === "pen" || toolRef.current === "transparent";
      canvas.isDrawingMode = toolRef.current === "pen";
      canvas.skipTargetFind = drawing;
      canvas.selection = !drawing;
    };
    try {
      // multiplier 1: export at the backing store's native source resolution.
      // RSZ: with a resize pending, export at multiplier targetW/backingW so
      // the saved PNG is the chosen size (background + annotations scale
      // together). Native toBlob avoids the dataURL string copy; a null blob
      // is how some devices (e.g. iOS canvas area caps) report they cannot
      // encode this size.
      const multiplier = exportSizeRef.current ? exportSizeRef.current.w / canvas.getWidth() : 1;
      const el = canvas.toCanvasElement(multiplier);
      const blob = await new Promise<Blob | null>((res) => el.toBlob(res, "image/png"));
      if (!blob || !blob.size) {
        setSaveError(t("このデバイスではこの画像サイズを編集できません。"));
        unlock();
        savingRef.current = false;
        setSaving(false);
        return;
      }

      if (blob.size > 30_000_000) {
        // server cap: ANN_MAX_BYTES, same as image uploads
        setSaveError(t("画像が大きすぎます（30MBまで）。別のエディタで縮小してからお試しください。"));
        unlock();
        savingRef.current = false;
        setSaving(false);
        return;
      }

      const fd = new FormData();
      fd.append("sourceAssetId", target.sourceAssetId);
      fd.append("saveToken", saveToken.current);
      if (target.expectedRunId) fd.append("expectedRunId", target.expectedRunId);
      fd.append("file", blob, "annotated.png");
      // A probe-busy 503 is transient and the save is idempotent under the
      // same token + bytes, so retry it in place: same FormData, no new
      // export, no new token. Rejected and all other errors never retry.
      // Closing the editor cancels waiting retries (fabricRef is nulled on
      // unmount), but a committed response is always delivered to onSaved:
      // the parent must record the new version even if this editor is gone.
      let result: AnnotateResult;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await studio.annotateNodeImage(target.workflowId, target.nodeId, fd);
          break;
        } catch (e) {
          if (e instanceof StudioError && e.status === 503 && e.code === "media_probe_unavailable" && attempt < 2) {
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            if (fabricRef.current !== canvas) return; // closed during backoff: cancel; the 503 committed nothing
            continue;
          }

          throw e;
        }
      }

      onSaved(result);
    } catch (e) {
      if (fabricRef.current !== canvas) return; // closed: no editor state to update
      // Server-localized StudioError messages only; raw browser/network errors
      // ("Failed to fetch" etc.) get the generic localized copy. A persistent
      // probe-unavailable gets an accurate actionable retry message; the
      // dialog stays open with edits intact and the manual re-save reuses the
      // same saveToken (idempotent server-side).
      setSaveError(
        e instanceof StudioError
          ? e.status === 503 && e.code === "media_probe_unavailable"
            ? t("画像を確認できませんでした。しばらく待ってからもう一度お試しください。")
            : e.message
          : t("注釈を保存できませんでした。時間をおいてお試しください。"),
      );
      unlock();
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="image-annotate">
      <div className="ia-toolbar nodrag">
        <button
          type="button"
          className={`icon-btn ia-tool${tool === "pen" ? " active" : ""}`}
          aria-label={t("ペン")}
          title={t("ペン")}
          onClick={() => setTool("pen")}
          disabled={saving || undoing}
        >
          <Pen size={15} />
        </button>
        <button
          type="button"
          className={`icon-btn ia-tool ia-area-tool${tool === "transparent" ? " active" : ""}`}
          aria-label={t("透明ペン")}
          aria-pressed={tool === "transparent"}
          title={t("透明ペン")}
          onClick={() => setTool("transparent")}
          disabled={saving || undoing}
        >
          <LassoSelect size={15} />
          <span>{tool === "transparent" ? t("透明ペン") : null}</span>
        </button>
        <button
          type="button"
          className={`icon-btn ia-tool${tool === "text" ? " active" : ""}`}
          aria-label={t("テキストを追加")}
          title={t("テキストを追加")}
          onClick={() => setTool("text")}
          disabled={saving || undoing}
        >
          <Type size={15} />
        </button>
        <button
          type="button"
          className={`icon-btn ia-tool${tool === "select" ? " active" : ""}`}
          aria-label={t("選択・移動")}
          title={t("選択・移動")}
          onClick={() => setTool("select")}
          disabled={saving || undoing}
        >
          <MousePointer2 size={15} />
        </button>
        <button
          type="button"
          className={`icon-btn ia-tool${tool === "resize" ? " active" : ""}${exportSize ? " ia-resize-set" : ""}`}
          aria-label={t("リサイズ")}
          aria-pressed={tool === "resize"}
          title={t("リサイズ")}
          onClick={() => setTool("resize")}
          disabled={saving || undoing}
        >
          <Scaling size={15} />
        </button>
        <span className="ia-sep" aria-hidden="true" />
        {tool !== "transparent" && tool !== "resize" ? (
          <>
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`ia-color${color === c ? " active" : ""}`}
                style={{ background: c }}
                aria-label={t("色を選択")}
                onClick={() => setColor(c)}
              />
            ))}
            <span className="ia-sep" aria-hidden="true" />
            <input
              className="ia-width"
              type="range"
              min={1}
              max={24}
              value={brushWidth}
              onChange={(e) => setBrushWidth(Number(e.target.value))}
              aria-label={t("ペンの太さ")}
              title={t("ペンの太さ")}
            />
            <span className="ia-sep" aria-hidden="true" />
          </>
        ) : null}
        <button
          type="button"
          className="icon-btn ia-tool"
          aria-label={t("元に戻す")}
          title={t("元に戻す")}
          onClick={undo}
          disabled={saving || undoing || !canUndo}
        >
          <RotateCcw size={15} />
        </button>
        <button
          type="button"
          className="icon-btn ia-tool"
          aria-label={t("選択を削除")}
          title={t("選択を削除")}
          onClick={removeSelected}
          disabled={saving || undoing}
        >
          <Trash2 size={15} />
        </button>
      </div>
      {tool === "resize" ? (
        <div className="ia-area-hint ia-resize-bar" role="group" aria-label={t("リサイズ")}>
          <span className="ia-resize-fields">
            <label className="ia-resize-field">
              {t("幅")}
              <input
                className={`ia-resize-input${resizeWBad ? " ia-resize-invalid" : ""}`}
                type="number"
                min={1}
                max={MAX_SIDE}
                step={1}
                value={resizeW}
                onChange={(e) => onResizeW(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && resizePending && !saving && !undoing) applyResize();
                }}
                disabled={saving || undoing}
                aria-label={t("幅")}
              />
            </label>
            <span aria-hidden="true">×</span>
            <label className="ia-resize-field">
              {t("高さ")}
              <input
                className={`ia-resize-input${resizeHBad ? " ia-resize-invalid" : ""}`}
                type="number"
                min={1}
                max={MAX_SIDE}
                step={1}
                value={resizeH}
                onChange={(e) => onResizeH(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && resizePending && !saving && !undoing) applyResize();
                }}
                disabled={saving || undoing}
                aria-label={t("高さ")}
              />
            </label>
            <span className="ia-resize-current">
              {t("元のサイズ {{size}} px", { size: `${nativeSize.current?.w ?? 0} × ${nativeSize.current?.h ?? 0}` })}
              {exportSize ? (
                <>
                  {" → "}
                  {t("新しいサイズ {{size}} px", { size: `${exportSize.w} × ${exportSize.h}` })}
                </>
              ) : null}
            </span>
            <span className="ia-resize-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={resetResize}
                disabled={saving || undoing || !exportSize}
              >
                {t("リセット")}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={applyResize}
                disabled={saving || undoing || !resizePending}
              >
                {t("適用")}
              </button>
            </span>
          </span>
          {!resizeValid ? (
            <span className="ia-resize-note" role="alert">
              {t("サイズは1〜8192pxの範囲で、約2,400万画素までです。")}
            </span>
          ) : (
            <span className="ia-resize-note">
              {t("縦横比は固定されます。幅か高さを変えると、もう一方も自動で変わります。")}
            </span>
          )}
          {exportSize ? (
            <span className="ia-resize-note">
              {t("プレビューは元のサイズのままです。保存すると新しいサイズで書き出されます。")}
            </span>
          ) : null}
        </div>
      ) : null}
      {tool === "transparent" ? (
        <div className="ia-area-hint" role="status" aria-live="polite">
          <span>
            {areaRejected
              ? t("始点まで戻って囲んでください。開いた線や小さすぎる範囲は変更されません。")
              : t("囲んで始点に戻ると、内側が透明になります。")}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving || undoing || !drawingArea}
            onClick={() => areaBrush.current?.cancel()}
          >
            {t("描画をキャンセル")}
          </button>
        </div>
      ) : null}
      <div className={`ia-canvas-wrap${tool === "transparent" ? " ia-area-mode" : ""}`}>
        {loadError ? (
          <p role="alert" className="err-line">
            {loadError}
          </p>
        ) : null}
        {!ready && !loadError ? (
          <div role="status" aria-live="polite" className="ia-loading">
            <span className="ia-loading-mark" aria-hidden="true" />
            <span>{t("読み込み中…")}</span>
          </div>
        ) : null}
        {/* Fabric moves the <canvas> into its own .canvas-container at init, so
            React must never reorder siblings against the canvas element itself
            (an inserted sibling referencing it throws insertBefore NotFoundError
            on the load-error path). The canvas lives alone inside this host;
            React only ever reorders the error/loading siblings against the
            host, which Fabric never touches. */}
        <div className="ia-canvas-host">
          <canvas ref={canvasEl} />
        </div>
        <svg ref={areaOverlay} className="ia-area-overlay" aria-hidden="true">
          <polyline fill="none" stroke="#d4ff3f" strokeWidth="2" strokeDasharray="5 4" />
          <circle r="6" fill="#111" stroke="#d4ff3f" strokeWidth="2" visibility="hidden" />
        </svg>
      </div>
      {saveError ? (
        <p role="alert" className="err-line ia-error">
          {saveError}
        </p>
      ) : null}
      <div className="ia-actions nodrag">
        <button type="button" className="btn btn-sm" onClick={onClose} disabled={saving || undoing}>
          <X size={14} />
          {t("キャンセル")}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={save}
          disabled={!ready || saving || undoing || drawingArea}
        >
          <Check size={14} />
          {saving ? t("保存中…") : t("新しいバージョンとして保存")}
        </button>
      </div>
    </div>
  );
}

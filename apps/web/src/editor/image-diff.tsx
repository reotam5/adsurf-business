import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
  type MouseEvent as RMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Diff, Layers, ArrowLeftRight, Minus, Plus } from "lucide-react";
import { useExpiryClock } from "./use-expiry-clock";
import { rasterUrlFor, useRasterInfos } from "./raster-meaning";
import { OptionMenu } from "./option-menu";
import "./image-diff.css";

// DIF: in-node image comparison panel for the "image-diff" utility node.
// Compares two of the node's wired image inputs two ways:
//  - overlay: red/cyan channel split computed on a canvas (identical pixels
//    render gray; A-only differences red, B-only differences cyan) - the
//    reference look the user sent
//  - slider: both images stacked with a draggable divider (A left, B right)
// Zoom/pan gestures mirror ZoomableImage (wheel about cursor, drag pan,
// pinch, double-click fit<->2.5x, and a button toolbar for touch/keyboard).
// The A/B/mode selection persists in node parameters (save/reload/undo like
// any other setting); zoom and divider position are transient view state.
// Everything is computed client-side from the already-authorized input URLs:
// no run, no quote, no provider or server call.

type DiffPortInput = {
  edgeId: string;
  sourceId: string;
  label: string;
  url: string | null;
  mediaUrl?: string | null;
  kind: string | null;
  expiresAt: string | null;
  available: boolean;
};

type Props = {
  inputs: DiffPortInput[]; // data.portInputs["compare_images"], edge order
  parameters: Record<string, unknown> | undefined; // persisted compareA/compareB/compareMode
  disabled: boolean;
  onPersist: (changes: Record<string, unknown>) => void; // wraps nodeCallbacks.onParamChange
};

type View = { k: number; x: number; y: number }; // k: multiple of the fit scale; x/y: px offset from center

type LoadState = "loading" | "ready" | "error";

const MAX_K = 8;
const DBLCLICK_K = 2.5;
const MAX_SIDE = 2048; // canvas work cap; phone GPUs stay safe
const DIVIDER_GRAB_PX = 16;

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("image load failed"));
    im.src = url;
  });

// Common comparison box: each image contain-fits centered into the largest
// natural frame, so a small image is never upscaled past its own pixels
// relative to the other - misalignment stays visible instead of hidden.
function composeBox(a: { w: number; h: number }, b: { w: number; h: number }): { w: number; h: number } {
  let w = Math.max(a.w, b.w),
    h = Math.max(a.h, b.h);
  const over = Math.max(w / MAX_SIDE, h / MAX_SIDE, 1);
  if (over > 1) {
    w = Math.round(w / over);
    h = Math.round(h / over);
  }

  return { w: Math.max(1, w), h: Math.max(1, h) };
}

export function ImageDiffPanel({ inputs, parameters, disabled, onPersist }: Props) {
  const { t } = useTranslation();
  // Canvas pixel access needs a same-origin source: the presigned url taints
  // canvases (bucket sends no CORS headers), the media proxy does not.
  const rasterOf = useRasterInfos(inputs.map((i) => ({ id: i.edgeId, url: i.mediaUrl })));
  const srcOf = (it: DiffPortInput) =>
    rasterOf.get(it.edgeId)?.meaning === "unverified"
      ? null
      : ((rasterOf.get(it.edgeId) ? rasterUrlFor(it.mediaUrl) : null) ?? it.mediaUrl ?? null);
  useExpiryClock(inputs.map((i) => i.expiresAt));
  const images = inputs.filter(
    (it) =>
      it.kind === "image" &&
      it.available &&
      !!srcOf(it) &&
      (!it.expiresAt || (Number.isFinite(Date.parse(it.expiresAt)) && Date.parse(it.expiresAt) > Date.now())),
  );
  // Once an implicit pair is shown, hold its edge identities too: an expiry or
  // disconnect must not silently promote the third image into the comparison.
  const defaults = useRef<{ a?: string; b?: string }>({});
  if (!defaults.current.a && images[0]) defaults.current.a = images[0].edgeId;
  if (!defaults.current.b) defaults.current.b = images.find((i) => i.edgeId !== defaults.current.a)?.edgeId;
  const idA = parameters?.compareA ?? defaults.current.a;
  const idB = parameters?.compareB ?? defaults.current.b;
  const selA = images.find((i) => i.edgeId === idA);
  const selB = images.find((i) => i.edgeId === idB && i.edgeId !== selA?.edgeId);
  const unavailableChoice = (!!idA && !selA) || (!!idB && !selB);
  const mode: "overlay" | "slider" = parameters?.compareMode === "slider" ? "slider" : "overlay";
  const ready = !!selA && !!selB;

  // ---- zoom/pan view (same math as ZoomableImage, over the composed box) ----
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [view, setView] = useState<View>({ k: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d0: number; v0: View; c0: { x: number; y: number } } | null>(null);
  const dividerDrag = useRef(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [divider, setDivider] = useState(0.5);
  const [dividing, setDividing] = useState(false);

  const fitScale = useCallback(() => {
    const wrap = stageRef.current;
    if (!wrap || !dims || !dims.w || !dims.h) return 1;
    const r = wrap.getBoundingClientRect();
    if (!r.width || !r.height) return 1;
    return Math.min(wrap.clientWidth / dims.w, wrap.clientHeight / dims.h);
  }, [dims]);

  const clamped = useCallback(
    (v: View): View => {
      const wrap = stageRef.current;
      if (!wrap || !dims || !dims.w) return { k: Math.min(Math.max(v.k, 1), MAX_K), x: 0, y: 0 };
      const s = fitScale() * v.k;
      const mx = Math.max(0, (dims.w * s - wrap.clientWidth) / 2);
      const my = Math.max(0, (dims.h * s - wrap.clientHeight) / 2);
      return {
        k: Math.min(Math.max(v.k, 1), MAX_K),
        x: Math.min(mx, Math.max(-mx, v.x)),
        y: Math.min(my, Math.max(-my, v.y)),
      };
    },
    [dims, fitScale],
  );

  const apply = useCallback((v: View) => setView(clamped(v)), [clamped]);

  const zoomAt = useCallback(
    (factor: number, px?: number, py?: number) => {
      const cur = viewRef.current;
      const cx = px ?? 0,
        cy = py ?? 0;
      const next = Math.min(Math.max(cur.k * factor, 1), MAX_K);
      const ratio = next / cur.k;
      apply({ k: next, x: cx - (cx - cur.x) * ratio, y: cy - (cy - cur.y) * ratio });
    },
    [apply],
  );

  const stagePoint = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    const scale = r.width / stageRef.current!.clientWidth || 1;
    return { x: (e.clientX - r.left - r.width / 2) / scale, y: (e.clientY - r.top - r.height / 2) / scale };
  };

  // Reset the view whenever the compared pair or the mode changes.
  const resetView = useCallback(() => setView({ k: 1, x: 0, y: 0 }), []);
  const urlA = selA ? srcOf(selA) : null;
  const urlB = selB ? srcOf(selB) : null;
  useEffect(() => {
    resetView();
    setDivider(0.5);
  }, [selA?.edgeId, selB?.edgeId, mode, resetView]);
  useEffect(() => {
    const wrap = stageRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => {
      if (viewRef.current.k === 1) resetView();
      else apply(viewRef.current);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [apply, resetView, ready]);

  // ---- overlay: red/cyan channel split on canvas ----
  useEffect(() => {
    if (mode !== "overlay" || !urlA || !urlB) return;
    let cancelled = false;
    setLoadState("loading");
    Promise.all([loadImage(urlA), loadImage(urlB)])
      .then(([a, b]) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) {
          setLoadState("error");
          return;
        }

        try {
          const box = composeBox({ w: a.naturalWidth, h: a.naturalHeight }, { w: b.naturalWidth, h: b.naturalHeight });
          const draw = (img: HTMLImageElement) => {
            const c = document.createElement("canvas");
            c.width = box.w;
            c.height = box.h;
            const ctx = c.getContext("2d", { willReadFrequently: true });
            if (!ctx) throw new Error("no 2d context");
            const s = Math.min(1, box.w / img.naturalWidth, box.h / img.naturalHeight);
            const w = img.naturalWidth * s,
              h = img.naturalHeight * s;
            ctx.drawImage(img, (box.w - w) / 2, (box.h - h) / 2, w, h);
            return ctx.getImageData(0, 0, box.w, box.h);
          };
          const da = draw(a),
            db = draw(b);
          const out = new ImageData(box.w, box.h);
          const pa = da.data,
            pb = db.data,
            po = out.data;
          for (let i = 0; i < po.length; i += 4) {
            po[i] = pa[i]; // R from A
            po[i + 1] = pb[i + 1]; // G from B
            po[i + 2] = pb[i + 2]; // B from B
            po[i + 3] = 255;
          }

          canvas.width = box.w;
          canvas.height = box.h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            setLoadState("error");
            return;
          }

          ctx.putImageData(out, 0, 0);
          setDims(box);
          setLoadState("ready");
        } catch {
          setLoadState("error");
        }
      })
      .catch(() => {
        if (!cancelled) setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [mode, urlA, urlB]);

  // ---- slider: composed box from both natural sizes ----
  // Dims are keyed by URL: replacing only one side must not wipe the kept
  // side's entry - its <img> element survives (same src, no new load event),
  // so a positional reset would hang the stage on 読み込み中 forever.
  const sliderDims = useRef<Record<string, { w: number; h: number }>>({});
  useEffect(() => {
    if (mode !== "slider" || !urlA || !urlB) return;
    const da = sliderDims.current[urlA],
      db = sliderDims.current[urlB];
    sliderDims.current = { ...(da ? { [urlA]: da } : {}), ...(db ? { [urlB]: db } : {}) };
    if (da && db) {
      setDims(composeBox(da, db));
      setLoadState("ready");
    } else setLoadState("loading");
  }, [mode, urlA, urlB]);
  const onSliderImgLoad = (which: "a" | "b") => (e: { currentTarget: HTMLImageElement }) => {
    const url = which === "a" ? urlA : urlB;
    if (!url) return;
    sliderDims.current[url] = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight };
    const da = urlA ? sliderDims.current[urlA] : undefined;
    const db = urlB ? sliderDims.current[urlB] : undefined;
    if (da && db) {
      setDims(composeBox(da, db));
      setLoadState("ready");
    }
  };

  // ---- gestures ----
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    stageRef.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      dividerDrag.current = false;
      const [a, b] = [...pointers.current.values()];
      const c = stagePoint({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      pinch.current = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, v0: viewRef.current, c0: c };
      return;
    }

    pinch.current = null;
    // Divider drag wins only when the press starts on the divider line itself;
    // anywhere else pans, so inspecting detail never fights the divider.
    if (mode === "slider" && dims) {
      const r = stageRef.current!.getBoundingClientRect();
      const s = fitScale() * viewRef.current.k;
      const scale = r.width / stageRef.current!.clientWidth || 1;
      const dividerX = r.left + r.width / 2 + (viewRef.current.x - (dims.w * s) / 2 + dims.w * s * divider) * scale;
      dividerDrag.current = Math.abs(e.clientX - dividerX) <= DIVIDER_GRAB_PX;
      if (dividerDrag.current) setDividing(true);
    }
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const c = stagePoint({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      const { d0, v0, c0 } = pinch.current;
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const next = Math.min(Math.max(v0.k * (d / d0), 1), MAX_K);
      const ratio = next / v0.k;
      apply({ k: next, x: c.x - (c0.x - v0.x) * ratio, y: c.y - (c0.y - v0.y) * ratio });
      return;
    }

    if (pointers.current.size !== 1) return;
    if (dividerDrag.current && dims) {
      const r = stageRef.current!.getBoundingClientRect();
      const s = fitScale() * viewRef.current.k;
      const scale = r.width / stageRef.current!.clientWidth || 1;
      const left = r.left + r.width / 2 + (viewRef.current.x - (dims.w * s) / 2) * scale;
      setDivider(Math.min(1, Math.max(0, (e.clientX - left) / (dims.w * s * scale))));
      return;
    }

    const cur = viewRef.current;
    const scale = stageRef.current!.getBoundingClientRect().width / stageRef.current!.clientWidth || 1;
    apply({ k: cur.k, x: cur.x + (e.clientX - prev.x) / scale, y: cur.y + (e.clientY - prev.y) / scale });
  };
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) {
      dividerDrag.current = false;
      setDividing(false);
    }

    if (stageRef.current?.hasPointerCapture(e.pointerId)) stageRef.current.releasePointerCapture(e.pointerId);
  };

  // Wheel zoom must be non-passive (React registers wheel as passive at the
  // root, where preventDefault throws).
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const scale = r.width / el.clientWidth || 1;
      zoomAtRef.current(
        Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)),
        (e.clientX - r.left - r.width / 2) / scale,
        (e.clientY - r.top - r.height / 2) / scale,
      );
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, [ready]);

  const onDoubleClick = (e: RMouseEvent<HTMLDivElement>) => {
    const p = stagePoint(e);
    if (viewRef.current.k > 1.01) apply({ k: 1, x: 0, y: 0 });
    else zoomAt(DBLCLICK_K / viewRef.current.k, p.x, p.y);
  };

  if (!ready) {
    return (
      <div className="diff-panel">
        <div className="diff-empty" role="status">
          <Diff size={17} aria-hidden="true" />
          <span>
            {t(
              unavailableChoice
                ? "選択した比較画像は利用できません。別の画像を選び直してください。"
                : "画像を2つ以上接続すると比較できます",
            )}
          </span>
          {unavailableChoice && (
            <button
              className="btn btn-sm nodrag nopan"
              disabled={disabled || images.length < 2}
              onClick={() => onPersist({ compareA: images[0]?.edgeId, compareB: images[1]?.edgeId })}
            >
              {t("利用できる画像から選び直す")}
            </button>
          )}
          {images.length === 1 && <span className="diff-empty-count">{t("あと1つ接続してください")}</span>}
        </div>
      </div>
    );
  }

  const pct = Math.round(view.k * fitScale() * 100);
  const s = fitScale() * view.k;
  const contentStyle =
    dims && loadState === "ready"
      ? {
          width: dims.w,
          height: dims.h,
          transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${s})`,
        }
      : { opacity: 0 as const };

  const pick = (key: "compareA" | "compareB") => (e: { target: { value: string } }) =>
    onPersist({ [key]: e.target.value || undefined });
  const swap = () => {
    if (disabled || !selA || !selB) return;
    onPersist({ compareA: selB.edgeId, compareB: selA.edgeId });
  };
  const setMode = (m: "overlay" | "slider") => {
    if (!disabled && m !== mode) onPersist({ compareMode: m === "overlay" ? undefined : m });
  };
  return (
    <div className="diff-panel">
      {/* Controls live OUTSIDE the stage: the stage captures pointerdown for
          pan/pinch/divider, which would swallow every button click. */}
      <div
        ref={stageRef}
        className={`diff-stage nodrag nopan nowheel${view.k > 1.01 ? " diff-pannable" : ""}${dividing ? " diff-dividing" : ""}`}
        style={dims ? { aspectRatio: `${dims.w} / ${dims.h}` } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        role="img"
        aria-label={t("{{a}}と{{b}}の比較", { a: selA.label, b: selB.label })}
      >
        <div className="diff-content" style={contentStyle}>
          {mode === "overlay" ? (
            <canvas ref={canvasRef} className="diff-canvas" aria-hidden="true" />
          ) : (
            <>
              <span className="diff-layer">
                <img
                  src={urlB!}
                  alt={selB.label}
                  draggable={false}
                  onLoad={onSliderImgLoad("b")}
                  onError={() => setLoadState("error")}
                />
              </span>
              <span className="diff-layer diff-layer-top" style={{ clipPath: `inset(0 ${(1 - divider) * 100}% 0 0)` }}>
                <img
                  src={urlA!}
                  alt={selA.label}
                  draggable={false}
                  onLoad={onSliderImgLoad("a")}
                  onError={() => setLoadState("error")}
                />
              </span>
              <span className="diff-divider" style={{ left: `${divider * 100}%` }} aria-hidden="true">
                <span className="diff-divider-grip">
                  <ArrowLeftRight size={10} />
                </span>
              </span>
            </>
          )}
        </div>
        {mode === "slider" && loadState === "ready" ? (
          <>
            <span className="diff-tag diff-tag-a" aria-hidden="true">
              A
            </span>
            <span className="diff-tag diff-tag-b" aria-hidden="true">
              B
            </span>
          </>
        ) : null}
        {loadState === "error" ? (
          <p role="alert" className="diff-error">
            {t("比較画像を読み込めませんでした。再読み込みしてください。")}
          </p>
        ) : loadState === "loading" ? (
          <div role="status" aria-live="polite" className="ia-loading diff-loading">
            <span className="ia-loading-mark" aria-hidden="true" />
            <span>{t("読み込み中…")}</span>
          </div>
        ) : null}
      </div>
      {[selA && { side: "A", it: selA }, selB && { side: "B", it: selB }].filter(Boolean).map((x: any) => {
        const info = rasterOf.get(x.it.edgeId);
        return info ? (
          <p key={x.side} className="diff-note">
            {`${x.side}: `}
            {info.meaning === "unverified"
              ? t("アニメーションの有無を確認できないため、この画像は比較できません。")
              : info.format === "SVG"
                ? t("SVG画像はラスター化して比較しています。")
                : info.meaning === "animation"
                  ? t("アニメーション画像は1コマ目で比較しています。")
                  : t("{{format}}画像は1コマ目で比較しています。アニメーションがある場合、動きは比較されません。", {
                      format: info.format,
                    })}
          </p>
        ) : null;
      })}
      <div className="diff-bar nodrag" role="toolbar" aria-label={t("画像比較")}>
        <div className="diff-sources">
          <OptionMenu
            touchOpenOnRelease
            title={mode === "overlay" ? t("画像A（赤）") : t("画像A（左）")}
            hideFieldLabel
            className="diff-pick"
            value={selA.edgeId}
            disabled={disabled}
            onChange={pick("compareA")}
          >
            {images.map((it) => (
              <option key={it.edgeId} value={it.edgeId} disabled={it.edgeId === selB?.edgeId}>
                {it.label}
              </option>
            ))}
          </OptionMenu>
          <button
            type="button"
            className="icon-btn diff-swap"
            aria-label={t("入れ替え")}
            title={t("入れ替え")}
            disabled={disabled}
            onClick={swap}
          >
            <ArrowLeftRight size={12} />
          </button>
          <OptionMenu
            touchOpenOnRelease
            title={mode === "overlay" ? t("画像B（シアン）") : t("画像B（右）")}
            hideFieldLabel
            className="diff-pick"
            value={selB.edgeId}
            disabled={disabled}
            onChange={pick("compareB")}
          >
            {images.map((it) => (
              <option key={it.edgeId} value={it.edgeId} disabled={it.edgeId === selA?.edgeId}>
                {it.label}
              </option>
            ))}
          </OptionMenu>
        </div>
        <span className="diff-seg" role="group" aria-label={t("表示方法")}>
          <button
            type="button"
            className={`diff-seg-btn${mode === "overlay" ? " is-active" : ""}`}
            aria-pressed={mode === "overlay"}
            title={t("重ね表示")}
            disabled={disabled}
            onClick={() => setMode("overlay")}
          >
            <Layers size={11} />
            {t("重ね")}
          </button>
          <button
            type="button"
            className={`diff-seg-btn${mode === "slider" ? " is-active" : ""}`}
            aria-pressed={mode === "slider"}
            title={t("スライダー")}
            disabled={disabled}
            onClick={() => setMode("slider")}
          >
            <Columns2 size={11} />
            {t("スライダー")}
          </button>
        </span>
        <span className="diff-zoom" role="group" aria-label={t("ズーム")}>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("縮小")}
            title={t("縮小")}
            disabled={loadState !== "ready" || view.k <= 1}
            onClick={() => zoomAt(1 / 1.4)}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="diff-pct"
            aria-label={t("全体を表示")}
            title={t("全体を表示")}
            disabled={loadState !== "ready"}
            onClick={() => apply({ k: 1, x: 0, y: 0 })}
          >
            {pct}%
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("拡大")}
            title={t("拡大")}
            disabled={loadState !== "ready" || view.k >= MAX_K}
            onClick={() => zoomAt(1.4)}
          >
            <Plus size={13} />
          </button>
        </span>
      </div>
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
  type MouseEvent as RMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Maximize, Minus, Plus } from "lucide-react";

// IPV (todo-01M71J8HN23VM274FQ641K28Y4; user phonemsg-01M71J8AMA7X2A12Y60N2TN7K4):
// generic read-only image stage with natural zoom + pan, used by the media
// preview before the user chooses the drawing tool. No model- or node-specific
// knowledge: any image URL can be inspected here.
//  - opens fit-to-view, centered
//  - wheel zooms about the cursor, drag pans, pinch zooms/pans (pointer events,
//    so mouse/touch/trackpad share one path), double-click toggles fit <-> 2.5x
//    about the click point
//  - zoom controls mirror the gestures for keyboard/touch-only users; the
//    percent label is the zoom relative to the image's real pixels
// Native browser behavior (right-click image menu, drag of the file out of the
// stage) is preserved: only pointer/wheel gestures are claimed.

type View = { k: number; x: number; y: number }; // k: multiple of the fit scale; x/y: px offset from center

const MAX_K = 8;
const DBLCLICK_K = 2.5;

export function ZoomableImage({ src, alt }: { src: string; alt: string }) {
  const { t } = useTranslation();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [view, setView] = useState<View>({ k: 1, x: 0, y: 0 });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d0: number; v0: View; c0: { x: number; y: number } } | null>(null);

  // fit scale: css px per image px so the whole image fits the stage
  const fitScale = useCallback(() => {
    const wrap = wrapRef.current,
      img = imgRef.current;
    if (!wrap || !img || !img.naturalWidth || !img.naturalHeight) return 1;
    const r = wrap.getBoundingClientRect();
    if (!r.width || !r.height) return 1;
    return Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
  }, []);

  // Keep pan inside sane bounds: a stage-filling image cannot be dragged past
  // the stage edges; a smaller-than-stage image stays centered.
  const clamped = useCallback(
    (v: View): View => {
      const wrap = wrapRef.current,
        img = imgRef.current;
      if (!wrap || !img || !img.naturalWidth) return { k: Math.min(Math.max(v.k, 1), MAX_K), x: 0, y: 0 };
      const r = wrap.getBoundingClientRect();
      const s = fitScale() * v.k;
      const mx = Math.max(0, (img.naturalWidth * s - r.width) / 2);
      const my = Math.max(0, (img.naturalHeight * s - r.height) / 2);
      return {
        k: Math.min(Math.max(v.k, 1), MAX_K),
        x: Math.min(mx, Math.max(-mx, v.x)),
        y: Math.min(my, Math.max(-my, v.y)),
      };
    },
    [fitScale],
  );

  const apply = useCallback((v: View) => setView(clamped(v)), [clamped]);

  // Zoom about a stage-relative point (cursor / pinch center): the image point
  // under it stays under it.
  const zoomAt = useCallback(
    (factor: number, px?: number, py?: number) => {
      const cur = viewRef.current;
      const cx = px ?? 0,
        cy = py ?? 0; // stage-center relative
      const next = Math.min(Math.max(cur.k * factor, 1), MAX_K);
      const ratio = next / cur.k;
      apply({ k: next, x: cx - (cx - cur.x) * ratio, y: cy - (cy - cur.y) * ratio });
    },
    [apply],
  );

  const stagePoint = (e: { clientX: number; clientY: number }) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  // Reset to fit when the image changes, and re-fit on stage resize while the
  // user has not zoomed (k=1), so rotating a phone or resizing the window
  // keeps the whole image in view.
  useEffect(() => {
    setLoaded(false);
    setError(false);
    setView({ k: 1, x: 0, y: 0 });
  }, [src]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => {
      if (viewRef.current.k === 1) setView({ k: 1, x: 0, y: 0 });
      else apply(viewRef.current);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [apply]);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    wrapRef.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const c = stagePoint({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
      pinch.current = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, v0: viewRef.current, c0: c };
    } else {
      pinch.current = null;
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

    if (pointers.current.size === 1) {
      const cur = viewRef.current;
      apply({ k: cur.k, x: cur.x + (e.clientX - prev.x), y: cur.y + (e.clientY - prev.y) });
    }
  };
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (wrapRef.current?.hasPointerCapture(e.pointerId)) wrapRef.current.releasePointerCapture(e.pointerId);
  };

  // Wheel zoom must be non-passive (React registers wheel as passive at the
  // root, where preventDefault throws): claim the gesture so the page behind
  // the modal never scrolls or pinch-zooms while inspecting an image.
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAtRef.current(
        Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)),
        e.clientX - r.left - r.width / 2,
        e.clientY - r.top - r.height / 2,
      );
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  const onDoubleClick = (e: RMouseEvent<HTMLDivElement>) => {
    const p = stagePoint(e);
    if (viewRef.current.k > 1.01) apply({ k: 1, x: 0, y: 0 });
    else zoomAt(DBLCLICK_K / viewRef.current.k, p.x, p.y);
  };

  const pct = Math.round(view.k * fitScale() * 100);
  const s = fitScale() * view.k;

  return (
    <div className="zi-stage">
      <div
        ref={wrapRef}
        className={`zi-viewport${view.k > 1.01 ? " zi-pannable" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        <img
          ref={imgRef}
          className="zi-img"
          src={src}
          alt={alt}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setError(true)}
          style={
            loaded
              ? { transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${s})` }
              : { opacity: 0 }
          }
        />
        {error ? (
          <p role="alert" className="zi-error">
            {t("画像を読み込めませんでした。再読み込みしてください。")}
          </p>
        ) : !loaded ? (
          <div role="status" aria-live="polite" className="ia-loading zi-loading">
            <span className="ia-loading-mark" aria-hidden="true" />
            <span>{t("読み込み中…")}</span>
          </div>
        ) : null}
      </div>
      <div className="zi-controls nodrag" role="toolbar" aria-label={t("ズーム")}>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("縮小")}
          title={t("縮小")}
          disabled={!loaded || view.k <= 1}
          onClick={() => zoomAt(1 / 1.4)}
        >
          <Minus size={15} />
        </button>
        <button
          type="button"
          className="zi-pct"
          aria-label={t("全体を表示")}
          title={t("全体を表示")}
          onClick={() => apply({ k: 1, x: 0, y: 0 })}
        >
          {pct}%
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("拡大")}
          title={t("拡大")}
          disabled={!loaded || view.k >= MAX_K}
          onClick={() => zoomAt(1.4)}
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("全体を表示")}
          title={t("全体を表示")}
          disabled={!loaded || (view.k <= 1.01 && view.x === 0 && view.y === 0)}
          onClick={() => apply({ k: 1, x: 0, y: 0 })}
        >
          <Maximize size={15} />
        </button>
      </div>
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useViewport } from "@xyflow/react";

// Shared anchored canvas popup (FOC2, user phonemsg-01M6W5A0YRD6VJF7J9RDFGEN4B): ONE
// implementation of the backdrop + open/close + placement policy for popups anchored
// to a canvas control. Used by the model picker and the node settings panel.
//  - the shared blurred veil (.popup-veil--panel) renders under the panel
//  - the panel portals to <body>, escaping React Flow's transformed stacking
//    context, so it stays sharp above the veil (z-index inside the canvas cannot)
//  - placement fits the viewport: flips above the anchor when space below is short,
//    clamps to margins, caps height and scrolls
//  - Esc closes (document level, for when focus never entered the panel) and
//    outside pointerdown closes; onClose(restoreFocus) lets callers return focus
//    only for keyboard dismissal. No autofocus: callers manage focus explicitly.
export function AnchoredPanel({ open, anchor, onClose, label, className = "", width = 300, maxHeightCap = 340, children, onKeyDown }: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  onClose: (restoreFocus: boolean) => void;
  label: string;
  className?: string;
  width?: number;
  maxHeightCap?: number;
  children: ReactNode;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { x: viewportX, y: viewportY, zoom: viewportZoom } = useViewport();
  const [bounds, setBounds] = useState({ left: 0, top: 0, width: 300, maxHeight: 300 });
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect(); if (!rect) return;
      const margin = 12, gap = 6, w = Math.min(width, window.innerWidth - margin * 2);
      const above = rect.top - margin - gap, below = window.innerHeight - rect.bottom - margin - gap;
      const up = above >= Math.min(maxHeightCap, below);
      const maxHeight = Math.max(0, Math.min(maxHeightCap, up ? above : below));
      const height = Math.min(panel.current?.scrollHeight ?? width, maxHeight);
      setBounds({ left: Math.max(margin, Math.min(rect.left, window.innerWidth - margin - w)), top: up ? rect.top - gap - height : rect.bottom + gap, width: w, maxHeight });
    };
    place(); const observer = new ResizeObserver(place); if (panel.current) observer.observe(panel.current);
    window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, width, maxHeightCap, viewportX, viewportY, viewportZoom]);
  useEffect(() => {
    if (!open) return;
    // Nested Radix menus portal to body (outside this panel's box): their content and
    // their veil must not count as "outside", or opening a dropdown would close the panel.
    const outside = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (el?.closest?.(".option-menu,.actb-menu,.popup-veil--menu,[role='menu'],[role='listbox']")) return;
      if (!panel.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  // Nested Radix menus need the capture-phase flag: an Esc whose target sits inside
  // an open listbox/menu belongs to that inner layer, not to this panel.
  const nestedEscape = useRef(false);
  useEffect(() => {
    if (!open) return;
    const capture = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { nestedEscape.current = !!(e.target as Element)?.closest?.('[role="listbox"],[role="menu"]'); setTimeout(() => { nestedEscape.current = false; }, 0); } };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !nestedEscape.current) { e.preventDefault(); onClose(true); } };
    document.addEventListener("keydown", capture, true);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("keydown", capture, true); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!open) return null;
  return <>
    {createPortal(<div className="popup-veil popup-veil--panel" aria-hidden="true" />, document.body)}
    {createPortal(<div ref={panel} role="dialog" aria-modal="false" aria-label={label} className={`anchored-panel nodrag nopan nowheel ${className}`} style={{ position: "fixed", ...bounds }} onKeyDown={onKeyDown} onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>{children}</div>, document.body)}
  </>;
}

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Shared canvas popup shell (FOC2, user phonemsg-01M6W5A0YRD6VJF7J9RDFGEN4B): every
// modal canvas popup goes through this one component so the behavior is maintained
// once instead of patched per popup:
//  - the shared blurred veil (.dialog-veil shares its backdrop treatment with the
//    NodePanel picker veil via the shared --popup-veil-* vars in style.css)
//  - Esc and veil-click dismiss
//  - on open, focus moves to the dialog container - never into a text field - and
//    returns to the previously focused control on close; Tab wraps inside
// Anchored panels (model picker, node settings) share the same policies through
// NodePanel; transient menus (parameter selects, add-node) keep native menu
// semantics and no veil, which is the distinction that matters for those types.
// PRC (todo-01M6Z9SMRMQK9HWQ60ZWC23W5P; user phonemsg-01M6Z9SBBVBB1H8M5DMSB7RRK5):
// this shell portals to document.body, but React still bubbles synthetic events
// through the component tree, so a right-click inside a popup reached the pane's
// onPaneContextMenu and opened the canvas menu instead of the native one.
// Stop only propagation - default is untouched, so the native context menu
// (e.g. the image menu in the media preview) keeps working.
export function VeilDialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => { restore?.focus(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "Tab") {
      const items = [...(box.current?.querySelectorAll<HTMLElement>("input,button:not(:disabled),select,textarea,a[href]") ?? [])];
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      if (e.shiftKey && e.target === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && e.target === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return createPortal(
    <div className="dialog-veil" onClick={onClose} onContextMenu={(e) => e.stopPropagation()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="dialog" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()} onKeyDown={onKey}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

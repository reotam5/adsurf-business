import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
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
export function VeilDialog({
  label,
  onClose,
  children,
  accountLayout = false,
  restoreFocusRef,
  fallbackFocusRef,
  finalFallbackFocusRef,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  accountLayout?: boolean;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  finalFallbackFocusRef?: RefObject<HTMLElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accountLayout) return;
    // Only account confirmations opt into page-scroll locking and visual-viewport sizing.
    const prior = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const viewport = window.visualViewport;
    const sync = () => {
      const el = veil.current;
      if (!el) return;
      el.style.setProperty("--acct-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
      el.style.setProperty("--acct-viewport-top", `${viewport?.offsetTop ?? 0}px`);
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    return () => {
      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      document.body.style.overflow = prior;
    };
  }, [accountLayout]);
  useEffect(() => {
    const restore =
      restoreFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (accountLayout) box.current?.focus({ preventScroll: true });
    else box.current?.focus();
    return () => {
      if (accountLayout) {
        const status = fallbackFocusRef?.current;
        const target = restore?.isConnected ? restore : status?.isConnected ? status : finalFallbackFocusRef?.current;
        if (target?.isConnected) target.focus({ preventScroll: true });
      } else restore?.focus();
    };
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
      const items = [
        ...(box.current?.querySelectorAll<HTMLElement>("input,button:not(:disabled),select,textarea,a[href]") ?? []),
      ];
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
    <div
      ref={veil}
      className={accountLayout ? "dialog-veil acct-modal-veil" : "dialog-veil"}
      onClick={onClose}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

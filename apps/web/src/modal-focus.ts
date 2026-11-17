import { useEffect, useRef, type RefObject } from "react";

// Shared billing-dialog keyboard behavior (keyboard access, one cohesive flow):
// - initial focus lands on the dialog's first focusable control (the close button,
//   matching the existing embedded-checkout modal pattern);
// - Tab/Shift+Tab are contained within the dialog while `contain()` holds (a caller
//   hosting a cross-origin payment iframe disables containment while that frame is
//   open: its key events do not reach this document, so trapping then would break the
//   payment form's own keyboard flow);
// - Escape routes to the caller's close, preserving its semantics (quote abandon,
//   async close), never a bare dismiss;
// - focus returns to the opening element on unmount only, and only when it is still
//   connected - re-renders never steal focus.
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Shared restore for callers that capture an explicit invoker (the billing buy() flow
// steals focus before the modal mounts: setBusy disables the invoking CTA while it still
// holds focus, dropping it to BODY). Restores only to a still-connected, not-disabled
// element; a gone or disabled opener is a safe no-op - no exception, no invented target.
export function restoreFocusTo(opener: HTMLElement | null | undefined) {
  if (opener?.isConnected && !(opener as { disabled?: boolean }).disabled) opener.focus();
}

export function useModalKeyboard(
  containerRef: RefObject<HTMLElement | null>,
  close: () => void,
  contain: () => boolean = () => true,
) {
  const closeRef = useRef(close);
  closeRef.current = close;
  const containRef = useRef(contain);
  containRef.current = contain;
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;
    const focusables = () =>
      container
        ? Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
            (el) => el.getClientRects().length > 0,
          )
        : [];
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !containRef.current()) return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const idx = items.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey) {
        if (idx <= 0) {
          e.preventDefault();
          items[items.length - 1].focus();
        }
      } else if (idx === -1 || idx === items.length - 1) {
        e.preventDefault();
        items[0].focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
    // Mount-only by design: focus capture/return and the listener must not re-run on
    // re-renders; close/contain are read through refs so semantics stay current.
  }, []);
}

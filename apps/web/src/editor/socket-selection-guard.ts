import { useEffect } from "react";

// Socket drags are connection gestures, not text-selection gestures. Safari can
// start document selection on the handle's mousedown while XYFlow also starts
// the connection. Do not stop propagation: XYFlow still owns the connection.
export function useSocketSelectionGuard() {
  useEffect(() => {
    // Hand ownership from the narrow production bridge to the canonical hook.
    (window as Window & { __adsurfSocketSelectionGuardCleanup?: () => void }).__adsurfSocketSelectionGuardCleanup?.();
    let canvas: HTMLElement | null = null;
    const preventSelection = (event: Event) => event.preventDefault();
    const finish = () => {
      canvas?.classList.remove("is-socket-dragging");
      canvas = null;
      document.removeEventListener("selectstart", preventSelection, true);
    };
    const begin = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      if (event.target.closest(".port-inputs-preview,.port-inputs-bridge")) return;
      const handle = event.target.closest(".react-flow__handle");
      const owner = handle?.closest<HTMLElement>(".canvas-wrap");
      if (!owner) return;
      finish();
      // Cancel only the native selection default, never XYFlow's event path.
      event.preventDefault();
      document.getSelection()?.removeAllRanges();
      canvas = owner;
      canvas.classList.add("is-socket-dragging");
      document.addEventListener("selectstart", preventSelection, true);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    const visibility = () => {
      if (document.hidden) finish();
    };
    document.addEventListener("mousedown", begin, true);
    document.addEventListener("mouseup", finish, true);
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", finish, true);
    document.addEventListener("dragend", finish, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", finish);
    return () => {
      finish();
      document.removeEventListener("mousedown", begin, true);
      document.removeEventListener("mouseup", finish, true);
      document.removeEventListener("pointerup", finish, true);
      document.removeEventListener("pointercancel", finish, true);
      document.removeEventListener("dragend", finish, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", finish);
    };
  }, []);
}

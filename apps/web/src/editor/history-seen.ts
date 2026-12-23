import { useEffect, useRef, useState } from "react";

type Receipts = { baseline: string[]; seen: string[]; initialized: boolean };

const memory = new Map<string, Receipts>();
const EVENT = "bch-history-seen";

export function historySeenKey(context: string | undefined, nodeId: string): string | null {
  try {
    const p = JSON.parse(context ?? "");
    return Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string"
      ? `bch-seen-v1:${JSON.stringify([p[0], p[1], nodeId])}`
      : null;
  } catch {
    return null;
  }
}

export function readHistorySeen(key: string | null): Receipts {
  if (!key) return { baseline: [], seen: [], initialized: false };
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null");
    if (raw && Array.isArray(raw.baseline) && Array.isArray(raw.seen) && typeof raw.initialized === "boolean")
      return {
        baseline: raw.baseline.filter((x: unknown) => typeof x === "string"),
        seen: raw.seen.filter((x: unknown) => typeof x === "string"),
        initialized: raw.initialized,
      };
  } catch {
    /* Storage may be disabled. Session fallback remains owner-scoped. */
  }

  return memory.get(key) ?? { baseline: [], seen: [], initialized: false };
}

function save(key: string, state: Receipts) {
  memory.set(key, state);
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* Session only. */
  }

  window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
}

export function initializeHistorySeen(key: string | null, historicalIds: string[]) {
  if (!key) return;
  const state = readHistorySeen(key);
  if (!state.initialized) save(key, { ...state, initialized: true, baseline: [...new Set(historicalIds)] });
}

export function markHistorySeen(key: string | null, runId: string) {
  if (!key) return;
  const state = readHistorySeen(key);
  if (!state.seen.includes(runId)) save(key, { ...state, seen: [...state.seen, runId] });
}

export function useHistorySeen(key: string | null) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = (e: Event) => {
      if (e instanceof StorageEvent ? e.key === key : (e as CustomEvent).detail === key) refresh((n) => n + 1);
    };
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, [key]);
  // Read with current owner synchronously. Never show previous owner's markers.
  return readHistorySeen(key);
}

// Called only after actual rendered media readiness. Offscreen nodes and hidden
// documents cannot clear New, even if the network/preloader completed.
export function useVisibleHistoryReceipt(key: string | null, runId: string | null, ready: boolean) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = element.current;
    if (!el || !key || !runId || !ready) return;
    let intersecting = false;
    let frame = 0;
    const record = () => {
      if (
        !intersecting ||
        document.visibilityState !== "visible" ||
        !el.isConnected ||
        el.querySelector(".bch-media-loading,.bch-media-error,.gso,.vid-error")
      )
        return;
      for (let p: HTMLElement | null = el; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return;
      }

      const b = el.getBoundingClientRect();
      const left = Math.max(0, b.left),
        right = Math.min(innerWidth, b.right),
        top = Math.max(0, b.top),
        bottom = Math.min(innerHeight, b.bottom);
      if (right <= left || bottom <= top) return;
      // Intersection alone cannot see an opaque modal covering the node.
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (hit && (hit === el || el.contains(hit))) markHistorySeen(key, runId);
    };
    const afterPaint = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(record);
    };
    const observer = new IntersectionObserver((entries) => {
      intersecting = entries.some(
        (e) => e.isIntersecting && e.intersectionRect.width > 0 && e.intersectionRect.height > 0,
      );
      afterPaint();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", afterPaint);
    document.addEventListener("pointerup", afterPaint);
    document.addEventListener("keyup", afterPaint);
    window.addEventListener("focus", afterPaint);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", afterPaint);
      document.removeEventListener("pointerup", afterPaint);
      document.removeEventListener("keyup", afterPaint);
      window.removeEventListener("focus", afterPaint);
    };
  }, [key, runId, ready]);
  return element;
}

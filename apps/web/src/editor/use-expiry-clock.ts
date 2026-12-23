import { useEffect, useState } from "react";

/** Re-render at the next asset expiry, without polling or mutating saved graph
 * state. Long deadlines are bounded to the browser timer limit; focus/visibility
 * rechecks cover suspended tabs. Callers still resolve availability from now. */
export function useExpiryClock(expiries: readonly (string | null | undefined)[]): number {
  const [clock, setClock] = useState(0);
  const future = expiries.map((v) => (v ? Date.parse(v) : NaN)).filter((v) => Number.isFinite(v) && v > Date.now());
  const next = future.length ? Math.min(...future) : null;
  useEffect(() => {
    if (next === null) return;
    const tick = () => setClock((v) => v + 1);
    const timer = setTimeout(tick, Math.min(2_147_483_647, Math.max(1, next - Date.now() + 1)));
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [next, clock]);
  return clock;
}

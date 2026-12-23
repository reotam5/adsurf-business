import { useLayoutEffect, useRef, type RefObject } from "react";

export type PortRect = { left: number; top: number; right: number; bottom: number };

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

const intersects = (a: PortRect, b: PortRect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Screen-space geometry only. Subtract fixed chrome rather than raising the
 * node above it. A constrained panel owns its one scroll region. */
export function placePortInputs(
  anchor: PortRect,
  width: number,
  height: number,
  safe: PortRect,
  obstacles: PortRect[],
  gap: number,
) {
  let regions = [safe];
  for (const obstacle of obstacles) {
    regions = regions.flatMap((r) => {
      if (!intersects(r, obstacle)) return [r];
      const cut = {
        left: Math.max(r.left, obstacle.left),
        top: Math.max(r.top, obstacle.top),
        right: Math.min(r.right, obstacle.right),
        bottom: Math.min(r.bottom, obstacle.bottom),
      };
      return [
        { ...r, bottom: cut.top },
        { ...r, top: cut.bottom },
        { ...r, right: cut.left },
        { ...r, left: cut.right },
      ].filter((q) => q.right > q.left && q.bottom > q.top);
    });
  }

  const right = anchor.right + gap,
    left = anchor.left - gap - width;
  const preferredX =
    right + width <= safe.right ? right : left >= safe.left ? left : clamp(right, safe.left, safe.right - width);
  const preferredY = anchor.top - (gap * 2) / 3;
  let best: { left: number; top: number; width: number; height: number; score: number } | undefined;
  for (const r of regions)
    for (const side of ["right", "left"] as const) {
      // Never clamp a panel across its own handle. If space is narrow, constrain
      // its width on one side and let the single panel scroller own overflow.
      const lo = side === "right" ? Math.max(r.left, anchor.right + gap) : r.left;
      const hi = side === "left" ? Math.min(r.right, anchor.left - gap) : r.right;
      if (hi <= lo) continue;
      const w = Math.min(width, hi - lo),
        h = Math.min(height, r.bottom - r.top);
      const x = clamp(side === "right" ? right : left, lo, hi - w),
        y = clamp(preferredY, r.top, r.bottom - h);
      const score = (1 - w / width + 1 - h / height) * 1000000 + Math.abs(x - preferredX) + Math.abs(y - preferredY);
      if (!best || score < best.score) best = { left: x, top: y, width: w, height: h, score };
    }
  return best;
}

/** This changes only the popover and its narrow hover corridor, never the
 * graph, camera, node stacking or the existing row/capture math. */
export function usePortInputsPosition(
  listRef: RefObject<HTMLSpanElement | null>,
  bridgeRef: RefObject<HTMLSpanElement | null>,
  dragging: () => boolean,
  cancelDrag: () => void,
) {
  const callbacks = useRef({ dragging, cancelDrag });
  callbacks.current = { dragging, cancelDrag };
  const refresh = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const panel = listRef.current,
      bridge = bridgeRef.current;
    const anchor = panel?.parentElement;
    const root = panel?.closest<HTMLElement>(".react-flow");
    const editor = panel?.closest<HTMLElement>(".editor-root") ?? root;
    if (!panel || !bridge || !anchor || !root || !editor) return;
    let frame = 0,
      disposed = false;
    const chrome = Array.from(
      editor.querySelectorAll<HTMLElement>(".editor-topbar,.actb-bar > .actb-group,.react-flow__controls"),
    );
    const measure = () => {
      frame = 0;
      if (disposed || !panel.getClientRects().length || callbacks.current.dragging()) return;
      const a = anchor.getBoundingClientRect();
      const sx = a.width / anchor.offsetWidth,
        sy = a.height / anchor.offsetHeight;
      if (!(sx > 0 && sy > 0)) return;
      const rr = root.getBoundingClientRect(),
        visual = window.visualViewport;
      const gutter = 8; // screen px, including room for the focus outline
      const safe = {
        left: Math.max(rr.left + root.clientLeft, visual?.offsetLeft ?? 0) + gutter,
        top: Math.max(rr.top + root.clientTop, visual?.offsetTop ?? 0) + gutter,
        right:
          Math.min(
            rr.left + root.clientLeft + root.clientWidth,
            visual ? visual.offsetLeft + visual.width : window.innerWidth,
          ) - gutter,
        bottom:
          Math.min(
            rr.top + root.clientTop + root.clientHeight,
            visual ? visual.offsetTop + visual.height : window.innerHeight,
          ) - gutter,
      };
      const unplaceable = () => {
        panel.dataset.portPlacement = "unplaceable";
        panel.style.visibility = "hidden";
        bridge.style.visibility = "hidden";
      };
      if (safe.right <= safe.left || safe.bottom <= safe.top) {
        unplaceable();
        return;
      }

      const obstacles = chrome
        .filter((e) => e.getClientRects().length)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { left: r.left - gutter, top: r.top - gutter, right: r.right + gutter, bottom: r.bottom + gutter };
        });
      const scrollLeft = panel.scrollLeft,
        scrollTop = panel.scrollTop;
      // Read natural size even after an earlier constrained placement. Restore
      // scroll after the synchronous measure, before the next paint.
      const previousMaxWidth = panel.style.maxWidth,
        previousMaxHeight = panel.style.maxHeight;
      panel.style.maxWidth = "none";
      panel.style.maxHeight = "none";
      const natural = panel.getBoundingClientRect();
      const placement = placePortInputs(a, natural.width, natural.height, safe, obstacles, 9 * sx);
      if (!placement) {
        panel.style.maxWidth = previousMaxWidth;
        panel.style.maxHeight = previousMaxHeight;
        unplaceable();
        return;
      }

      panel.style.visibility = "visible";
      const css = getComputedStyle(panel);
      const localLeft = parseFloat(css.left) + (placement.left - natural.left) / sx;
      const localTop = parseFloat(css.top) + (placement.top - natural.top) / sy;
      panel.style.left = `${localLeft}px`;
      panel.style.top = `${localTop}px`;
      panel.style.maxWidth = `${placement.width / sx}px`;
      panel.style.maxHeight = `${placement.height / sy}px`;
      panel.dataset.portConstrained = String(
        placement.width < natural.width - 0.5 || placement.height < natural.height - 0.5,
      );
      panel.scrollLeft = scrollLeft;
      panel.scrollTop = scrollTop;
      const p = panel.getBoundingClientRect();
      panel.dataset.portPlacement = p.right <= a.left ? "left" : p.left >= a.right ? "right" : "overlap";
      // A narrow diagonal corridor joins the handle to the nearest point on
      // the facing panel edge. It is a sibling so the scroller cannot clip it.
      const onLeft = p.right <= a.left,
        onRight = p.left >= a.right;
      bridge.style.visibility = onLeft || onRight ? "visible" : "hidden";
      if (onLeft || onRight) {
        const x1 = (a.left + a.right) / 2,
          x2 = onLeft ? p.right - 1 : p.left + 1;
        const inset = Math.min(10 * sy, p.height / 2);
        const y1 = (a.top + a.bottom) / 2,
          y2 = clamp(y1, p.top + inset, p.bottom - inset),
          half = 4;
        // Preserve the center-to-panel hover path, but clip it at the edge
        // where that path exits the handle. The invisible bridge must never
        // steal the handle's pointerdown/up tap-to-pin sequence. A shifted
        // panel can make the path exit the top/bottom, not the facing side.
        const dx = x2 - x1,
          dy = y2 - y1;
        const exitX = a.width / 2 / Math.abs(dx),
          exitY = dy ? a.height / 2 / Math.abs(dy) : Infinity;
        const outside =
          exitX <= exitY
            ? (q: { x: number; y: number }) => (onLeft ? a.left - q.x : q.x - a.right)
            : (q: { x: number; y: number }) => (dy < 0 ? a.top - q.y : q.y - a.bottom);
        const polygon = [
          { x: x1, y: y1 - half },
          { x: x1, y: y1 + half },
          { x: x2, y: y2 + half },
          { x: x2, y: y2 - half },
        ];
        const clipped: { x: number; y: number }[] = [];
        for (let i = 0; i < polygon.length; i++) {
          const prev = polygon[(i + polygon.length - 1) % polygon.length],
            next = polygon[i];
          const dp = outside(prev),
            dn = outside(next);
          if (dp >= 0 !== dn >= 0) {
            const fraction = dp / (dp - dn);
            clipped.push({ x: prev.x + (next.x - prev.x) * fraction, y: prev.y + (next.y - prev.y) * fraction });
          }

          if (dn >= 0) clipped.push(next);
        }

        if (clipped.length < 3) {
          bridge.style.visibility = "hidden";
          return;
        }

        const l = Math.min(...clipped.map((q) => q.x)),
          t = Math.min(...clipped.map((q) => q.y));
        const w = Math.max(1, Math.max(...clipped.map((q) => q.x)) - l),
          h = Math.max(1, Math.max(...clipped.map((q) => q.y)) - t);
        bridge.style.left = `${(l - a.left) / sx}px`;
        bridge.style.top = `${(t - a.top) / sy}px`;
        bridge.style.width = `${w / sx}px`;
        bridge.style.height = `${h / sy}px`;
        bridge.style.clipPath = `polygon(${clipped.map((q) => `${((q.x - l) / w) * 100}% ${((q.y - t) / h) * 100}%`).join(",")})`;
        // Do not create an invisible pointer path over fixed chrome. In an
        // obstructed corridor case the existing pin/focus route remains.
        const corridor = { left: l, top: t, right: l + w, bottom: t + h };
        if (chrome.some((e) => e.getClientRects().length && intersects(corridor, e.getBoundingClientRect())))
          bridge.style.visibility = "hidden";
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // External geometry invalidates the captured screen-space drag snapshot.
    // Cancel first; reconcile placement next frame rather than jumping live rows.
    const invalidate = () => {
      if (callbacks.current.dragging()) callbacks.current.cancelDrag();
      schedule();
    };
    refresh.current = schedule;
    const resize = new ResizeObserver(invalidate);
    [root, anchor, anchor.closest<HTMLElement>(".react-flow__node"), ...chrome].forEach((e) => {
      if (e) resize.observe(e);
    });
    const panelResize = new ResizeObserver(schedule);
    panelResize.observe(panel);
    const mutation = new MutationObserver(invalidate);
    [anchor.closest(".react-flow__viewport"), anchor.closest(".react-flow__node")].forEach((e) => {
      if (e) mutation.observe(e, { attributes: true, attributeFilter: ["style"] });
    });
    // Style/class-driven position changes need not resize a chrome group.
    // Observe only its layout ancestors, not our own panel style mutations.
    for (const e of new Set([editor, root, ...chrome.flatMap((e) => [e, e.parentElement])])) {
      if (e) mutation.observe(e, { attributes: true, attributeFilter: ["style", "class"] });
    }

    const onScroll = () => {
      if (callbacks.current.dragging()) callbacks.current.cancelDrag();
    };
    panel.addEventListener("scroll", onScroll, { passive: true });
    anchor.addEventListener("pointerenter", schedule);
    anchor.addEventListener("focusin", schedule);
    window.addEventListener("resize", invalidate);
    window.visualViewport?.addEventListener("resize", invalidate);
    window.visualViewport?.addEventListener("scroll", invalidate);
    measure();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      panelResize.disconnect();
      mutation.disconnect();
      panel.removeEventListener("scroll", onScroll);
      anchor.removeEventListener("pointerenter", schedule);
      anchor.removeEventListener("focusin", schedule);
      window.removeEventListener("resize", invalidate);
      window.visualViewport?.removeEventListener("resize", invalidate);
      window.visualViewport?.removeEventListener("scroll", invalidate);
      refresh.current = () => {};
    };
  }, [listRef, bridgeRef]);
  // Open, pin, content and completed/cancelled gesture renders all reconcile.
  useLayoutEffect(() => {
    refresh.current();
  });
}

import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

type Bounds = { left: number; top: number; right: number; bottom: number };

/** Keep the active originating trigger readable without changing its DOM,
 * stacking context or interactions. A clipped backdrop leaves its
 * actual screen rectangle unfiltered, including on a transformed canvas. */
export function MenuVeil({
  anchor,
  lightOnly = false,
}: {
  anchor: RefObject<HTMLElement | null>;
  lightOnly?: boolean;
}) {
  const [bounds, setBounds] = useState<Bounds | null>(null);
  useLayoutEffect(() => {
    let frame = 0;
    let previous = "";
    const measure = () => {
      const trigger = anchor.current;
      const parent = trigger;
      if (parent?.isConnected) {
        const r = parent.getBoundingClientRect();
        const next = {
          left: Math.max(0, Math.min(innerWidth, r.left)),
          top: Math.max(0, Math.min(innerHeight, r.top)),
          right: Math.max(0, Math.min(innerWidth, r.right)),
          bottom: Math.max(0, Math.min(innerHeight, r.bottom)),
        };
        const key = JSON.stringify(next);
        if (key !== previous) {
          previous = key;
          setBounds(next);
        }
      } else if (previous !== "none") {
        previous = "none";
        setBounds(null);
      }

      // A canvas transform does not fire ResizeObserver. Track only while the
      // menu is mounted; compare before setting state and stop on unmount.
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [anchor]);
  const lightStyle = lightOnly
    ? { background: "transparent", backdropFilter: "blur(2px)", WebkitBackdropFilter: "blur(2px)" }
    : {};
  if (!bounds)
    return createPortal(
      <div className="popup-veil popup-veil--menu" style={lightStyle} aria-hidden="true" />,
      document.body,
    );
  const { left, top, right, bottom } = bounds;
  return createPortal(
    <div data-menu-veil="trigger-excluded" aria-hidden="true">
      {/* Preserve the original full-screen hit surface. Only the visual filter
        has a hole; modal pointer blocking and Radix outside dismissal do not. */}
      <div
        className="popup-veil popup-veil--menu"
        data-menu-veil-hitguard="true"
        style={{
          pointerEvents: "auto",
          background: "transparent",
          backdropFilter: "none",
          WebkitBackdropFilter: "none",
        }}
      />
      <div
        className="popup-veil popup-veil--menu"
        data-menu-veil-visual="true"
        style={{
          ...lightStyle,
          pointerEvents: "none",
          clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`,
        }}
      />
    </div>,
    document.body,
  );
}

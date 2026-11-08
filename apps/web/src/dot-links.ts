// Shared dotted-background link animation (user DOT request 2026-11-08).
//
// Several pages carry a static dot grid as a CSS radial-gradient background
// (.land-dots on landing/auth, .shell .main on the authenticated pages). This module
// overlays ONE fixed, pointer-events:none canvas and, while the pointer rests over a
// visibly dotted empty region, links the grid dots near the pointer with thin ink
// lines that fade away as it moves on. Decorative only: it never intercepts input,
// never runs on touch / no-hover devices, and stays fully off under
// prefers-reduced-motion. Idle cost is zero - the draw loop only runs while the
// pointer is active over a dotted surface, then stops.
//
// Mounted by a bare import in pages/landing.tsx, which app.tsx imports eagerly, so the
// module loads with the main bundle and self-limits to whichever dotted surfaces the
// current route renders. If landing is ever code-split, move the import to main.tsx.
import "./dot-links.css";

const SURFACE_SELECTOR = ".land-dots, .shell .main";
const GRID_FALLBACK_PX = 22; // matches background-size on the dotted surfaces
const RADIUS_PX = 132; // how far around the pointer links appear
const MAX_EDGE_ALPHA = 0.4; // "not too loud": keep the mesh faint
const EASE = 0.22; // pointer easing per frame, for a sleek trailing feel
const FADE_IN = 0.16;
const FADE_OUT = 0.05;

let started = false;

function hasDirectText(el: Element): boolean {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "") return true;
  }
  return false;
}

// The dotted point under (x, y), or null when the point is covered by content:
// every element between the hit target and the dotted surface must be transparent
// and carry no direct text, so links only appear where the dots are actually visible.
function dottedSurfaceAt(x: number, y: number): HTMLElement | null {
  const hit = document.elementFromPoint(x, y);
  let node: Element | null = hit;
  let depth = 0;
  while (node && depth < 12) {
    if (node instanceof HTMLElement && node.matches(SURFACE_SELECTOR)) return node;
    const cs = getComputedStyle(node);
    if (cs.backgroundImage !== "none") return null;
    const bg = cs.backgroundColor;
    if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return null;
    if (hasDirectText(node)) return null;
    node = node.parentElement;
    depth++;
  }
  return null;
}

function start(): void {
  if (started) return;
  started = true;

  const canvas = document.createElement("canvas");
  canvas.className = "dot-links-canvas";
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let dpr = 1;
  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    visCache.clear();
  };

  // SPA routes add/remove dotted containers; dot visibility is cached per point, so
  // forget the cache whenever the DOM changes (debounced).
  let rescanTimer = 0;
  const visCache = new Map<string, boolean>();
  const rescan = () => {
    visCache.clear();
  };
  const rescanSoon = () => {
    window.clearTimeout(rescanTimer);
    rescanTimer = window.setTimeout(rescan, 250);
  };
  rescan();
  new MutationObserver(rescanSoon).observe(document.body, { childList: true, subtree: true });

  let px = 0, py = 0; // eased pointer
  let tx = 0, ty = 0; // raw pointer
  let active = false;
  let fade = 0;
  let raf = 0;
  let surface: HTMLElement | null = null;
  let ink = "10, 10, 10";

  const readInk = (el: HTMLElement) => {
    const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).color);
    if (m) ink = m[1].split(",").slice(0, 3).join(",");
  };

  // Grid geometry for a surface, in viewport coordinates. Dotted backgrounds tile a
  // centered dot per background-size cell from the padding-box origin.
  const gridOf = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const gs = parseFloat(cs.backgroundSize.split(" ")[0]) || GRID_FALLBACK_PX;
    return {
      gs,
      ox: rect.left + (parseFloat(cs.borderLeftWidth) || 0),
      oy: rect.top + (parseFloat(cs.borderTopWidth) || 0),
    };
  };

  const dotVisible = (x: number, y: number): boolean => {
    const key = `${Math.round(x)}:${Math.round(y)}`;
    const hit = visCache.get(key);
    if (hit !== undefined) return hit;
    const ok = dottedSurfaceAt(x, y) === surface;
    visCache.set(key, ok);
    return ok;
  };

  const draw = () => {
    raf = 0;
    px += (tx - px) * EASE;
    py += (ty - py) * EASE;
    fade = Math.max(0, Math.min(1, fade + (active ? FADE_IN : -FADE_OUT)));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    if (surface && fade > 0.01 && surface.isConnected) {
      const { gs, ox, oy } = gridOf(surface);
      const kMin = Math.floor((px - RADIUS_PX - ox) / gs) - 1;
      const kMax = Math.ceil((px + RADIUS_PX - ox) / gs);
      const mMin = Math.floor((py - RADIUS_PX - oy) / gs) - 1;
      const mMax = Math.ceil((py + RADIUS_PX - oy) / gs);
      const DIRS = [ [1, 0, 1], [0, 1, 1], [1, 1, 0.6], [1, -1, 0.6] ] as const;

      ctx.lineWidth = 1;
      for (let k = kMin; k <= kMax; k++) {
        for (let m = mMin; m <= mMax; m++) {
          const x = ox + gs / 2 + k * gs;
          const y = oy + gs / 2 + m * gs;
          const d = Math.hypot(x - px, y - py);
          if (d > RADIUS_PX) continue;
          if (!dotVisible(x, y)) continue;

          // highlight the dot itself, slightly
          const dotA = 0.55 * Math.pow(1 - d / RADIUS_PX, 2) * fade;
          if (dotA > 0.02) {
            ctx.fillStyle = `rgba(${ink},${dotA.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, 1.4, 0, Math.PI * 2);
            ctx.fill();
          }

          for (const [dk, dm, w] of DIRS) {
            const nx = x + dk * gs;
            const ny = y + dm * gs;
            const md = Math.hypot((x + nx) / 2 - px, (y + ny) / 2 - py);
            if (md > RADIUS_PX) continue;
            if (!dotVisible(nx, ny)) continue;
            const a = MAX_EDGE_ALPHA * w * Math.pow(1 - md / RADIUS_PX, 1.6) * fade;
            if (a < 0.015) continue;
            ctx.strokeStyle = `rgba(${ink},${a.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(nx, ny);
            ctx.stroke();
          }
        }
      }
    }

    if (active || fade > 0.01) poke();
  };

  const poke = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };

  window.addEventListener("resize", resize, { passive: true });
  resize();

  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    const s = dottedSurfaceAt(e.clientX, e.clientY);
    if (s) {
      if (s !== surface) { surface = s; readInk(s); visCache.clear(); }
      tx = e.clientX;
      ty = e.clientY;
      if (!active) { active = true; px = tx; py = ty; fade = 0; }
    } else {
      active = false;
    }
    poke();
  }, { passive: true });

  window.addEventListener("pointerdown", () => { active = false; poke(); }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { active = false; poke(); }, { passive: true });
  window.addEventListener("scroll", () => { if (fade > 0.01) { visCache.clear(); poke(); } }, { capture: true, passive: true });
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const finePointer = window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (finePointer && !reducedMotion) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  }
}

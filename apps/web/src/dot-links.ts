// Shared dotted-background link animation (user DOT request 2026-11-08, revised the
// same day: momentum-following + irregular connections instead of a circular mesh).
//
// Several pages carry a static dot grid as a CSS radial-gradient background
// (.land-dots on landing/auth, .shell .main on the authenticated pages). This module
// overlays ONE fixed, pointer-events:none canvas and, while the pointer rests over a
// visibly dotted empty region, links a few grid dots near the pointer with thin ink
// lines that trail the pointer's motion and fade away as it moves on.
//
// The mesh deliberately avoids a calculated look: the influence region is an
// irregular blob (fixed angular noise, not a circle) that stretches out behind the
// direction of movement, the mesh's centre trails the pointer on a slower ease so it
// visibly follows momentum, and edges are a sparse, stable pseudo-random subset of
// grid neighbours - mostly short links, a few long reaches - so no perfect circle or
// regular lattice appears. All randomness is a stable hash of the grid coordinates,
// so links never change identity frame to frame and there is no flicker.
//
// Masking: content sitting on the dots is collected into occlusion rectangles
// (painted, bordered, media or text-bearing descendants of the dotted surface), kept
// in document coordinates and refreshed on DOM changes and about once a second while
// drawing. Dots inside a rect are skipped and a link segment that touches any rect is
// not drawn, so the mesh never crosses cards, media or text - including content that
// is pointer-events:none, which elementFromPoint cannot see (e.g. the landing demo
// board), and cards whose background is painted by a sibling layer.
//
// Decorative only: it never intercepts input, never runs on touch / no-hover devices,
// and stays fully off under prefers-reduced-motion. Idle cost is zero - the draw loop
// only runs while the pointer is active over a dotted surface, then stops.
//
// Mounted by a bare import in pages/landing.tsx, which app.tsx imports eagerly, so the
// module loads with the main bundle and self-limits to whichever dotted surfaces the
// current route renders. If landing is ever code-split, move the import to main.tsx.
import "./dot-links.css";

const SURFACE_SELECTOR = ".land-dots, .shell .main";
const GRID_FALLBACK_PX = 22; // matches background-size on the dotted surfaces
const RADIUS_PX = 128; // base influence radius before irregularity and momentum stretch
const MAX_EDGE_ALPHA = 0.38; // "not too loud": keep the mesh faint
const EASE = 0.2; // pointer easing per frame, for a sleek trailing feel
const WAKE_EASE = 0.08; // slower trailing point: the mesh follows through behind the pointer
const VEL_SMOOTH = 0.82; // velocity smoothing, so direction is stable and never jittery
const FADE_IN = 0.16;
const FADE_OUT = 0.05;
const RECT_PAD = 2; // links keep this much clearance from content boxes
const RECOLLECT_MS = 1000; // occlusion refresh cadence while the loop is live

// Candidate neighbour links as canonical offsets (each unordered pair is drawn from
// exactly one end) with the probability that the link exists at all. Sparse on
// purpose; long reaches are rare so the pattern reads organic, not triangulated.
const DIRS = [
  [1, 0, 0.5],
  [0, 1, 0.5],
  [1, 1, 0.2],
  [1, -1, 0.2],
  [2, 0, 0.1],
  [0, 2, 0.1],
  [2, 1, 0.07],
  [2, -1, 0.07],
  [1, 2, 0.07],
  [1, -2, 0.07],
] as const;

// Stable pseudo-random in [0, 1) from integer grid coordinates: a link either exists
// or not, permanently, for a given pair of dots - no per-frame randomness.
function hash3(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

let started = false;

function hasDirectText(el: Element): boolean {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "") return true;
  }
  return false;
}

// The dotted surface under (x, y) according to the hit-test chain, or null when a
// visibly painted ancestor stands between the hit target and the surface. Content
// that hit-testing cannot see (pointer-events:none) is handled by the occlusion
// rectangles instead - this walk only identifies WHICH surface is under the pointer.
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
    collectOccluders();
  };

  let px = 0, py = 0; // eased pointer (head)
  let wx = 0, wy = 0; // slower trailing point (wake): the mesh is drawn around this
  let svx = 0, svy = 0; // smoothed head velocity, for momentum direction and stretch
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

  // Occlusion rectangles over the dotted surface, in DOCUMENT coordinates so they
  // survive scrolling without recollection. A descendant counts as content when it
  // paints a background, has a visible border, is raster media, or carries text.
  type Rect = { l: number; t: number; r: number; b: number };
  let occluders: Rect[] = [];
  let occluderAt = 0;
  const collectOccluders = () => {
    occluders = [];
    occluderAt = performance.now();
    if (!surface || !surface.isConnected) return;
    const sx = window.scrollX, sy = window.scrollY;
    const vw = window.innerWidth, vh = window.innerHeight;
    for (const el of surface.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (r.right < -60 || r.bottom < -60 || r.left > vw + 60 || r.top > vh + 60) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.opacity === "0") continue;
      const tag = el.tagName;
      const media = tag === "IMG" || tag === "VIDEO" || tag === "CANVAS" || tag === "IFRAME";
      const painted =
        cs.backgroundImage !== "none" ||
        (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent");
      const bordered =
        (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none") ||
        (parseFloat(cs.borderRightWidth) > 0 && cs.borderRightStyle !== "none") ||
        (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== "none") ||
        (parseFloat(cs.borderLeftWidth) > 0 && cs.borderLeftStyle !== "none");
      if (media || painted || bordered || hasDirectText(el)) {
        occluders.push({
          l: r.left + sx - RECT_PAD,
          t: r.top + sy - RECT_PAD,
          r: r.right + sx + RECT_PAD,
          b: r.bottom + sy + RECT_PAD,
        });
      }
    }
  };

  const pointBlocked = (x: number, y: number): boolean => {
    const dx = x + window.scrollX, dy = y + window.scrollY;
    for (const rc of occluders) {
      if (dx > rc.l && dx < rc.r && dy > rc.t && dy < rc.b) return true;
    }
    return false;
  };

  // Liang-Barsky segment-vs-rect clip; true when the segment touches any content box.
  const segBlocked = (x1: number, y1: number, x2: number, y2: number): boolean => {
    const sx = window.scrollX, sy = window.scrollY;
    const ax = x1 + sx, ay = y1 + sy, bx = x2 + sx, by = y2 + sy;
    const minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by), maxY = Math.max(ay, by);
    const dx = bx - ax, dy = by - ay;
    for (const rc of occluders) {
      if (maxX < rc.l || minX > rc.r || maxY < rc.t || minY > rc.b) continue;
      let t0 = 0, t1 = 1, hit = true;
      const p = [-dx, dx, -dy, dy];
      const q = [ax - rc.l, rc.r - ax, ay - rc.t, rc.b - ay];
      for (let i = 0; i < 4; i++) {
        if (p[i] === 0) {
          if (q[i] < 0) { hit = false; break; }
        } else {
          const t = q[i] / p[i];
          if (p[i] < 0) {
            if (t > t1) { hit = false; break; }
            if (t > t0) t0 = t;
          } else {
            if (t < t0) { hit = false; break; }
            if (t < t1) t1 = t;
          }
        }
      }
      if (hit && t0 <= t1) return true;
    }
    return false;
  };

  // SPA routes add/remove dotted containers and content moves; refresh the occlusion
  // boxes whenever the DOM changes (debounced). Scroll needs no refresh (document
  // coordinates), and the draw loop re-collects about once a second while live.
  let rescanTimer = 0;
  const rescanSoon = () => {
    window.clearTimeout(rescanTimer);
    rescanTimer = window.setTimeout(collectOccluders, 250);
  };
  new MutationObserver(rescanSoon).observe(document.body, { childList: true, subtree: true });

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

  const draw = () => {
    raf = 0;
    const opx = px, opy = py;
    px += (tx - px) * EASE;
    py += (ty - py) * EASE;
    wx += (tx - wx) * WAKE_EASE;
    wy += (ty - wy) * WAKE_EASE;
    svx = svx * VEL_SMOOTH + (px - opx) * (1 - VEL_SMOOTH);
    svy = svy * VEL_SMOOTH + (py - opy) * (1 - VEL_SMOOTH);
    fade = Math.max(0, Math.min(1, fade + (active ? FADE_IN : -FADE_OUT)));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    if (surface && fade > 0.01 && surface.isConnected) {
      if (performance.now() - occluderAt > RECOLLECT_MS) collectOccluders();
      const sp = Math.hypot(svx, svy);
      const speedN = Math.min(1, sp / 9); // 0..1 momentum strength
      const hasDir = sp > 0.15;
      const thV = hasDir ? Math.atan2(svy, svx) : 0;

      // Irregular influence radius at angle th: fixed integer-harmonic noise makes a
      // lumpy blob rather than a circle (continuous, static - no flicker), and
      // momentum stretches the region out behind the direction of travel.
      const radiusAt = (th: number): number => {
        const irregular =
          0.78 + 0.16 * Math.sin(2 * th + 1.7) + 0.1 * Math.sin(3 * th + 4.2) + 0.06 * Math.sin(5 * th + 0.5);
        const trail = hasDir ? Math.max(0, -Math.cos(th - thV)) : 0;
        return RADIUS_PX * irregular * (1 + 0.85 * speedN * trail);
      };
      // 0 at the irregular boundary, rising toward the wake point.
      const weightAt = (rx: number, ry: number): number => {
        const d = Math.hypot(rx, ry);
        const r = radiusAt(Math.atan2(ry, rx));
        if (d >= r) return 0;
        return Math.pow(1 - d / r, 1.5);
      };

      const { gs, ox, oy } = gridOf(surface);
      const bound = RADIUS_PX * 2.1 + gs * 3;
      const kMin = Math.floor((wx - bound - ox) / gs) - 1;
      const kMax = Math.ceil((wx + bound - ox) / gs);
      const mMin = Math.floor((wy - bound - oy) / gs) - 1;
      const mMax = Math.ceil((wy + bound - oy) / gs);

      ctx.lineWidth = 1;
      for (let k = kMin; k <= kMax; k++) {
        for (let m = mMin; m <= mMax; m++) {
          const x = ox + gs / 2 + k * gs;
          const y = oy + gs / 2 + m * gs;
          const w0 = weightAt(x - wx, y - wy);
          if (w0 <= 0) continue;
          if (pointBlocked(x, y)) continue;

          // highlight the dot itself, slightly
          const dotA = 0.5 * Math.pow(w0, 1.3) * fade;
          if (dotA > 0.02) {
            ctx.fillStyle = `rgba(${ink},${dotA.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, 1.4, 0, Math.PI * 2);
            ctx.fill();
          }

          for (let i = 0; i < DIRS.length; i++) {
            const [dk, dm, prob] = DIRS[i];
            if (hash3(k, m, i) >= prob) continue; // sparse stable subset
            const nx = x + dk * gs;
            const ny = y + dm * gs;
            const wMid = weightAt((x + nx) / 2 - wx, (y + ny) / 2 - wy);
            if (wMid <= 0) continue;
            if (segBlocked(x, y, nx, ny)) continue; // never cross cards, media or text
            const ew = 0.55 + 0.45 * hash3(k, m, i + 40); // per-link weight variety
            const phi = Math.atan2(dm, dk);
            const align = hasDir ? Math.abs(Math.cos(phi - thV)) : 0.5;
            const boost = 1 + speedN * 0.4 * (align - 0.5); // motion-aligned links read stronger
            const a = MAX_EDGE_ALPHA * ew * boost * wMid * fade;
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
      if (s !== surface) { surface = s; readInk(s); collectOccluders(); }
      if (pointBlocked(e.clientX, e.clientY)) {
        active = false; // over card / media / text: let any live mesh fade out
      } else {
        tx = e.clientX;
        ty = e.clientY;
        if (!active) { active = true; px = tx; py = ty; wx = tx; wy = ty; svx = 0; svy = 0; fade = 0; }
      }
    } else {
      active = false;
    }
    poke();
  }, { passive: true });

  window.addEventListener("pointerdown", () => { active = false; poke(); }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { active = false; poke(); }, { passive: true });
  window.addEventListener("scroll", () => { if (fade > 0.01) poke(); }, { capture: true, passive: true });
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

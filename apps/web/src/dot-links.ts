// Shared dotted-background link animation (user DOT request 2026-11-08; redesigned
// the same day after feedback: the mesh read as a random circular tangle around the
// pointer). The redesign draws FEWER, more deliberate connections: short
// grid-orthogonal links only (no diagonals, no long reaches, so no triangles or
// webs), at most one outgoing link per dot, gathered into a soft wake that trails
// the pointer's motion instead of a blob centred on it.
//
// Several pages carry a static dot grid as a CSS radial-gradient background
// (.land-dots on landing/auth, .shell .main on the authenticated pages). This module
// overlays ONE fixed, pointer-events:none canvas and, while the pointer rests over a
// visibly dotted empty region, links a few grid dots near the pointer with thin ink
// lines that trail the pointer's motion and fade away as it moves on.
//
// The pattern stays organic without looking random: which single link a dot owns is
// a stable hash of its grid coordinates (never changes frame to frame, no flicker),
// per-link weight varies, and the influence region is an ellipse that stretches out
// behind the direction of travel - a comet wake, not a circle. At rest the region
// shrinks to a small, quiet cluster. Links roughly aligned with the direction of
// movement read slightly stronger, so the pattern combs along the pointer's path.
//
// Masking: content sitting on the dots is collected into occlusion rectangles
// (painted, bordered, media or text-bearing descendants of the dotted surface), kept
// in document coordinates and refreshed on DOM changes and about once a second while
// drawing. Dots inside a rect are skipped and a link segment that touches any rect is
// not drawn, so the links never cross cards, media or text - including content that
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
const RADIUS_PX = 120; // base influence radius; the wake stretches behind motion
const MAX_EDGE_ALPHA = 0.24; // "not too loud": keep the links faint
const LINK_P = 0.4; // probability a dot owns its one link: sparse on purpose
const EASE = 0.2; // pointer easing per frame, for a sleek trailing feel
const WAKE_EASE = 0.08; // slower trailing point: the links follow through behind the pointer
const VEL_SMOOTH = 0.82; // velocity smoothing, so direction is stable and never jittery
const FADE_IN = 0.1;
const FADE_OUT = 0.035; // dissolve gently when the pointer moves on
const RECT_PAD = 2; // links keep this much clearance from content boxes
const RECOLLECT_MS = 1000; // occlusion refresh cadence while the loop is live

// Stable pseudo-random in [0, 1) from integer grid coordinates: a link either exists
// or not, permanently, for a given dot - no per-frame randomness.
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

  let px = 0,
    py = 0; // eased pointer (head)
  let wx = 0,
    wy = 0; // slower trailing point (wake): the links are drawn around this
  let svx = 0,
    svy = 0; // smoothed head velocity, for momentum direction and stretch
  let tx = 0,
    ty = 0; // raw pointer
  let active = false;
  let fade = 0;
  let raf = 0;
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const permitted = () => finePointer.matches && !reducedMotion.matches && !document.hidden;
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
    const sx = window.scrollX,
      sy = window.scrollY;
    const vw = window.innerWidth,
      vh = window.innerHeight;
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
    const dx = x + window.scrollX,
      dy = y + window.scrollY;
    for (const rc of occluders) {
      if (dx > rc.l && dx < rc.r && dy > rc.t && dy < rc.b) return true;
    }

    return false;
  };

  // Liang-Barsky segment-vs-rect clip; true when the segment touches any content box.
  const segBlocked = (x1: number, y1: number, x2: number, y2: number): boolean => {
    const sx = window.scrollX,
      sy = window.scrollY;
    const ax = x1 + sx,
      ay = y1 + sy,
      bx = x2 + sx,
      by = y2 + sy;
    const minX = Math.min(ax, bx),
      maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by),
      maxY = Math.max(ay, by);
    const dx = bx - ax,
      dy = by - ay;
    for (const rc of occluders) {
      if (maxX < rc.l || minX > rc.r || maxY < rc.t || minY > rc.b) continue;
      let t0 = 0,
        t1 = 1,
        hit = true;
      const p = [-dx, dx, -dy, dy];
      const q = [ax - rc.l, rc.r - ax, ay - rc.t, rc.b - ay];
      for (let i = 0; i < 4; i++) {
        if (p[i] === 0) {
          if (q[i] < 0) {
            hit = false;
            break;
          }
        } else {
          const t = q[i] / p[i];
          if (p[i] < 0) {
            if (t > t1) {
              hit = false;
              break;
            }

            if (t > t0) t0 = t;
          } else {
            if (t < t0) {
              hit = false;
              break;
            }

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
    if (!permitted()) {
      active = false;
      fade = 0;
    }

    const opx = px,
      opy = py;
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
      const cvx = hasDir ? svx / sp : 0;
      const cvy = hasDir ? svy / sp : 0;

      // Comet-wake influence, centred on the slow trailing point: an ellipse aligned
      // with the direction of travel that stretches out BEHIND the motion and stays
      // compact ahead of it. At rest it is a small, quiet disc. Smooth falloff to 0
      // at the boundary - no visible edge, no circular web around the pointer.
      const weightAt = (rx: number, ry: number): number => {
        let n: number;
        if (hasDir) {
          const along = rx * cvx + ry * cvy; // + ahead of the wake, - behind it
          const across = -rx * cvy + ry * cvx;
          const rAlong = RADIUS_PX * (along > 0 ? 0.5 + 0.3 * speedN : 0.5 + 1.2 * speedN);
          const rAcross = RADIUS_PX * 0.48;
          n = (along / rAlong) ** 2 + (across / rAcross) ** 2;
        } else {
          const r = RADIUS_PX * 0.5;
          n = (rx * rx + ry * ry) / (r * r);
        }

        if (n >= 1) return 0;
        return Math.pow(1 - Math.sqrt(n), 2);
      };

      const { gs, ox, oy } = gridOf(surface);
      const bound = RADIUS_PX * 2.0 + gs * 3;
      const kMin = Math.floor((wx - bound - ox) / gs) - 1;
      const kMax = Math.ceil((wx + bound - ox) / gs);
      const mMin = Math.floor((wy - bound - oy) / gs) - 1;
      const mMax = Math.ceil((wy + bound - oy) / gs);

      const bounds = surface.getBoundingClientRect();
      ctx.save();
      ctx.beginPath();
      ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
      ctx.clip();
      ctx.lineWidth = 1;
      for (let k = kMin; k <= kMax; k++) {
        for (let m = mMin; m <= mMax; m++) {
          const x = ox + gs / 2 + k * gs;
          const y = oy + gs / 2 + m * gs;
          const w0 = weightAt(x - wx, y - wy);
          if (w0 <= 0) continue;
          if (pointBlocked(x, y)) continue;

          // highlight the dot itself, slightly
          const dotA = 0.32 * Math.pow(w0, 1.3) * fade;
          if (dotA > 0.02) {
            ctx.fillStyle = `rgba(${ink},${dotA.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, 1.2, 0, Math.PI * 2);
            ctx.fill();
          }

          // Each dot owns at most ONE link, to its right or lower grid neighbour,
          // chosen by stable hash - orthogonal only, so no triangles, no tangle.
          if (hash3(k, m, 1) >= LINK_P) continue;
          const horizontal = hash3(k, m, 0) < 0.5;
          const dk = horizontal ? 1 : 0;
          const dm = horizontal ? 0 : 1;
          const nx = x + dk * gs;
          const ny = y + dm * gs;
          const wMid = weightAt((x + nx) / 2 - wx, (y + ny) / 2 - wy);
          if (wMid <= 0) continue;
          if (segBlocked(x, y, nx, ny)) continue; // never cross cards, media or text
          const ew = 0.55 + 0.45 * hash3(k, m, 7); // per-link weight variety
          const align = hasDir ? Math.abs(horizontal ? cvx : cvy) : 0.5;
          const boost = 1 + speedN * 0.5 * (align - 0.5); // links comb along the motion
          const a = MAX_EDGE_ALPHA * ew * boost * wMid * fade;
          if (a < 0.015) continue;
          ctx.strokeStyle = `rgba(${ink},${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(nx, ny);
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    const moving = Math.hypot(tx - wx, ty - wy) > 0.1 || Math.hypot(svx, svy) > 0.01;
    // A settled hover is static. Resume only on input: no continuous idle redraw.
    if ((active && (moving || fade < 1)) || (!active && fade > 0.01)) poke();
  };

  const poke = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };

  window.addEventListener("resize", resize, { passive: true });
  resize();

  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch" || !permitted()) return;
      const s = dottedSurfaceAt(e.clientX, e.clientY);
      if (s) {
        if (s !== surface) {
          surface = s;
          readInk(s);
          collectOccluders();
        }

        if (pointBlocked(e.clientX, e.clientY)) {
          active = false; // over card / media / text: let any live links fade out
        } else {
          tx = e.clientX;
          ty = e.clientY;
          if (!active) {
            active = true;
            px = tx;
            py = ty;
            wx = tx;
            wy = ty;
            svx = 0;
            svy = 0;
            fade = 0;
          }
        }
      } else {
        active = false;
      }

      poke();
    },
    { passive: true },
  );

  reducedMotion.addEventListener("change", () => {
    active = false;
    fade = 0;
    poke();
  });
  finePointer.addEventListener("change", () => {
    active = false;
    fade = 0;
    poke();
  });
  document.addEventListener("visibilitychange", () => {
    active = false;
    fade = 0;
    poke();
  });

  window.addEventListener(
    "pointerdown",
    () => {
      active = false;
      poke();
    },
    { passive: true },
  );
  document.documentElement.addEventListener(
    "pointerleave",
    () => {
      active = false;
      poke();
    },
    { passive: true },
  );
  window.addEventListener(
    "scroll",
    () => {
      if (fade > 0.01) poke();
    },
    { capture: true, passive: true },
  );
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

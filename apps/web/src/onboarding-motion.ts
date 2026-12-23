import { useEffect, type RefObject } from "react";
// Decorations never handle input. The inversion mirror is inert and accessibility-hidden.
export function useSurveyPointer(root: RefObject<HTMLElement | null>, revision: string) {
  useEffect(() => {
    if (!root.current) return;
    const wall: HTMLElement = root.current;
    const opts = wall.querySelector<HTMLElement>(".srv-opts")!;
    const fine = matchMedia("(hover: hover) and (pointer: fine) and (min-width: 721px)"),
      reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let lens: HTMLDivElement | null = null,
      mirror: HTMLDivElement | null = null,
      ring: HTMLDivElement | null = null,
      raf = 0,
      placed = false,
      hovered: HTMLElement | null = null;
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      placed = false;
      lens?.remove();
      ring?.remove();
      lens = null;
      mirror = null;
      ring = null;
    }

    function place(button: HTMLElement | null) {
      if (!ring || !button) return;
      const pr = wall.getBoundingClientRect(),
        r = button.getBoundingClientRect();
      if (!placed) {
        ring.style.transition = "none";
        ring.style.opacity = "0";
      }

      ring.style.top = r.top - pr.top + wall.scrollTop - 3 + "px";
      ring.style.left = r.left - pr.left + wall.scrollLeft - 3 + "px";
      ring.style.width = r.width + 6 + "px";
      ring.style.height = r.height + 6 + "px";
      if (!placed) {
        void ring.offsetWidth;
        ring.style.transition = "";
        placed = true;
      }

      ring.style.opacity = "1";
    }

    function restore() {
      const target = hovered?.isConnected
        ? hovered
        : (opts.querySelector<HTMLElement>(".srv-opt:focus-visible") ??
          opts.querySelector<HTMLElement>('.srv-opt[aria-pressed="true"]'));
      if (target) place(target);
      else if (ring) ring.style.opacity = "0";
    }

    function sync() {
      stop();
      if (reduced.matches || revision.includes("srv-enter") || revision.includes("srv-leave")) return;
      ring = document.createElement("div");
      ring.className = "srv-ring";
      ring.setAttribute("aria-hidden", "true");
      wall.appendChild(ring);
      const focused = opts.querySelector<HTMLElement>(".srv-opt:focus-visible");
      if (focused) place(focused);
      else restore();
      if (!fine.matches) return;
      lens = document.createElement("div");
      lens.className = "srv-lens";
      lens.dataset.surveyVersion = "SUR2101";
      lens.setAttribute("aria-hidden", "true");
      lens.inert = true;
      mirror = document.createElement("div");
      mirror.className = "srv-survey srv-lens-inner";
      const r = wall.getBoundingClientRect();
      mirror.style.width = r.width + "px";
      mirror.style.height = r.height + "px";
      [...wall.children].forEach((child) => mirror!.appendChild(child.cloneNode(true)));
      mirror.querySelectorAll(".srv-ring,.srv-lens").forEach((el) => el.remove());
      mirror.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      mirror.querySelectorAll("[tabindex],button,a,input").forEach((el) => el.setAttribute("tabindex", "-1"));
      lens.appendChild(mirror);
      wall.appendChild(lens);
    }

    function move(e: PointerEvent) {
      if (!lens || !mirror || e.pointerType === "touch") return;
      const r = wall.getBoundingClientRect(),
        x = e.clientX - r.left + wall.scrollLeft - 38,
        y = e.clientY - r.top + wall.scrollTop - 38;
      lens.style.transform = `translate(${x}px,${y}px)`;
      mirror.style.transform = `translate(${-x}px,${-y}px)`;
      lens.style.opacity = "1";
    }

    function leave() {
      if (lens) lens.style.opacity = "0";
    }

    function option(e: Event) {
      if (e.type === "focusin" && (e.target as Element).matches(":focus-visible")) hovered = null;
      requestAnimationFrame(restore);
    }

    function hover(e: PointerEvent) {
      if (e.pointerType === "touch" || !matchMedia("(hover: hover)").matches) return;
      const target = (e.target as Element).closest<HTMLElement>(".srv-opt");
      if (target) hovered = target;
      restore();
    }

    function unhover() {
      requestAnimationFrame(restore);
    }

    function leaveOptions() {
      hovered = null;
      restore();
    }

    const layoutObserver = new ResizeObserver(() => requestAnimationFrame(restore));
    layoutObserver.observe(opts);
    layoutObserver.observe(opts.parentElement!);
    sync();
    wall.addEventListener("pointermove", move);
    wall.addEventListener("pointerleave", leave);
    window.addEventListener("scroll", leave, true);
    opts.addEventListener("pointerover", hover);
    opts.addEventListener("pointerleave", leaveOptions);
    opts.addEventListener("click", option);
    opts.addEventListener("focusin", option);
    opts.addEventListener("focusout", unhover);
    fine.addEventListener("change", sync);
    reduced.addEventListener("change", sync);
    window.addEventListener("resize", sync);
    return () => {
      layoutObserver.disconnect();
      stop();
      wall.removeEventListener("pointermove", move);
      wall.removeEventListener("pointerleave", leave);
      window.removeEventListener("scroll", leave, true);
      opts.removeEventListener("pointerover", hover);
      opts.removeEventListener("pointerleave", leaveOptions);
      opts.removeEventListener("click", option);
      opts.removeEventListener("focusin", option);
      opts.removeEventListener("focusout", unhover);
      fine.removeEventListener("change", sync);
      reduced.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, [root, revision]);
}

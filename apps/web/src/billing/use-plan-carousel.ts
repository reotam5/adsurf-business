import { useCallback, useEffect, useRef, useState, type UIEvent } from "react";
import type { BillingCatalog } from "../api";
import { RECOMMENDED_PLAN } from "../plan-card";

const MOBILE_CAROUSEL = "(max-width:767px)";

/**
 * The mobile plan carousel: a scroll-snap track at <=767px where prev/next, the dots and the
 * position label all keep the current (or recommended) plan on screen and reachable.
 */
export function usePlanCarousel(catalog: BillingCatalog | null, currentPlanKey: string | null) {
  const [index, setIndex] = useState(0);
  const planGridRef = useRef<HTMLDivElement>(null);

  const goToPlan = (target: number) => {
    const track = planGridRef.current;
    if (!track || !catalog) return;
    const next = Math.max(0, Math.min(catalog.plans.length - 1, target));
    const card = track.children[next] as HTMLElement | undefined;
    if (!card) return;
    track.scrollTo({
      left: card.offsetLeft - track.offsetLeft - (track.clientWidth - card.clientWidth) / 2,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
    setIndex(next);
  };

  /** Centres the current plan's card (or the recommended one) in the track. */
  const centerOnCurrentPlan = useCallback(() => {
    const track = planGridRef.current;
    if (!track || !catalog) return;
    const target = Math.max(
      0,
      catalog.plans.findIndex((plan) => plan.key === (currentPlanKey ?? RECOMMENDED_PLAN)),
    );
    const frame = requestAnimationFrame(() => {
      const card = track.children[target] as HTMLElement | undefined;
      if (!card) return;
      track.scrollLeft =
        track.scrollLeft +
        (card.getBoundingClientRect().left - track.getBoundingClientRect().left) -
        (track.clientWidth - card.clientWidth) / 2;
      setIndex(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [catalog, currentPlanKey]);

  // On load at <=767px, and again when the viewport ENTERS that layout through resize or
  // browser zoom. Entry-only, so a deliberate swipe inside the layout is never overridden.
  useEffect(() => {
    if (!window.matchMedia(MOBILE_CAROUSEL).matches) return;
    return centerOnCurrentPlan();
  }, [centerOnCurrentPlan]);

  useEffect(() => {
    const query = window.matchMedia(MOBILE_CAROUSEL);
    const onEnter = (event: MediaQueryListEvent) => {
      if (event.matches) centerOnCurrentPlan();
    };
    query.addEventListener("change", onEnter);
    return () => query.removeEventListener("change", onEnter);
  }, [centerOnCurrentPlan]);

  /** Keeps the index on the card nearest the middle while the track is scrolled. */
  const trackScroll = (event: UIEvent<HTMLDivElement>) => {
    const track = event.currentTarget;
    const center = track.getBoundingClientRect().left + track.clientWidth / 2;
    let nearest = 0;
    let nearestDistance = Infinity;
    Array.from(track.children).forEach((child, childIndex) => {
      const box = child.getBoundingClientRect();
      const distance = Math.abs(box.left + box.width / 2 - center);
      if (distance < nearestDistance) {
        nearest = childIndex;
        nearestDistance = distance;
      }
    });
    setIndex(nearest);
  };

  return { index, planGridRef, goToPlan, trackScroll };
}

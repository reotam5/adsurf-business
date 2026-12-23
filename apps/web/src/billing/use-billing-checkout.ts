import { useCallback, useState } from "react";
import { billing, type BillingCatalog } from "../api";
import { onboarding } from "../onboarding-api";
import { rememberCanvasDestination } from "../onboarding-continuation";
import { type PlanInterval } from "../plan-pricing";
import { toast } from "../toasts";
import type { Translate } from "./types";

/** What the embedded Stripe checkout needs to mount, plus where focus should return. */
export type EmbeddedCheckout = {
  clientSecret: string;
  publishableKey: string;
  packSessionId?: string | null;
  planSession?: { sessionId: string; itemKey: string } | null;
  opener?: HTMLElement | null;
};

/**
 * Starting a purchase: the onboarding gate, the checkout session, and the embedded modal
 * that opens for it. The CTA that started it keeps its identity so focus can return there.
 */
export function useBillingCheckout(input: {
  userId: string;
  intended: string | null;
  interval: PlanInterval;
  catalog: BillingCatalog | null;
  onNeedsSurvey: () => void;
  t: Translate;
}) {
  const { userId, intended, interval, catalog, onNeedsSurvey, t } = input;
  const [busy, setBusy] = useState("");
  const [embedded, setEmbedded] = useState<EmbeddedCheckout | null>(null);
  // Stable identity: the modal effect depends on onClose; an inline arrow would re-run
  // initEmbeddedCheckout on every parent render and thrash the Stripe mount.
  const closeEmbedded = useCallback(() => setEmbedded(null), []);

  const buy = async (itemKey: string, invoker?: HTMLElement | null) => {
    // Focus-restore handoff: setBusy below disables the invoking CTA while it still holds
    // focus, dropping focus to BODY before the modal mounts. Prefer the explicit invoker
    // (click event currentTarget): document.activeElement is unreliable here (Safari /
    // non-focusing mouse buttons); BODY and the root element are rejected, never claimed -
    // null keeps the existing no-restore behavior.
    const active = document.activeElement;
    const opener =
      invoker ??
      (active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : null);
    setBusy(itemKey);
    try {
      const survey = await onboarding.read();
      if (!survey.completed) {
        onNeedsSurvey();
        return;
      }

      if (intended) rememberCanvasDestination(userId, intended);
      const response = await billing.checkout(itemKey, intended ?? undefined, interval);
      if (response.checkout?.clientSecret && response.checkout.publishableKey) {
        const isPack = catalog?.packs.some((pack) => pack.key === itemKey) ?? false;
        setEmbedded({
          clientSecret: response.checkout.clientSecret,
          publishableKey: response.checkout.publishableKey,
          packSessionId: isPack ? response.checkout.id : null,
          planSession: isPack ? null : { sessionId: response.checkout.id, itemKey },
          opener,
        });
        return;
      }

      if (response.checkout?.url) {
        window.location.href = response.checkout.url;
        return;
      }

      toast(t("決済の準備がまだできていません。"), true);
    } catch (e: any) {
      toast(e.message ?? t("購入手続きを開始できませんでした"), true);
    } finally {
      setBusy("");
    }
  };

  return { busy, embedded, closeEmbedded, buy };
}

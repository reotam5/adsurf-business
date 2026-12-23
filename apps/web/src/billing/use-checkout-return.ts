import { useEffect } from "react";
import { afterCheckoutReturn } from "../checkout-completion";
import { toast } from "../toasts";
import type { Translate } from "./types";

/**
 * Return from an embedded checkout completion (?checkout=success). The credit grant arrives
 * via webhook, which can lag the redirect by a moment, so the balance refetches through the
 * settle window (shared invalidation in useBillingBalance).
 */
export function useCheckoutReturn(t: Translate) {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    const returnedSession = params.get("session_id");
    window.history.replaceState({}, "", "/billing");
    toast(t("購入ありがとうございます。クレジットを反映しています…"));
    // CRD: notifies, then server-verified confirm + honest result.
    afterCheckoutReturn(returnedSession);
  }, []);
}

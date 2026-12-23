import { useEffect } from "react";
import { billing, type BillingBalance } from "../api";
import { clearCanvasDestination } from "../onboarding-continuation";

/**
 * After a purchase completes, send the account on to the canvas it came from. The check
 * re-reads the balance, so a stale plan can never trigger the redirect.
 */
export function usePurchasedRedirect(input: {
  userId: string;
  intended: string | null;
  balance: BillingBalance | null;
}) {
  const { userId, intended, balance } = input;
  useEffect(() => {
    if (!userId || !intended || !balance?.plan?.planKey) return;
    let live = true;
    billing
      .balance()
      .then((fresh) => {
        if (!live) return;
        const until = fresh.plan?.activeUntil ? Date.parse(fresh.plan.activeUntil) : 0;
        if (fresh.plan?.planKey && until > Date.now()) {
          clearCanvasDestination(userId);
          window.location.assign(intended);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [userId, intended, balance]);
}

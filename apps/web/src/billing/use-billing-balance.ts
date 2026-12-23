import { useEffect, useState } from "react";
import type { BillingBalance } from "../api";
import {
  creditsRefreshSignaledRecently,
  loadBalanceOnce,
  onCreditsRefresh,
  refetchBalanceThroughSettle,
} from "../credits-refresh";

/**
 * The account's credit balance and plan. It reloads when the user changes, and when another
 * surface signals a purchase (editor purchase modal, checkout return) it refetches through the
 * same settle window so the page and that surface never disagree.
 */
export function useBillingBalance(userId: string) {
  const [balance, setBalance] = useState<BillingBalance | null>(null);

  useEffect(() => {
    setBalance(null);
    loadBalanceOnce(setBalance);
  }, [userId]);

  useEffect(() => {
    let cancel: (() => void) | null = null;
    const refresh = () => {
      cancel?.();
      cancel = refetchBalanceThroughSettle(setBalance);
    };
    const off = onCreditsRefresh(refresh);
    if (creditsRefreshSignaledRecently()) refresh();
    return () => {
      off();
      cancel?.();
    };
  }, []);

  return { balance, setBalance };
}

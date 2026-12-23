import { useState } from "react";
import { billing } from "../api";

/** Statuses that are a definitive outcome for one change request; anything else is still in flight. */
const SETTLED_STATUSES = [
  "provider_pending",
  "held",
  "verified",
  "verified_awaiting_fulfillment",
  "scheduled",
  "finalized",
  "expired",
];

const MAX_RECONCILE_READS = 15;
const RETRY_DELAY_MS = 1000;

/**
 * Follows one in-flight plan change to a definitive outcome by reconciling its own request id
 * (reads only; it never re-confirms). Fail-closed: a change that never settles keeps the
 * cadence controls disabled with an explicit unknown state, never silently re-enabled.
 */
export function usePlanChangeSettle(refreshCatalog: () => void) {
  const [settling, setSettling] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);

  const settlePlanChange = (id: string) => {
    setSettling(true);
    setOutcomeUnknown(false);
    setRequestId(id);
    let reads = 0;
    const tick = () => {
      const settled = (status: string) => SETTLED_STATUSES.includes(status);
      const giveUpOrRetry = () => {
        if (reads >= MAX_RECONCILE_READS) setOutcomeUnknown(true);
        else setTimeout(tick, RETRY_DELAY_MS);
      };
      billing
        .planChangeReconcile(id)
        .then((response) => {
          reads++;
          const status = String(response?.result?.status ?? response?.change?.status ?? "");
          if (settled(status)) {
            setSettling(false);
            setRequestId(null);
            refreshCatalog();
            return;
          }

          giveUpOrRetry();
        })
        .catch(() => {
          reads++;
          giveUpOrRetry();
        });
    };
    tick();
  };

  return { settling, outcomeUnknown, requestId, settlePlanChange };
}

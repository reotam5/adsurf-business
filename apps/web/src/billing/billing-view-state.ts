import type { BillingBalance, BillingCatalog } from "../api";
import type { PlanInterval } from "../plan-pricing";

/** What the page may offer, all of it declared by the server rather than inferred here. */
export type BillingViewState = {
  purchasesEnabled: boolean;
  purchaseNote: string | null;
  catalogReady: boolean;
  bothEmpty: boolean;
  actionablePlan: boolean;
  showPackPrerequisite: boolean;
  planNote: string | null;
};

const nonEmptyNote = (note: unknown): string | null => (typeof note === "string" && note.trim() ? note : null);

export function billingViewState(input: {
  catalog: BillingCatalog | null;
  loading: boolean;
  failed: boolean;
  interval: PlanInterval;
  balance: BillingBalance | null;
}): BillingViewState {
  const { catalog, loading, failed, interval, balance } = input;
  const ready = !loading && !failed ? catalog : null;
  const purchasesEnabled = catalog?.purchasesEnabled === true;
  const actionablePlan =
    ready !== null &&
    purchasesEnabled &&
    ready.plans.some(
      (plan) => plan.available !== false && (plan.currency !== "usd" || plan.intervals?.[interval]?.available === true),
    );
  return {
    purchasesEnabled,
    purchaseNote: nonEmptyNote(catalog?.purchaseNote),
    catalogReady: ready !== null,
    bothEmpty: ready !== null && ready.plans.length === 0 && ready.packs.length === 0,
    actionablePlan,
    showPackPrerequisite:
      ready !== null && ready.packs.length > 0 && balance !== null && !balance.plan?.planKey && actionablePlan,
    planNote:
      ready?.plans.find((plan) => plan.available === false && nonEmptyNote(plan.purchaseNote))?.purchaseNote ?? null,
  };
}

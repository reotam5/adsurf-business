import type { BillingCatalog } from "./api";

export type BillingPlan = BillingCatalog["plans"][number];

export type PlanInterval = "month" | "year";

export type PlanSaleOffer = NonNullable<BillingPlan["intervals"]>[PlanInterval];

/** Cents as a display price; whole-dollar amounts drop the cents. */
export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);
}

export const gigabytes = (bytes: number) => Math.round(bytes / 2 ** 30);

export type PlanPricing = {
  /** The offer for the selected interval, when the server publishes one. */
  sale: PlanSaleOffer | undefined;
  /** The struck-through "was" price per month, in cents. */
  compareMinor: number | null;
  /** Whole-percent discount against the compare price. */
  discountPercent: number;
  /** What a year saves against twelve monthly charges, in cents. */
  annualSavingsMinor: number;
};

/** The price story for one plan at one billing interval. */
export function planPricing(plan: BillingPlan, interval: PlanInterval): PlanPricing {
  const sale = plan.intervals?.[interval];
  const compareMinor = sale?.compareMonthlyMinor ?? null;
  const monthly = plan.intervals?.month;
  const discountPercent =
    sale && compareMinor && compareMinor > sale.monthlyEquivalentMinor
      ? Math.floor(((compareMinor - sale.monthlyEquivalentMinor) * 100) / compareMinor)
      : 0;
  const annualSavingsMinor =
    sale && interval === "year" && monthly ? Math.max(0, monthly.amountMinor * 12 - sale.amountMinor) : 0;
  return { sale, compareMinor, discountPercent, annualSavingsMinor };
}

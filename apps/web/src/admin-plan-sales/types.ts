/** Plan sale terms as the API stores them: prices in cents, credits as whole numbers. */
export type PlanSaleTerms = {
  currency: "usd";
  monthlyPriceCents: number;
  annualMonthlyPriceCents: number;
  monthlyCompareCents: number | null;
  annualMonthlyCompareCents: number | null;
  monthlyCredits: number | null;
  annualMonthlyCredits: number | null;
};

/** One saved revision of a plan's terms. */
export type PlanSale = {
  id: string;
  version: number;
  terms: PlanSaleTerms;
};

/** The three revisions a plan can have at once, as the admin endpoint returns them. */
export type PlanSaleRow = {
  planKey: string;
  published: PlanSale | null;
  draft: PlanSale | null;
  publishing: PlanSale | null;
};

/** The editable terms, without the fixed currency field. */
export type PlanSaleFieldKey = keyof Omit<PlanSaleTerms, "currency">;

/**
 * One row of the admin form. `unit` says how the stored value is typed:
 * price fields are stored in cents and typed in dollars, credits are typed as they are.
 */
export type PlanSaleField = {
  key: PlanSaleFieldKey;
  label: string;
  unit: "cents" | "credits";
  optional: boolean;
};

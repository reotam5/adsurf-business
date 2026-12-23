import type { PlanSaleField, PlanSaleFieldKey, PlanSaleRow, PlanSaleTerms } from "./types";

/** Display names for the three plan tiers, in tier order. */
export const PLAN_TIER_LABELS: Record<string, string> = {
  plan_intro: "STARTER",
  plan_mid: "PRO",
  plan_pro: "MAX",
};

/** The admin form fields, in the order they are shown. */
export const PLAN_SALE_FIELDS: PlanSaleField[] = [
  { key: "monthlyPriceCents", label: "月払い 価格 $", unit: "cents", optional: false },
  { key: "monthlyCompareCents", label: "月払い 比較価格 $（任意）", unit: "cents", optional: true },
  { key: "annualMonthlyPriceCents", label: "年払い 月額 $", unit: "cents", optional: false },
  { key: "annualMonthlyCompareCents", label: "年払い 比較価格 $（任意）", unit: "cents", optional: true },
  { key: "monthlyCredits", label: "月払い 毎月のクレジット", unit: "credits", optional: true },
  { key: "annualMonthlyCredits", label: "年払い 毎月のクレジット", unit: "credits", optional: true },
];

/** Typed values for one plan: dollars for price fields, whole numbers for credits. */
export type PlanSaleInputs = Record<PlanSaleFieldKey, string>;

export const EMPTY_PLAN_SALE_INPUTS: PlanSaleInputs = {
  monthlyPriceCents: "",
  monthlyCompareCents: "",
  annualMonthlyPriceCents: "",
  annualMonthlyCompareCents: "",
  monthlyCredits: "",
  annualMonthlyCredits: "",
};

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/** Cents to a display price, e.g. 1999 -> "$19.99". */
export const formatUsd = (cents: number) => USD.format(cents / 100);

/** One typed value for a field, as the form shows it. */
function inputValue(field: PlanSaleField, terms: PlanSaleTerms | undefined): string {
  const stored = terms?.[field.key] ?? null;
  if (stored === null) return "";
  return String(field.unit === "cents" ? Number(stored) / 100 : Number(stored));
}

/** The form values for one plan, preferring the draft over the published terms. */
export function inputsFromTerms(terms: PlanSaleTerms | undefined): PlanSaleInputs {
  const inputs = { ...EMPTY_PLAN_SALE_INPUTS };
  for (const field of PLAN_SALE_FIELDS) inputs[field.key] = inputValue(field, terms);
  return inputs;
}

/** The form values for every plan row, keyed by plan. */
export function inputsFromRows(rows: PlanSaleRow[]): Record<string, PlanSaleInputs> {
  return Object.fromEntries(rows.map((row) => [row.planKey, inputsFromTerms((row.draft ?? row.published)?.terms)]));
}

const DOLLARS = /^\d+(\.\d{1,2})?$/;
const WHOLE_NUMBER = /^\d+$/;

function validate(field: PlanSaleField, value: string) {
  if (value === "" && field.optional) return;
  const valid = (field.unit === "cents" ? DOLLARS : WHOLE_NUMBER).test(value) && Number(value) > 0;
  if (!valid) throw Error("価格は小数点以下2桁まで、クレジットは正の整数で入力してください。");
}

function toStoredValue(field: PlanSaleField, value: string): number | null {
  if (value === "") return null;
  return field.unit === "cents" ? Math.round(Number(value) * 100) : Number(value);
}

/** Validates the typed values and turns them into the terms the draft endpoint expects. */
export function termsFromInputs(inputs: PlanSaleInputs): PlanSaleTerms {
  const stored = {} as Record<PlanSaleFieldKey, number | null>;
  for (const field of PLAN_SALE_FIELDS) {
    const value = inputs[field.key] ?? "";
    validate(field, value);
    stored[field.key] = toStoredValue(field, value);
  }

  // Validation above guarantees the two required price fields are numbers here.
  return { currency: "usd", ...stored } as PlanSaleTerms;
}

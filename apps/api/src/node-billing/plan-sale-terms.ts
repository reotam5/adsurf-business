import { BillingError } from "./errors.js";
export type SaleInterval = "month" | "year";

export type PlanSaleTerms = {
  currency: "usd";
  monthlyPriceCents: number;
  annualMonthlyPriceCents: number;
  monthlyCompareCents: number | null;
  annualMonthlyCompareCents: number | null;
  monthlyCredits: number | null;
  annualMonthlyCredits: number | null;
};

const fields = [
  "currency",
  "monthlyPriceCents",
  "annualMonthlyPriceCents",
  "monthlyCompareCents",
  "annualMonthlyCompareCents",
  "monthlyCredits",
  "annualMonthlyCredits",
];

export function validatePlanSaleTerms(raw: unknown, publish = false): PlanSaleTerms {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !fields.includes(k)))
    throw new BillingError("invalid_sale_terms", "プランの入力内容を確認してください。", 400);
  const x = raw as Record<string, unknown>;
  if (x.currency !== "usd")
    throw new BillingError("invalid_currency", "新しいプラン価格はUSDで入力してください。", 400);
  for (const k of fields.filter((k) => k !== "currency")) {
    const n = x[k],
      optional = k.includes("Compare") || k.includes("Credits");
    if (n === null && optional && (!publish || k.includes("Compare"))) continue;
    if (!Number.isSafeInteger(n) || Number(n) <= 0 || Number(n) > 100000000)
      throw new BillingError("invalid_sale_terms", "金額とクレジットは正の整数で入力してください。", 400);
  }

  if (Number(x.annualMonthlyPriceCents) * 12 > 100000000)
    throw new BillingError("invalid_sale_terms", "年額が上限を超えています。", 400);
  // A comparison is optional and interval-specific. It is never converted into a renewal-price promise.
  for (const [compare, price] of [
    ["monthlyCompareCents", "monthlyPriceCents"],
    ["annualMonthlyCompareCents", "annualMonthlyPriceCents"],
  ])
    if (x[compare] !== null && Number(x[compare]) <= Number(x[price]))
      throw new BillingError("invalid_compare_price", "比較価格は販売価格より高くしてください。", 400);
  return Object.fromEntries(fields.map((k) => [k, x[k]])) as PlanSaleTerms;
}

export function intervalSaleTerms(terms: PlanSaleTerms, interval: SaleInterval) {
  if (interval !== "month" && interval !== "year")
    throw new BillingError("invalid_interval", "請求間隔を確認してください。", 400);
  const annual = interval === "year",
    monthlyPriceCents = annual ? terms.annualMonthlyPriceCents : terms.monthlyPriceCents;
  return {
    currency: terms.currency,
    interval,
    amountMinor: monthlyPriceCents * (annual ? 12 : 1),
    monthlyEquivalentMinor: monthlyPriceCents,
    compareMonthlyMinor: annual ? terms.annualMonthlyCompareCents : terms.monthlyCompareCents,
    monthlyCredits: annual ? terms.annualMonthlyCredits : terms.monthlyCredits,
  };
}

// Calendar-month credit periods are anchored to the paid subscription start in UTC.
// Clamp short months to their last day WITHOUT drifting the original day on later months.
export function subscriptionCreditMonth(anchor: Date, index: number): Date {
  if (!Number.isFinite(anchor.getTime()) || !Number.isSafeInteger(index) || index < 0)
    throw new BillingError("invalid_credit_period", "付与期間を確認できません。", 409);
  const y = anchor.getUTCFullYear(),
    m = anchor.getUTCMonth() + index,
    day = anchor.getUTCDate();
  const end = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      y,
      m,
      Math.min(day, end),
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      anchor.getUTCSeconds(),
      anchor.getUTCMilliseconds(),
    ),
  );
}

export function dueCreditMonth(anchor: Date, paidThrough: Date, now: Date) {
  if (
    !Number.isFinite(paidThrough.getTime()) ||
    !Number.isFinite(now.getTime()) ||
    paidThrough <= anchor ||
    now < anchor ||
    now >= paidThrough
  )
    return null;
  let index = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + now.getUTCMonth() - anchor.getUTCMonth();
  if (subscriptionCreditMonth(anchor, index) > now) index--;
  const start = subscriptionCreditMonth(anchor, index),
    end = new Date(Math.min(subscriptionCreditMonth(anchor, index + 1).getTime(), paidThrough.getTime()));
  return { index, start, end };
}

export function salePeriodBindingError(
  line: any,
  anchorEpoch: number,
  interval: SaleInterval,
): "sale_period_mismatch" | "sale_calendar_period_mismatch" | null {
  const start = Number(line?.period?.start),
    end = Number(line?.period?.end),
    anchor = Number(anchorEpoch);
  const maxDays = interval === "year" ? 367 : 32;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(anchor) ||
    end <= start ||
    end - start > maxDays * 86400 ||
    anchor > start ||
    anchor <= 0
  )
    return "sale_period_mismatch";
  const base = new Date(anchor * 1000),
    st = new Date(start * 1000),
    index = (st.getUTCFullYear() - base.getUTCFullYear()) * 12 + st.getUTCMonth() - base.getUTCMonth();
  if (
    subscriptionCreditMonth(base, index).getTime() !== start * 1000 ||
    subscriptionCreditMonth(base, index + (interval === "year" ? 12 : 1)).getTime() !== end * 1000 ||
    (interval === "year" && index % 12 !== 0)
  )
    return "sale_calendar_period_mismatch";
  return null;
}

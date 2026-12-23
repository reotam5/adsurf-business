import { formatUsd, PLAN_TIER_LABELS } from "./plan-sale-fields";
import type { PlanSale } from "./types";

const compareLabel = (cents: number | null) => (cents === null ? "なし" : formatUsd(cents));

/** The confirmation text shown before a draft becomes the published terms. */
export function publishConfirmationText(planKey: string, sale: PlanSale): string {
  const terms = sale.terms;
  const monthly = `月払い ${formatUsd(terms.monthlyPriceCents)} / 月、比較 ${compareLabel(terms.monthlyCompareCents)}、${
    terms.monthlyCredits ?? "未設定"
  } クレジット/月`;
  const annual = `年払い ${formatUsd(terms.annualMonthlyPriceCents)} / 月、年額 ${formatUsd(
    terms.annualMonthlyPriceCents * 12,
  )}、比較 ${compareLabel(terms.annualMonthlyCompareCents)}、${terms.annualMonthlyCredits ?? "未設定"} クレジット/月`;
  return [
    `${PLAN_TIER_LABELS[planKey]} v${sale.version}`,
    monthly,
    annual,
    "新しい購入にのみ適用されます。既存の加入者は変わりません。公開しますか?",
  ].join("\n");
}

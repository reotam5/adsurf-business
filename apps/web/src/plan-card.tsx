import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { type BillingCatalog } from "./api";
import { PlanBenefits } from "./plan-benefits";
import { formatUsd, planPricing, type PlanInterval } from "./plan-pricing";

export const PLAN_LABELS: Record<string, string> = { plan_intro: "STARTER", plan_mid: "PRO", plan_pro: "MAX" };
export const RECOMMENDED_PLAN = "plan_mid";

type PlanCardProps = {
  plan: BillingCatalog["plans"][number];
  interval?: PlanInterval;
  current?: boolean;
  recommended?: boolean;
  selected?: boolean;
  busy?: boolean;
  processing?: boolean;
  available?: boolean;
  ctaLabel?: string;
  onSelect: (e: MouseEvent<HTMLButtonElement>) => void;
};

/** One plan in the pricing grid: price, discount, call to action and benefits. */
export function PlanCard({
  plan,
  interval = "month",
  current = false,
  recommended = false,
  busy = false,
  processing = false,
  available = true,
  ctaLabel,
  onSelect,
}: PlanCardProps) {
  const { t } = useTranslation();
  if (plan.currency !== "usd") return null;
  const { sale, compareMinor, discountPercent, annualSavingsMinor } = planPricing(plan, interval);

  const ctaText = () => {
    if (processing) return t("処理中…");
    if (current) return t("加入中");
    if (available && sale?.available) return ctaLabel ?? t("このプランを選択");
    return t("準備中");
  };

  return (
    <div id={`plan-${plan.key}`} className={`card plan-card val-usd-card ${recommended ? "recommended" : ""}`}>
      {recommended && <span className="plan-badge">{t("おすすめ")}</span>}
      {current && <span className="plan-current">{t("加入中")}</span>}
      <span className="plan-name">{PLAN_LABELS[plan.key]}</span>
      <span className="val-plan-line">{t(`val.tag.${plan.key}`)}</span>
      {sale ? (
        <>
          <div className={`val-price-area${annualSavingsMinor > 0 ? " has-savings" : ""}`}>
            {discountPercent > 0 && <span className="val-percent">{discountPercent}% OFF</span>}
            <s className={`val-compare${discountPercent ? "" : " val-compare-empty"}`}>
              {discountPercent ? formatUsd(compareMinor ?? 0) : "$0"}
            </s>
            <div className="val-price-row">
              <span className="plan-price">{formatUsd(sale.monthlyEquivalentMinor)}</span>
              <span className="per">{t(" / 月")}</span>
            </div>
            <p className="val-billnote">
              {interval === "year" ? t("val.annualBill", { amount: formatUsd(sale.amountMinor) }) : t("月払い")} ·{" "}
              {t("val.tax")}
            </p>
          </div>
          <button
            className={`btn plan-cta ${recommended ? "btn-primary" : ""}`}
            disabled={busy || current || !available || !sale.available}
            onClick={onSelect}
          >
            {ctaText()}
          </button>
        </>
      ) : (
        <p role="status">{t("準備中")}</p>
      )}
      <PlanBenefits plan={plan} sale={sale} />
    </div>
  );
}

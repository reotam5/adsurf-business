import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { gigabytes, type BillingPlan, type PlanSaleOffer } from "./plan-pricing";

type BenefitRowProps = {
  /** False renders the crossed-out, "not included" form of the row. */
  included?: boolean;
  title: ReactNode;
  description?: ReactNode;
};

/** One benefit line in a plan card. */
function BenefitRow({ included = true, title, description }: BenefitRowProps) {
  const { t } = useTranslation();
  return (
    <li className={included ? "" : "val-benefit-unavailable"}>
      <span className={included ? "val-benefit-mark" : "val-benefit-cross"} aria-hidden="true">
        {included ? "" : "×"}
      </span>
      <div>
        <b>
          {included ? (
            title
          ) : (
            <>
              <span className="sr-only">{t("val.notIncluded")}: </span>
              <s>{title}</s>
            </>
          )}
        </b>
        {description && <p>{description}</p>}
      </div>
    </li>
  );
}

/** The benefits list under a plan card's price. */
export function PlanBenefits({ plan, sale }: { plan: BillingPlan; sale: PlanSaleOffer | undefined }) {
  const { t } = useTranslation();
  const freeImageModels = plan.freeImageModels ?? [];
  return (
    <ul className="val-benefits">
      {sale && (
        <BenefitRow
          title={t("{{credits}} クレジット / 月", { credits: sale.monthlyCredits.toLocaleString() })}
          description={
            <>
              {t("最大 {{count}} 枚の画像 · {{model}} ({{settings}})", {
                count: sale.imageExample.count.toLocaleString(),
                model: sale.imageExample.model,
                settings: sale.imageExample.settings,
              })}
              <br />
              {t("または最大 {{count}} 本の動画 · {{model}} ({{settings}})", {
                count: sale.videoExample.count.toLocaleString(),
                model: sale.videoExample.model,
                settings: sale.videoExample.settings,
              })}
            </>
          }
        />
      )}
      {freeImageModels.length > 0 && (
        <BenefitRow
          title={t("val.unlimitedBenefit")}
          description={
            <>
              {t("val.selectedModels")}: {freeImageModels.map((model) => model.label).join(", ")}
            </>
          }
        />
      )}
      <BenefitRow title={t("val.seedanceAccess")} />
      <BenefitRow
        title={`${gigabytes(plan.storageQuotaBytes)} GB ${t("val.storage")}`}
        description={t("val.storageDescription")}
      />
      <BenefitRow included={!!plan.mcpAccess} title={t("val.mcp")} description={t("val.mcpDescription")} />
      <BenefitRow included={!!plan.maxPreview} title={t("val.advancedAccess")} />
    </ul>
  );
}

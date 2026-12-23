import { useTranslation } from "react-i18next";
import type { RefObject, UIEvent } from "react";
import type { BillingCatalog } from "../api";
import { PLAN_LABELS, PlanCard } from "../plan-card";
import { type PlanInterval } from "../plan-pricing";
import { planCardState } from "./billing-plan-change-copy";
import { localizeBillingNote } from "./billing-notes";
import { CurrentPlanNote } from "./current-plan-note";

type PlansSectionProps = {
  catalog: BillingCatalog;
  interval: PlanInterval;
  onIntervalChange: (interval: PlanInterval) => void;
  purchasesEnabled: boolean;
  bothEmpty: boolean;
  planNote: string | null;
  selectedPlan: string | null;
  currentPlanKey: string | null;
  currentInterval: PlanInterval | null;
  activePlan: boolean;
  pendingChange: BillingCatalog["planChangePending"];
  pendingDate: string | null;
  planChangesEnabled: boolean;
  planChangeUnavailable: BillingCatalog["planChangeUnavailable"];
  showCurrentPlanNote: boolean;
  busy: string;
  settling: boolean;
  settleUnknown: boolean;
  carouselIndex: number;
  goToPlan: (index: number) => void;
  gridRef: RefObject<HTMLDivElement | null>;
  onTrackScroll: (event: UIEvent<HTMLDivElement>) => void;
  onCadenceChange: () => void;
  onRetrySettle: () => void;
  onPurchase: (planKey: string, opener: HTMLElement) => void;
  onRequestChange: (target: { key: string; interval: PlanInterval }) => void;
};

/** The plans section: heading, current-plan line, interval toggle and the plan carousel. */
export function PlansSection(props: PlansSectionProps) {
  const { t } = useTranslation();
  const {
    catalog,
    interval,
    onIntervalChange,
    purchasesEnabled,
    bothEmpty,
    planNote,
    selectedPlan,
    currentPlanKey,
    currentInterval,
    activePlan,
    pendingChange,
    pendingDate,
    planChangesEnabled,
    planChangeUnavailable,
    showCurrentPlanNote,
    busy,
    settling,
    settleUnknown,
    carouselIndex,
    goToPlan,
    gridRef,
    onTrackScroll,
    onCadenceChange,
    onRetrySettle,
    onPurchase,
    onRequestChange,
  } = props;
  const hasUsdPlans = catalog.plans.some((plan) => plan.currency === "usd");

  return (
    <section className="billing-section" id="billing-plans">
      <h2 className="section-title">{t("プラン")}</h2>
      {catalog.plans.length > 0 && (
        <p className="billing-section-desc">{t("継続的に制作する方におすすめ。クレジット単価がお得になります。")}</p>
      )}
      {planNote && purchasesEnabled && <p className="billing-note">{localizeBillingNote(planNote, t)}</p>}
      {showCurrentPlanNote && currentPlanKey && (
        <CurrentPlanNote
          currentPlanKey={currentPlanKey}
          currentInterval={currentInterval}
          planChangesEnabled={planChangesEnabled}
          planChangeUnavailable={planChangeUnavailable}
          pendingChange={pendingChange}
          pendingDate={pendingDate}
          busy={!!busy}
          settling={settling}
          settleUnknown={settleUnknown}
          onChangeInterval={onCadenceChange}
          onRetrySettle={onRetrySettle}
        />
      )}
      {catalog.plans.length === 0 ? (
        bothEmpty ? null : (
          <p className="billing-note" role="status">
            {t("表示できるプランはありません。")}
          </p>
        )
      ) : (
        <>
          {hasUsdPlans && (
            <div className="val-billing-toggle" role="group" aria-label={t("支払い間隔")}>
              {(["month", "year"] as const).map((option) => (
                <button
                  key={option}
                  className={interval === option ? "active" : ""}
                  aria-pressed={interval === option}
                  onClick={() => onIntervalChange(option)}
                >
                  {t(option === "year" ? "年払い" : "月払い")}
                </button>
              ))}
            </div>
          )}
          {hasUsdPlans && (
            <nav className="val-carousel-controls" aria-label={t("val.comparePlans")}>
              <button
                type="button"
                disabled={carouselIndex === 0}
                aria-label={t("val.previousPlan")}
                onClick={() => goToPlan(carouselIndex - 1)}
              >
                ‹
              </button>
              <span>{t("val.swipeCompare")}</span>
              <button
                type="button"
                disabled={carouselIndex === catalog.plans.length - 1}
                aria-label={t("val.nextPlan")}
                onClick={() => goToPlan(carouselIndex + 1)}
              >
                ›
              </button>
            </nav>
          )}
          <div ref={gridRef} onScroll={onTrackScroll} className={`plan-grid${hasUsdPlans ? " val-usd-grid" : ""}`}>
            {catalog.plans.map((plan) => {
              const state = planCardState({
                plan,
                interval,
                currentPlanKey,
                currentInterval,
                activePlan,
                planChangesEnabled,
                pendingChange,
                settling,
                purchasesEnabled,
                t,
              });
              return (
                <PlanCard
                  key={plan.key}
                  plan={plan}
                  interval={interval}
                  recommended={state.recommended}
                  current={state.current}
                  selected={selectedPlan === plan.key}
                  available={state.available}
                  busy={!!busy || state.changeBlocked}
                  processing={busy === plan.key}
                  ctaLabel={state.ctaLabel}
                  onSelect={(e) => {
                    if (state.changeable) onRequestChange({ key: plan.key, interval });
                    else if (!state.changeBlocked) onPurchase(plan.key, e.currentTarget);
                  }}
                />
              );
            })}
          </div>
          {hasUsdPlans && (
            <div className="val-carousel-position">
              <div className="val-carousel-dots">
                {catalog.plans.map((plan, index) => (
                  <button
                    type="button"
                    key={plan.key}
                    className={carouselIndex === index ? "active" : ""}
                    aria-label={t("val.showPlan", { plan: PLAN_LABELS[plan.key] })}
                    aria-pressed={carouselIndex === index}
                    onClick={() => goToPlan(index)}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <p aria-live="polite">
                {carouselIndex + 1} / {catalog.plans.length} · {PLAN_LABELS[catalog.plans[carouselIndex]?.key ?? ""]}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

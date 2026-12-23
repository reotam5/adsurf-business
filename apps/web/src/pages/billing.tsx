import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { authClient } from "../auth";
import { billing } from "../api";
import { billingViewState } from "../billing/billing-view-state";
import { pendingChangeDate } from "../billing/billing-format";
import { PLAN_RANK } from "../billing/billing-plan-change-copy";
import { localizeBillingNote } from "../billing/billing-notes";
import { BillingFaq } from "../billing/billing-faq";
import { CatalogStatus } from "../billing/catalog-status";
import { PacksSection } from "../billing/packs-section";
import { PlansSection } from "../billing/plans-section";
import { useBillingBalance } from "../billing/use-billing-balance";
import { useBillingCatalog } from "../billing/use-billing-catalog";
import { useBillingCheckout } from "../billing/use-billing-checkout";
import { useCheckoutReturn } from "../billing/use-checkout-return";
import { usePlanCarousel } from "../billing/use-plan-carousel";
import { usePlanChangeSettle } from "../billing/use-plan-change-settle";
import { usePurchasedRedirect } from "../billing/use-purchased-redirect";
import { useRetryFocus } from "../billing/use-retry-focus";
import { refetchBalanceThroughSettle, loadBalanceOnce } from "../credits-refresh";
import { EmbeddedCheckoutModal } from "../embedded-checkout";
import { readCanvasDestination, safeCanvasDestination } from "../onboarding-continuation";
import { SurveyPages } from "../onboarding-survey";
import { PlanChangeDialog } from "../plan-change";
import { type PlanInterval } from "../plan-pricing";

// Display tier names by catalog key (server nameJa stays the admin-facing label).
export { PLAN_LABELS, RECOMMENDED_PLAN } from "../plan-card";

export const PACK_LABELS: Record<string, string> = { pack_small: "SMALL", pack_medium: "MEDIUM", pack_large: "LARGE" };

export { EmbeddedCheckoutModal } from "../embedded-checkout";

/** Plans, credit packs and the billing FAQ for the signed-in account. */
export function BillingPage() {
  const session = authClient.useSession();
  const userId = session.data?.user?.id ?? "";
  const { t, i18n } = useTranslation();
  const ja = i18n.language.startsWith("ja");
  const [needsSurvey, setNeedsSurvey] = useState(false);
  const [selectedPlan] = useState(() => new URLSearchParams(window.location.search).get("plan"));
  const [interval, setBillingInterval] = useState<PlanInterval>("year");
  const [changeTarget, setChangeTarget] = useState<{ key: string; interval: PlanInterval } | null>(null);
  const intended =
    safeCanvasDestination(new URLSearchParams(window.location.search).get("next")) ?? readCanvasDestination(userId);

  const {
    catalog,
    setCatalog,
    loading: catalogLoading,
    failed: catalogErr,
    reload: loadCatalog,
  } = useBillingCatalog(userId);
  const { balance, setBalance } = useBillingBalance(userId);
  const currentPlanKey = balance?.plan?.planKey ?? null;
  const { index: carousel, planGridRef, goToPlan, trackScroll } = usePlanCarousel(catalog, currentPlanKey);

  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const billingHeadingRef = useRef<HTMLHeadingElement>(null);
  const retainRetryFocus = useRetryFocus({
    owner: userId,
    loading: catalogLoading,
    retryButtonRef,
    headingRef: billingHeadingRef,
  });

  const refreshCatalog = () => {
    billing
      .catalog()
      .then(setCatalog)
      .catch(() => {});
  };
  const {
    settling: changeSettling,
    outcomeUnknown: changeSettleUnknown,
    requestId: settleRequestId,
    settlePlanChange,
  } = usePlanChangeSettle(refreshCatalog);

  const { busy, embedded, closeEmbedded, buy } = useBillingCheckout({
    userId,
    intended,
    interval,
    catalog,
    onNeedsSurvey: () => setNeedsSurvey(true),
    t,
  });

  usePurchasedRedirect({ userId, intended, balance });
  useCheckoutReturn(t);

  if (needsSurvey) return <SurveyPages key={userId} onComplete={() => setNeedsSurvey(false)} />;

  const view = billingViewState({ catalog, loading: catalogLoading, failed: catalogErr, interval, balance });
  const credits = balance?.balance?.balance ?? null;
  const activePlan =
    !!currentPlanKey && !!balance?.plan?.activeUntil && Date.parse(balance.plan.activeUntil) > Date.now();
  const currentInterval =
    catalog?.planChangeInterval === "month" || catalog?.planChangeInterval === "year"
      ? catalog.planChangeInterval
      : null;
  const pendingChange = catalog?.planChangePending;
  const pendingDate = pendingChangeDate(pendingChange, ja);
  const showCurrentPlanNote = !!catalog && activePlan && !!currentPlanKey && Object.hasOwn(PLAN_RANK, currentPlanKey);

  const changeCadence = () => {
    if (!currentPlanKey) return;
    setChangeTarget({ key: currentPlanKey, interval: currentInterval === "year" ? "month" : "year" });
  };
  const retrySettle = () => {
    if (settleRequestId) settlePlanChange(settleRequestId);
  };

  return (
    <div className="billing">
      <style>{`.billing-catalog-status button:focus-visible{outline:2px solid var(--ap-ink);outline-offset:3px}`}</style>
      <h1 ref={billingHeadingRef} tabIndex={-1} className="page-title">
        {t("料金・クレジット")}
      </h1>
      {view.catalogReady && catalog && catalog.plans.length > 0 && (
        <p className="billing-sub">{t("制作スタイルに合わせて、お好きなプランをお選びください。")}</p>
      )}

      <div className="billing-balance">
        <span className="bal-label">{t("現在の残高")}</span>
        <span className="bal-num">{credits === null ? "—" : credits.toLocaleString("ja-JP")}</span>
        <span className="bal-unit">{t("クレジット")}</span>
      </div>

      {(catalogErr || catalogLoading) && (
        <CatalogStatus
          failed={catalogErr}
          loading={catalogLoading}
          retryButtonRef={retryButtonRef}
          onRetry={() => {
            retainRetryFocus();
            void loadCatalog();
          }}
        />
      )}
      {view.bothEmpty && (
        <p className="billing-note" role="status">
          {t("表示できるプランやクレジットパックはありません。")}
        </p>
      )}
      {view.catalogReady && !view.purchasesEnabled && (
        <p className="billing-note">
          {view.purchaseNote ? localizeBillingNote(view.purchaseNote, t) : t("現在、購入手続きは準備中です。")}
        </p>
      )}

      {view.catalogReady && !view.bothEmpty && catalog && (
        <PacksSection
          packs={catalog.packs}
          balance={balance}
          purchasesEnabled={view.purchasesEnabled}
          showPackPrerequisite={view.showPackPrerequisite}
          busy={busy}
          onPurchase={(packKey, opener) => void buy(packKey, opener)}
        />
      )}

      {view.catalogReady && (!view.bothEmpty || activePlan) && catalog && (
        <PlansSection
          catalog={catalog}
          interval={interval}
          onIntervalChange={setBillingInterval}
          purchasesEnabled={view.purchasesEnabled}
          bothEmpty={view.bothEmpty}
          planNote={view.planNote}
          selectedPlan={selectedPlan}
          currentPlanKey={currentPlanKey}
          currentInterval={currentInterval}
          activePlan={activePlan}
          pendingChange={pendingChange}
          pendingDate={pendingDate}
          planChangesEnabled={catalog.planChangesEnabled === true}
          planChangeUnavailable={catalog.planChangeUnavailable}
          showCurrentPlanNote={showCurrentPlanNote}
          busy={busy}
          settling={changeSettling}
          settleUnknown={changeSettleUnknown}
          carouselIndex={carousel}
          goToPlan={goToPlan}
          gridRef={planGridRef}
          onTrackScroll={trackScroll}
          onCadenceChange={changeCadence}
          onRetrySettle={retrySettle}
          onPurchase={(planKey, opener) => void buy(planKey, opener)}
          onRequestChange={setChangeTarget}
        />
      )}

      {changeTarget && (
        <PlanChangeDialog
          targetKey={changeTarget.key}
          interval={changeTarget.interval}
          userId={userId}
          samePlanHint={changeTarget.key === currentPlanKey}
          onClose={(inFlight, requestId) => {
            setChangeTarget(null);
            if (inFlight && requestId) settlePlanChange(requestId);
            else refreshCatalog();
          }}
          onSettled={() => {
            loadBalanceOnce(setBalance);
            refetchBalanceThroughSettle(setBalance);
            refreshCatalog();
          }}
        />
      )}

      {embedded && (
        <EmbeddedCheckoutModal
          clientSecret={embedded.clientSecret}
          publishableKey={embedded.publishableKey}
          packSessionId={embedded.packSessionId}
          planSession={embedded.planSession}
          onClose={closeEmbedded}
          returnFocusTo={embedded.opener ?? null}
        />
      )}

      <BillingFaq />
    </div>
  );
}

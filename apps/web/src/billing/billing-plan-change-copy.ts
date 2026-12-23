import type { BillingCatalog } from "../api";
import { PLAN_LABELS, RECOMMENDED_PLAN } from "../plan-card";
import type { BillingPlan, PlanInterval } from "../plan-pricing";
import type { Translate } from "./types";

/** Tier order, used to tell an upgrade from a downgrade and to reject unknown plans. */
export const PLAN_RANK: Record<string, number> = { plan_intro: 0, plan_mid: 1, plan_pro: 2 };

export const planLabel = (planKey: string) => PLAN_LABELS[planKey] ?? planKey;

/** What the pending change will do, in the reader's language. */
export function pendingChangeMessage(input: {
  pendingChange: NonNullable<BillingCatalog["planChangePending"]>;
  currentPlanKey: string;
  pendingDate: string | null;
  t: Translate;
}): string {
  const { pendingChange, currentPlanKey, pendingDate, t } = input;
  if (pendingChange.status === "unknown") return t("変更の状態を確認できないため、間隔の変更は利用できません。");
  if (pendingChange.status !== "scheduled") return t("変更は保留中です。確定までお待ちください。");
  if (pendingChange.targetPlan === currentPlanKey) {
    const direction = pendingChange.interval === "year" ? "年払いへの変更予定" : "月払いへの変更予定";
    return pendingDate ? t(`${direction}（{{date}}から）`, { date: pendingDate }) : t(direction);
  }

  const target = planLabel(pendingChange.targetPlan);
  return pendingDate
    ? t("次の更新で {{plan}} に変更されます（{{date}}から）", { plan: target, date: pendingDate })
    : t("次の更新で {{plan}} に変更されます。", { plan: target });
}

export type PlanCardState = {
  /** This card is the pair the account is on right now. */
  current: boolean;
  recommended: boolean;
  /** The CTA switches plan or interval instead of purchasing. */
  changeable: boolean;
  /** A change is already recorded, so no CTA may start another. */
  changeBlocked: boolean;
  available: boolean;
  ctaLabel: string | undefined;
};

/**
 * Per-card flags for the plan grid. Everything here is server-declared or derived from it;
 * money decisions fail closed when the catalog does not say.
 */
export function planCardState(input: {
  plan: BillingPlan;
  interval: PlanInterval;
  currentPlanKey: string | null;
  currentInterval: PlanInterval | null;
  activePlan: boolean;
  planChangesEnabled: boolean;
  pendingChange: BillingCatalog["planChangePending"];
  settling: boolean;
  purchasesEnabled: boolean;
  t: Translate;
}): PlanCardState {
  const { plan, interval, currentPlanKey, currentInterval, activePlan } = input;
  const { planChangesEnabled, pendingChange, settling, purchasesEnabled, t } = input;

  // "Current" is pair-exact: the same plan on the other interval is a change target.
  // When the current interval is unknown, keep the plan-level badge.
  const current = currentPlanKey === plan.key && (currentInterval === null || interval === currentInterval);
  const changeBlocked = !!pendingChange;
  const changeable =
    !changeBlocked &&
    planChangesEnabled &&
    activePlan &&
    !current &&
    !settling &&
    plan.currency === "usd" &&
    currentInterval !== null &&
    plan.intervals?.[interval]?.available === true &&
    Object.hasOwn(PLAN_RANK, plan.key) &&
    Object.hasOwn(PLAN_RANK, currentPlanKey ?? "");
  const cta =
    plan.key === currentPlanKey
      ? t("切り替え")
      : PLAN_RANK[plan.key] > PLAN_RANK[currentPlanKey ?? ""]
        ? t("アップグレード")
        : t("ダウングレード");

  return {
    current,
    recommended: plan.key === RECOMMENDED_PLAN,
    changeable,
    changeBlocked,
    available: changeable || (purchasesEnabled && plan.available !== false),
    ctaLabel: changeable || changeBlocked ? cta : undefined,
  };
}

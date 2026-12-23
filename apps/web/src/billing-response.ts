// Qualifies server facts only. No app-side user-input validation or price calculation.
import type { BillingCatalog, PlanChange } from "./api";
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const interval = (v: unknown) => v === "month" || v === "year";
const plan = (v: unknown) => v === "plan_intro" || v === "plan_mid" || v === "plan_pro";
const member = (v: unknown, values: readonly string[]) => typeof v === "string" && values.includes(v);

const status = (v: unknown) =>
  ["prepared", "provider_pending", "scheduled", "verified", "held", "finalized", "expired"].includes(
    typeof v === "string" ? v : "",
  );

const date = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= 253402300799;
const cents = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;

export class BillingResponseError extends Error {
  constructor() {
    super("購入情報を確認できません。");
    this.name = "BillingResponseError";
  }
}

export function qualifyPlanChange(
  value: unknown,
  expected?: { requestId?: string; targetPlan?: string; interval?: string },
): PlanChange {
  if (
    !object(value) ||
    typeof value.requestId !== "string" ||
    !value.requestId ||
    !member(value.kind, ["upgrade", "downgrade"]) ||
    !status(value.status) ||
    !plan(value.currentPlan) ||
    !plan(value.targetPlan) ||
    !interval(value.currentInterval) ||
    !interval(value.interval) ||
    !date(value.effectiveAt) ||
    value.currency !== "usd" ||
    !(cents(value.amountDueMinor) || (value.status === "expired" && value.amountDueMinor === null))
  )
    throw new BillingResponseError();
  if (
    expected &&
    ((expected.requestId !== undefined && value.requestId !== expected.requestId) ||
      (expected.targetPlan !== undefined && value.targetPlan !== expected.targetPlan) ||
      (expected.interval !== undefined && value.interval !== expected.interval))
  )
    throw new BillingResponseError();
  return value as unknown as PlanChange;
}

export function qualifyBillingCatalog(value: unknown): BillingCatalog {
  if (!object(value) || !Array.isArray(value.plans) || !Array.isArray(value.packs)) throw new BillingResponseError();
  if (
    typeof value.purchasesEnabled !== "boolean" ||
    !(value.purchaseNote === undefined || typeof value.purchaseNote === "string")
  )
    throw new BillingResponseError();
  if (
    new Set(value.packs.map((p) => (object(p) ? p.key : undefined))).size !== value.packs.length ||
    new Set(value.plans.map((p) => (object(p) ? p.key : undefined))).size !== value.plans.length
  )
    throw new BillingResponseError();
  const enabled = value.planChangesEnabled;
  if (enabled === true) {
    if (!interval(value.planChangeInterval) || value.planChangeUnavailable !== undefined)
      throw new BillingResponseError();
  } else if (enabled === false) {
    if (!member(value.planChangeUnavailable, ["disabled", "no_subscription", "binding_unverified"]))
      throw new BillingResponseError();
  } else throw new BillingResponseError();

  for (const p of value.packs) {
    if (
      !object(p) ||
      !member(p.key, ["pack_small", "pack_medium", "pack_large"]) ||
      typeof p.nameJa !== "string" ||
      !cents(p.credits) ||
      p.currency !== "usd" ||
      !cents(p.priceUsdCents) ||
      typeof p.available !== "boolean" ||
      !(p.purchaseNote === undefined || typeof p.purchaseNote === "string")
    )
      throw new BillingResponseError();
  }

  for (const p of value.plans) {
    if (
      !object(p) ||
      !plan(p.key) ||
      p.currency !== "usd" ||
      typeof p.nameJa !== "string" ||
      !cents(p.creditsPerMonth) ||
      !cents(p.storageQuotaBytes) ||
      typeof p.available !== "boolean" ||
      !object(p.intervals) ||
      !(
        p.freeImageModels === undefined ||
        (Array.isArray(p.freeImageModels) &&
          p.freeImageModels.every((m) => object(m) && typeof m.id === "string" && typeof m.label === "string"))
      )
    )
      throw new BillingResponseError();
    if (p.currency === "usd" && p.intervals !== undefined) {
      if (!object(p.intervals)) throw new BillingResponseError();
      for (const [k, v] of Object.entries(p.intervals)) {
        if (
          !interval(k) ||
          !object(v) ||
          v.interval !== k ||
          v.currency !== "usd" ||
          !cents(v.amountMinor) ||
          !cents(v.monthlyEquivalentMinor) ||
          !(v.compareMonthlyMinor === null || cents(v.compareMonthlyMinor)) ||
          typeof v.available !== "boolean" ||
          typeof v.saleId !== "string" ||
          !v.saleId ||
          !cents(v.monthlyCredits) ||
          !object(v.imageExample) ||
          typeof v.imageExample.model !== "string" ||
          typeof v.imageExample.settings !== "string" ||
          !cents(v.imageExample.count) ||
          !object(v.videoExample) ||
          typeof v.videoExample.model !== "string" ||
          typeof v.videoExample.settings !== "string" ||
          !cents(v.videoExample.count)
        )
          throw new BillingResponseError();
      }
    }
  }

  const p = value.planChangePending;
  if (p !== undefined) {
    if (!object(p)) throw new BillingResponseError();
    if (p.status === "unknown") {
      if (p.kind !== "" || p.currentPlan !== "" || p.targetPlan !== "" || p.interval !== "month" || p.effectiveAt !== 0)
        throw new BillingResponseError();
    } else if (
      !member(p.status, ["provider_pending", "held", "verified", "scheduled"]) ||
      !member(p.kind, ["upgrade", "downgrade"]) ||
      !plan(p.currentPlan) ||
      !plan(p.targetPlan) ||
      !interval(p.interval) ||
      !date(p.effectiveAt)
    )
      throw new BillingResponseError();
  }

  return value as unknown as BillingCatalog;
}

export function qualifyPlanCompletion(
  value: unknown,
  sessionId: string,
  itemKey: string,
): "fulfilled" | "pending" | "expired" {
  if (
    !object(value) ||
    value.sessionId !== sessionId ||
    value.itemKey !== itemKey ||
    !member(value.status, ["fulfilled", "pending", "expired"])
  )
    throw new BillingResponseError();
  return value.status as "fulfilled" | "pending" | "expired";
}

// Requested plan-change preparation. Pure, unregistered and no provider effects.
// Money comes from a provider preview, never local difference arithmetic.
import { BillingError } from "./errors.js";
export type ChangeInterval = "month" | "year";

export type PlanTier = "plan_intro" | "plan_mid" | "plan_pro";

const rank: Record<PlanTier, number> = { plan_intro: 0, plan_mid: 1, plan_pro: 2 };

export type BoundPlan = {
  subscriptionId: string;
  customerId: string;
  userId: string;
  itemId: string;
  priceId: string;
  planKey: PlanTier;
  interval: ChangeInterval;
  currency: "usd";
  amountMinor: number;
  monthlyCredits: number;
  periodStart: number;
  periodEnd: number;
  billingAnchor: number;
  livemode: boolean;
  status: "active";
  latestInvoicePaid: boolean;
  cancelAtPeriodEnd: boolean;
  pendingUpdate: boolean;
  scheduledChange: boolean;
  quantity: 1;
};

export type TargetPlan = {
  saleId: string;
  priceId: string;
  planKey: PlanTier;
  interval: ChangeInterval;
  currency: "usd";
  amountMinor: number;
  monthlyCredits: number;
  published: boolean;
};

export type ChangePlan = {
  kind: "upgrade" | "downgrade";
  current: BoundPlan;
  target: TargetPlan;
  effectiveAt: number;
  prorationAt: number | null;
};

function fail(code: string): never {
  throw new BillingError(code, "Plan change could not be verified.", 409);
}

const positive = (x: number) => Number.isSafeInteger(x) && x > 0;

/** Approved timing classification (owner-approved 2026-11-14: proposal
 * phonemsg-01M7EK525XFXV8632994TDHEAE approved by phonemsg-01M7EKJFMD98QBRFQJYZJ6JT6Z;
 * month/year switches are in scope per phonemsg-01M7EJ7R8RYNT3C1B0F8VKRXMV with
 * monthly->yearly starting the paid year immediately after payment and yearly->monthly
 * waiting for the paid year end, phonemsg-01M7EJ811BW1G8C1DMZAP13HA8):
 * 'upgrade' = the IMMEDIATE/prorated lane (tier upgrades and monthly->yearly switches,
 * including same-tier interval switches); 'downgrade' = the SCHEDULED lane (any tier
 * downgrade and ANY yearly->monthly switch). kind follows TIMING, not tier direction. */
export function planChangeLane(
  currentPlanKey: PlanTier,
  currentInterval: ChangeInterval,
  targetPlanKey: PlanTier,
  targetInterval: ChangeInterval,
): ChangePlan["kind"] {
  const toMonthly = currentInterval === "year" && targetInterval === "month";
  return !toMonthly && (rank[targetPlanKey] > rank[currentPlanKey] || targetPlanKey === currentPlanKey)
    ? "upgrade"
    : "downgrade";
}

export function preparePlanChange(userId: string, current: BoundPlan, target: TargetPlan, now: number): ChangePlan {
  if (
    !current ||
    current.userId !== userId ||
    !userId ||
    !current.subscriptionId ||
    !current.customerId ||
    !current.itemId ||
    !current.priceId
  )
    fail("plan_change_owner_mismatch");
  if (
    !target ||
    !Object.hasOwn(rank, current.planKey) ||
    !Object.hasOwn(rank, target.planKey) ||
    !target.priceId ||
    !target.saleId ||
    !target.published
  )
    fail("plan_change_offer_unavailable");
  if (typeof current.livemode !== "boolean") fail("plan_change_binding_invalid");
  if (
    !positive(now) ||
    !positive(current.periodStart) ||
    !positive(current.periodEnd) ||
    !positive(current.billingAnchor) ||
    current.periodStart > now ||
    now >= current.periodEnd ||
    current.billingAnchor > current.periodStart
  )
    fail("plan_change_period_invalid");
  if (current.status !== "active" || !current.latestInvoicePaid || current.quantity !== 1)
    fail("plan_change_unpaid_or_unsupported");
  if (current.pendingUpdate || current.scheduledChange || current.cancelAtPeriodEnd) fail("plan_change_conflict");
  if (
    !["month", "year"].includes(current.interval) ||
    current.currency !== "usd" ||
    target.currency !== "usd" ||
    ![current.amountMinor, target.amountMinor, current.monthlyCredits, target.monthlyCredits].every(positive)
  )
    fail("plan_change_binding_invalid");
  if (current.planKey === target.planKey && current.interval === target.interval) fail("plan_change_same_tier");
  const upgrade = planChangeLane(current.planKey, current.interval, target.planKey, target.interval) === "upgrade";
  if (current.interval === target.interval) {
    // Same-interval tier moves keep the original direction constraints.
    const rankUp = rank[target.planKey] > rank[current.planKey];
    if (
      (rankUp && (target.amountMinor <= current.amountMinor || target.monthlyCredits <= current.monthlyCredits)) ||
      (!rankUp && (target.amountMinor >= current.amountMinor || target.monthlyCredits > current.monthlyCredits))
    )
      fail("plan_change_price_direction_conflict");
  } else if (current.planKey === target.planKey) {
    // Same-tier interval switch: the approved monthly credit rule is identical for monthly
    // and annual subscribers (phonemsg-01M7EJ2BHC0Z5JAXSBHMMHDGWJ). A published allowance
    // difference here is undesigned territory: fail closed, never guess a credit reset.
    if (target.monthlyCredits !== current.monthlyCredits) fail("plan_change_price_direction_conflict");
  } else {
    // Cross-interval tier move: amounts are not comparable across intervals (annual totals
    // vs monthly totals); the monthly allowance must still move in the tier direction.
    const rankUp = rank[target.planKey] > rank[current.planKey];
    if (rankUp ? target.monthlyCredits <= current.monthlyCredits : target.monthlyCredits >= current.monthlyCredits)
      fail("plan_change_price_direction_conflict");
  }

  // Copy facts: later caller mutations cannot silently alter the planned provider action.
  return {
    kind: upgrade ? "upgrade" : "downgrade",
    current: { ...current },
    target: { ...target },
    effectiveAt: upgrade ? now : current.periodEnd,
    prorationAt: upgrade ? now : null,
  };
}

// Command description only, NOT a Stripe call. The exact same proration_date must be
// used for provider preview and mutation. Caller still needs durable idempotency,
// authenticated review, live revalidation and mode/ownership checks.
export function upgradeRequest(change: ChangePlan) {
  const prorationAt = change.prorationAt;
  if (change.kind !== "upgrade" || prorationAt === null) fail("plan_change_not_upgrade");
  return {
    items: [{ id: change.current.itemId, price: change.target.priceId, quantity: 1 }],
    payment_behavior: "pending_if_incomplete" as const,
    proration_behavior: "always_invoice" as const,
    proration_date: prorationAt as number,
    // Interval changes must reset the billing cycle anchor to the switch time (approved:
    // the new paid period starts immediately after payment succeeds). Set EXPLICITLY so the
    // behavior never depends on the account's billing mode (classic mode resets implicitly
    // on an interval change, flexible mode does not:
    // docs.stripe.com/billing/subscriptions/billing-mode/compare). Same-interval upgrades
    // keep the existing anchor, so the field is omitted there. Shape is the string enum of
    // the pinned SDK (stripe ^18, API 2025-08-27.basil); the 2026-09-30 endive change makes
    // this polymorphic ({type:'now'}) - revisit on an SDK major bump.
    ...(change.target.interval !== change.current.interval ? { billing_cycle_anchor: "now" as const } : {}),
  };
}

export function downgradeScheduleFacts(change: ChangePlan) {
  if (change.kind !== "downgrade") fail("plan_change_not_downgrade");
  // Do not synthesize a full schedule payload: existing tax/discount/payment settings
  // must be preserved from the retrieved provider schedule before a mutation is safe.
  return {
    subscriptionId: change.current.subscriptionId,
    effectiveAt: change.current.periodEnd,
    currentPriceId: change.current.priceId,
    targetPriceId: change.target.priceId,
    prorationBehavior: "none" as const,
    endBehavior: "release" as const,
  };
}

export type AppliedProof = {
  userId: string;
  subscriptionId: string;
  customerId: string;
  livemode: boolean;
  priceId: string;
  itemId: string;
  periodStart: number;
  periodEnd: number;
  billingAnchor: number;
  invoiceSubscriptionId: string;
  invoiceId: string;
  invoicePaid: boolean;
  pendingUpdate: boolean;
  amountDueMinor: number;
  currency: string;
  subscriptionStatus: string;
  invoiceStatus: string;
  invoiceBillingReason: string;
  invoiceAmountPaid: number;
  invoiceAmountRemaining: number;
  invoiceTargetPriceId: string;
  latestInvoiceId: string;
  quantity: number;
  scheduledChange: boolean;
};

export function verifyAppliedUpgrade(change: ChangePlan, p: AppliedProof) {
  if (change.kind !== "upgrade") fail("plan_change_not_upgrade");
  const c = change.current;
  if (
    !p ||
    p.userId !== c.userId ||
    p.subscriptionId !== c.subscriptionId ||
    p.customerId !== c.customerId ||
    p.livemode !== c.livemode ||
    p.itemId !== c.itemId ||
    p.priceId !== change.target.priceId ||
    p.invoiceSubscriptionId !== c.subscriptionId ||
    !p.invoiceId ||
    !p.invoicePaid ||
    p.pendingUpdate ||
    p.currency !== "usd" ||
    !Number.isSafeInteger(p.amountDueMinor) ||
    p.amountDueMinor < 0 ||
    p.subscriptionStatus !== "active" ||
    p.invoiceStatus !== "paid" ||
    p.invoiceBillingReason !== "subscription_update" ||
    !Number.isSafeInteger(p.invoiceAmountPaid) ||
    p.invoiceAmountPaid < 0 ||
    p.invoiceAmountRemaining !== 0 ||
    p.invoiceTargetPriceId !== change.target.priceId ||
    p.latestInvoiceId !== p.invoiceId ||
    p.quantity !== 1 ||
    p.scheduledChange !== false
  )
    fail("plan_change_not_paid_and_applied");
  // Interval switches START A NEW BILLING PERIOD at the switch (approved: the paid year
  // starts immediately after payment succeeds): the anchor resets to the new period start,
  // so the old period-equality proof cannot hold. Verify the new period against the pinned
  // proration basis instead: it must begin at/after the pinned proration time (within the
  // request's send window) and the anchor must be the new period start.
  if (change.target.interval !== c.interval) {
    const pin = change.prorationAt;
    if (
      pin === null ||
      p.periodStart < pin ||
      p.periodStart > pin + 3600 ||
      p.billingAnchor !== p.periodStart ||
      p.periodEnd <= p.periodStart
    )
      fail("plan_change_not_paid_and_applied");
  } else if (p.billingAnchor !== c.billingAnchor || p.periodStart !== c.periodStart || p.periodEnd !== c.periodEnd)
    fail("plan_change_not_paid_and_applied");

  // Verification is NOT entitlement fulfillment. That needs a transactional transition
  // of immutable sale bindings + approved credit adjustment + replay protection.
  return {
    verified: true as const,
    invoiceId: p.invoiceId,
    subscriptionId: c.subscriptionId,
    targetSaleId: change.target.saleId,
  };
}

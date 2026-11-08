// EST automatic recovery for negative balances (sandbox development; consent wording is
// user-review-before-rollout - this module only runs when billing effects are enabled).
//
// Rules (user-settled, originals on file):
// - Any negative balance blocks new generation (enforced in authorizeGeneration).
// - Debt under RECOVERY_MIN_JPY carries and offsets against the next purchase/monthly grant.
// - Debt >= RECOVERY_MIN_JPY triggers ONE automatic collection attempt: durable, immutable
//   amount/currency/rate snapshot/covered debt, idempotent retries via the same row and the
//   same Stripe idempotency key. An existing pending attempt is REUSED, never repriced or
//   duplicated (DB partial unique index: one pending attempt per user).
// - Settlement grants exactly the covered credits the user paid for; purchase/grant offsets
//   landing between plan and charge can never cause a second charge for the same debt.
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioBillingCustomers, studioBillingLedger, studioBillingRecoveryAttempts } from "../db/node-billing-schema.js";
import { recoveryAmountJpy, recoveryRatePerCredit } from "./catalog.js";
import { applyEntry, getLotBalances, totalBalance } from "./ledger.js";
import { getTestStripe } from "./stripe.js";

// User-settled threshold: sub-50 JPY debt is never auto-charged; it carries/offsets.
export const RECOVERY_MIN_JPY = 50;

type Executor = any;

// Step 1 - INSIDE the caller's transaction with the user-row lock already held.
// Returns the attempt to execute AFTER commit (existing pending one reused), or null.
export async function planRecoveryAttempt(tx: Executor, userId: string): Promise<{ attemptId: string } | null> {
  const lots = await getLotBalances(tx, userId);
  const balance = totalBalance(lots);
  if (balance >= 0) return null;
  const coveredCredits = -balance;
  const rate = recoveryRatePerCredit();
  const amountJpy = recoveryAmountJpy(coveredCredits, rate);
  if (amountJpy < RECOVERY_MIN_JPY) return null; // carries/offsets against next purchase/grant
  const [pending] = await tx.select({ id: studioBillingRecoveryAttempts.id })
    .from(studioBillingRecoveryAttempts)
    .where(and(eq(studioBillingRecoveryAttempts.userId, userId), eq(studioBillingRecoveryAttempts.status, "pending")));
  if (pending) return { attemptId: pending.id }; // retry the SAME attempt; never reprice
  // Debt evidence: the negative ledger entries contributing to the shortfall (audit trail;
  // the covered amount itself is the computed shortfall, not a sum of these rows).
  const negRefs = await tx.select({ id: studioBillingLedger.id, idempotencyKey: studioBillingLedger.idempotencyKey })
    .from(studioBillingLedger)
    .where(and(eq(studioBillingLedger.userId, userId), lt(studioBillingLedger.amount, 0)))
    .orderBy(sql`${studioBillingLedger.createdAt} DESC`);
  // Episode-scoped idempotency: the newest negative entry binds this debt episode, so a
  // retry of the same settle replays to the same attempt while a LATER debt of the same
  // size/rate is a new episode with a new attempt (never a stale succeeded/superseded row).
  // coveredCredits is part of the key so a partial-offset re-plan for the same episode is a
  // distinct attempt from the superseded full-debt one.
  const idempotencyKey = `recovery:${userId}:${negRefs[0]?.id ?? "none"}:${coveredCredits}:${rate.numerator}/${rate.denominator}`;
  const [attempt] = await tx.insert(studioBillingRecoveryAttempts).values({
    userId, idempotencyKey, amountJpy, currency: "JPY",
    rateNumerator: rate.numerator, rateDenominator: rate.denominator,
    coveredCredits, coveredDebtRefs: negRefs,
  }).onConflictDoNothing({ target: studioBillingRecoveryAttempts.idempotencyKey }).returning({ id: studioBillingRecoveryAttempts.id });
  if (attempt) return { attemptId: attempt.id };
  // Same-key race: someone planned this exact debt concurrently - reuse their row.
  const [existing] = await tx.select({ id: studioBillingRecoveryAttempts.id })
    .from(studioBillingRecoveryAttempts).where(eq(studioBillingRecoveryAttempts.idempotencyKey, idempotencyKey));
  return existing ? { attemptId: existing.id } : null;
}


// Saved payment method lookup (presence only - NOT a chargeability guarantee: Stripe can
// still require authentication or decline at charge time). Order: subscription default,
// then customer invoice settings, then first card. Returns null when none exists.
export async function findSavedPaymentMethod(userId: string): Promise<string | null> {
  const [customer] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, userId));
  if (!customer?.stripeTestCustomerId) return null;
  const client = await getTestStripe();
  if (customer.stripeSubscriptionId) {
    const sub = await client.subscriptions.retrieve(customer.stripeSubscriptionId);
    const pm = (sub.default_payment_method as string | null) ?? null;
    if (pm) return pm;
  }
  const cust = await client.customers.retrieve(customer.stripeTestCustomerId);
  if (!("deleted" in cust && cust.deleted)) {
    const pm = (cust.invoice_settings?.default_payment_method as string | null) ?? null;
    if (pm) return pm;
  }
  const pms = await client.paymentMethods.list({ customer: customer.stripeTestCustomerId, type: "card", limit: 1 });
  return pms.data[0]?.id ?? null;
}

// Step 2 - AFTER commit (Stripe calls never run inside a DB tx). Idempotent: the Stripe
// idempotency key is the attempt id, so a crash-and-retry can never mint a second charge.
export async function executeRecoveryAttempt(attemptId: string): Promise<{ status: string; detail?: string }> {
  const [attempt] = await db.select().from(studioBillingRecoveryAttempts).where(eq(studioBillingRecoveryAttempts.id, attemptId));
  if (!attempt) return { status: "not_found" };
  if (attempt.status !== "pending") return { status: attempt.status };
  // PRE-CHARGE recheck under the user lock (reconciliation-safe): a purchase or monthly
  // grant landing between plan and charge offsets the debt, and the immutable amount must
  // never over-collect. Full offset -> supersede, NO charge. Partial offset -> this
  // attempt's amount is stale: supersede it and re-plan for the actual shortfall (subject
  // to the sub-50 carry rule). Charge only when the debt still covers the recorded amount.
  const precheck = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM "user" WHERE id = ${attempt.userId} FOR NO KEY UPDATE`);
    const [cur] = await tx.select({ status: studioBillingRecoveryAttempts.status })
      .from(studioBillingRecoveryAttempts).where(eq(studioBillingRecoveryAttempts.id, attempt.id)).for("no key update");
    if (!cur || cur.status !== "pending") return { action: "skip" as const };
    const lots = await getLotBalances(tx, attempt.userId);
    const shortfall = -totalBalance(lots);
    if (shortfall <= 0) {
      await tx.update(studioBillingRecoveryAttempts)
        .set({ status: "superseded", failureCode: "offset_before_charge", failureDetail: "debt fully offset by purchase/grant before charge; no collection", updatedAt: new Date() })
        .where(eq(studioBillingRecoveryAttempts.id, attempt.id));
      return { action: "superseded" as const };
    }
    if (shortfall < attempt.coveredCredits) {
      await tx.update(studioBillingRecoveryAttempts)
        .set({ status: "superseded", failureCode: "partial_offset_before_charge", failureDetail: "shortfall " + shortfall + " < covered " + attempt.coveredCredits + "; re-planned for actual debt", updatedAt: new Date() })
        .where(eq(studioBillingRecoveryAttempts.id, attempt.id));
      const replanned = await planRecoveryAttempt(tx, attempt.userId);
      return { action: "replanned" as const, attemptId: replanned?.attemptId ?? null };
    }
    return { action: "charge" as const };
  });
  if (precheck.action === "skip") return { status: "skipped_not_pending" };
  if (precheck.action === "superseded") return { status: "superseded" };
  if (precheck.action === "replanned") {
    if (!precheck.attemptId) return { status: "superseded", detail: "partial offset; remainder below auto-charge threshold, carries" };
    return executeRecoveryAttempt(precheck.attemptId); // bounded: the re-planned amount matches live shortfall
  }
  const [customer] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, attempt.userId));
  if (!customer?.stripeTestCustomerId) {
    return failAttempt(attempt.id, "no_stripe_customer", "no Stripe customer for recovery charge");
  }
  let client;
  try { client = await getTestStripe(); } catch (e: any) {
    return failAttempt(attempt.id, "stripe_client_unavailable", String(e?.message ?? e).slice(0, 300));
  }
  let paymentMethod: string | null = null;
  try {
    paymentMethod = await findSavedPaymentMethod(attempt.userId);
  } catch (e: any) {
    return failAttempt(attempt.id, "payment_method_lookup_failed", String(e?.message ?? e).slice(0, 300));
  }
  if (!paymentMethod) {
    return failAttempt(attempt.id, "no_saved_payment_method", "no saved payment method for automatic recovery");
  }
  let pi;
  try {
    pi = await client.paymentIntents.create({
      amount: attempt.amountJpy, currency: attempt.currency.toLowerCase(),
      customer: customer.stripeTestCustomerId, payment_method: paymentMethod,
      off_session: true, confirm: true,
      metadata: { recoveryAttemptId: attempt.id, userId: attempt.userId },
    }, { idempotencyKey: `recovery-attempt:${attempt.id}` });
  } catch (e: any) {
    const code = e?.code ?? e?.raw?.code ?? "stripe_error";
    // Audit: keep the failed PaymentIntent id when Stripe returned one (declines usually do).
    const failedPi = e?.raw?.payment_intent?.id ?? e?.payment_intent?.id ?? null;
    if (failedPi) await db.update(studioBillingRecoveryAttempts).set({ stripePaymentIntentId: failedPi }).where(eq(studioBillingRecoveryAttempts.id, attempt.id));
    return failAttempt(attempt.id, String(code).slice(0, 80), String(e?.message ?? e).slice(0, 300));
  }
  if (pi.status !== "succeeded") {
    await db.update(studioBillingRecoveryAttempts).set({ stripePaymentIntentId: pi.id }).where(eq(studioBillingRecoveryAttempts.id, attempt.id));
    return failAttempt(attempt.id, `pi_${pi.status}`.slice(0, 80), `PaymentIntent ${pi.id} status ${pi.status}`);
  }
  // Settlement: grant exactly the covered credits the user paid for (idempotent on attempt id).
  await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: studioBillingRecoveryAttempts.status })
      .from(studioBillingRecoveryAttempts).where(eq(studioBillingRecoveryAttempts.id, attempt.id)).for("no key update");
    if (cur?.status !== "pending") return;
    await applyEntry(tx, {
      userId: attempt.userId, lot: "pack", amount: attempt.coveredCredits, entryType: "recovery_payment",
      idempotencyKey: `recovery-payment:${attempt.id}`, refType: "recovery_attempt", refId: attempt.id,
      metadata: { amountJpy: attempt.amountJpy, currency: attempt.currency, ratePerCredit: { numerator: attempt.rateNumerator, denominator: attempt.rateDenominator }, paymentIntentId: pi.id },
    });
    await tx.update(studioBillingRecoveryAttempts)
      .set({ status: "succeeded", stripePaymentIntentId: pi.id, updatedAt: new Date() })
      .where(eq(studioBillingRecoveryAttempts.id, attempt.id));
  });
  return { status: "succeeded" };
}

async function failAttempt(attemptId: string, code: string, detail: string): Promise<{ status: string; detail: string }> {
  await db.update(studioBillingRecoveryAttempts)
    .set({ status: "failed", failureCode: code, failureDetail: detail, updatedAt: new Date() })
    .where(eq(studioBillingRecoveryAttempts.id, attemptId));
  return { status: "failed", detail: `${code}: ${detail}` };
}

// Candidate USD credit issuance. Not invoked by ordinary routes/workers until rollout.
// No QA/user-pinning env hooks: test isolation is cleanup of the pinned QA user, never a
// filter inside the production issuance path.
// Paid-through and immutable bindings must come from canonical validated invoice facts.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { applyEntry, getLotBalances } from "./ledger.js";
import { dueCreditMonth } from "./plan-sale-terms.js";
import { BillingError } from "./errors.js";
import { planChangeSchemaReady, currentBinding } from "./plan-current-binding.js";
export async function grantPlanSaleMonth(userId: string, subscriptionId: string, now = new Date()) {
  return db.transaction(async (tx) => {
    // Same lock/order as generation and all other ledger writes. No external IO in tx.
    const owner = (await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR NO KEY UPDATE`))[0];
    if (!owner) throw new BillingError("user_not_found", "ユーザーが見つかりません。", 404);
    const binding = (
      await tx.execute(
        sql`SELECT s.*, c.plan_key AS customer_plan_key FROM studio_plan_sale_subscriptions s JOIN studio_billing_customers c ON c.user_id=s.user_id AND c.stripe_subscription_id=s.stripe_subscription_id WHERE s.stripe_subscription_id=${subscriptionId} AND s.user_id=${userId} AND c.plan_current_period_end>${now.toISOString()}::timestamptz FOR UPDATE OF s`,
      )
    )[0];
    if (!binding) return { applied: false, reason: "inactive_or_unbound" as const };
    // Effective CURRENT plan facts (versioned binding when the additive schema exists and a
    // transition committed; else the original immutable purchase binding). plan_key drift
    // between the customer row and the effective version = mid-transition: no grant.
    const versioned = (await planChangeSchemaReady(db)) ? await currentBinding(tx, subscriptionId, userId) : null;
    const effPlanKey = versioned ? versioned.planKey : binding.plan_key;
    const effCredits = versioned ? versioned.monthlyCredits : Number(binding.monthly_credits);
    const effSaleId = versioned ? versioned.saleId : binding.sale_id;
    const effInterval = versioned ? versioned.interval : binding.billing_interval;
    if (effPlanKey !== binding.customer_plan_key) return { applied: false, reason: "inactive_or_unbound" as const };
    const due = dueCreditMonth(
      new Date(binding.credit_anchor as string),
      new Date(binding.paid_through as string),
      now,
    );
    if (!due) return { applied: false, reason: "outside_paid_period" as const };
    const ledgerKey = `sale-month:${subscriptionId}:${due.start.toISOString()}`;
    const prior = (
      await tx.execute(
        sql`SELECT ledger_key FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${subscriptionId} AND start_at=${due.start.toISOString()}::timestamptz`,
      )
    )[0];
    if (prior) return { applied: false, reason: "already_granted" as const };
    // No rollover: replace positive leftovers; negative balance still offsets this grant.
    const lots = await getLotBalances(tx, userId),
      credits = effCredits,
      delta = credits - Math.max(lots.plan, 0);
    const applied = await applyEntry(tx, {
      userId,
      lot: "plan",
      amount: delta,
      entryType: "grant_plan_monthly",
      idempotencyKey: ledgerKey,
      refType: "sale_credit_month",
      refId: subscriptionId,
      metadata: {
        saleId: effSaleId,
        interval: effInterval,
        periodStart: due.start.toISOString(),
        periodEnd: due.end.toISOString(),
        monthlyCredits: credits,
        delta,
        debtOffset: Math.max(0, -lots.plan),
        bindingVersion: versioned ? versioned.version : 0,
      },
    });
    if (!applied) throw new BillingError("credit_period_inconsistent", "付与記録を確認できません。", 409);
    await tx.execute(
      sql`INSERT INTO studio_plan_sale_credit_periods(stripe_subscription_id,start_at,end_at,ledger_key) VALUES(${subscriptionId},${due.start.toISOString()}::timestamptz,${due.end.toISOString()}::timestamptz,${ledgerKey})`,
    );
    return { applied: true, periodStart: due.start, periodEnd: due.end, lots: await getLotBalances(tx, userId) };
  });
}

export async function refreshPlanSaleCredits(userId: string, now = new Date()) {
  const rows = await db.execute(
    sql`SELECT s.stripe_subscription_id FROM studio_plan_sale_subscriptions s JOIN studio_billing_customers c ON c.user_id=s.user_id AND c.stripe_subscription_id=s.stripe_subscription_id WHERE s.user_id=${userId} AND s.paid_through>${now.toISOString()}::timestamptz`,
  );
  if (rows[0]) return grantPlanSaleMonth(userId, String(rows[0].stripe_subscription_id), now);
  return { applied: false };
}

export async function issueDuePlanSaleCredits(now = new Date(), limit = 100) {
  // Rotate recently checked subscriptions behind others so large cohorts are not starved.
  const rows = await db.execute(
    sql`SELECT s.user_id,s.stripe_subscription_id FROM studio_plan_sale_subscriptions s JOIN studio_billing_customers c ON c.user_id=s.user_id AND c.stripe_subscription_id=s.stripe_subscription_id WHERE s.paid_through>${now.toISOString()}::timestamptz AND c.plan_current_period_end>${now.toISOString()}::timestamptz ORDER BY s.updated_at ASC LIMIT ${Math.max(1, Math.min(1000, limit))}`,
  );
  let applied = 0;
  for (const row of rows) {
    if ((await grantPlanSaleMonth(String(row.user_id), String(row.stripe_subscription_id), now)).applied) applied++;
    await db.execute(
      sql`UPDATE studio_plan_sale_subscriptions SET updated_at=now() WHERE stripe_subscription_id=${String(row.stripe_subscription_id)}`,
    );
  }

  return { checked: rows.length, applied };
}

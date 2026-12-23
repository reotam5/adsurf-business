import { assertAccountNotDeleting } from "./account-deletion-fence.js";
// Versioned CURRENT plan binding for post-change renewals and monthly credit issuance.
// The ORIGINAL purchase binding (studio_plan_sale_subscriptions) and every original
// purchase record stay immutable forever: this table only ADDS versions. The effective
// current binding is the highest version row for the subscription, or the original
// purchase binding (version 0) when no versioned rows exist - originals are never
// silently rewritten, so pre-change renewals behave byte-identically.
// Midcycle credit handling follows the USER-APPROVED policy (approved 2026-11-14 in the
// user's own channel, iMessage phonemsg-01M7EKJFMD98QBRFQJYZJ6JT6Z, after explanation
// phonemsg-01M7EK9YKN15KGE8RMEY4WN33X): on a verified upgrade, add floor(allowance
// difference x remaining current-credit-month fraction) ONCE, preserving the existing
// balance/usage/purchased lots - never a reset, never a double grant. The fraction basis
// is the DURABLE PINNED prorationAt (the same timestamp Stripe's payment proration is
// pinned to), so money and credits always use the same calculation basis and a delayed
// payment cannot diverge them.
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import { findPlanSalePrice } from "./plan-sales.js";
import { applyEntry } from "./ledger.js";
import { dueCreditMonth } from "./plan-sale-terms.js";

const fail = (code: string): never => {
  throw new BillingError(code, "プラン変更を確定できません。", 409);
};

export type CurrentBinding = {
  version: number;
  planKey: string;
  saleId: string;
  interval: "month" | "year";
  stripePriceId: string;
  amountMinor: number;
  monthlyCredits: number;
};

// One process-level schema probe. The plan-change tables are ADDITIVE: when they are absent
// (older schema chain, e.g. the readiness harness), no versions or requests can possibly
// exist, so callers take the original code path byte-for-byte. to_regclass never errors.
// Columns the plan-change flow writes/reads that are added by ALTERs AFTER the base
// CREATE TABLE (billing schema): table existence alone false-passed a schema missing
// verified_period_end (written by recordVerifiedUpgrade, read by binding fulfillment).
// Missing ANY required column = not ready: fail closed BEFORE any paid provider work.
// IN-list via sql.join of per-value params: passing a JS array to ANY() renders a list, not a SQL array (PG error 42809).
const PLAN_CHANGE_REQUEST_COLUMNS = [
  "provider_quote",
  "provider_idempotency_key",
  "provider_sent_at",
  "provider_expires_at",
  "hold_reason",
  "schedule_create_key",
  "schedule_create_sent_at",
  "schedule_update_key",
  "schedule_update_sent_at",
  "schedule_payload",
  "verified_period_end",
];

let schemaProbe: Promise<boolean> | null = null;

export function planChangeSchemaReady(db: any): Promise<boolean> {
  if (!schemaProbe)
    schemaProbe = (async () => {
      try {
        const r = await db.execute(
          sql`SELECT to_regclass('studio_plan_current_bindings') AS b, to_regclass('studio_plan_change_requests') AS r`,
        );
        if (!(r[0]?.b && r[0]?.r)) return false;
        const c = await db.execute(
          sql`SELECT count(DISTINCT column_name)::int AS n FROM information_schema.columns WHERE table_name='studio_plan_change_requests' AND column_name IN (${sql.join(
            PLAN_CHANGE_REQUEST_COLUMNS.map((x) => sql`${x}`),
            sql`, `,
          )})`,
        );
        return Number(c[0]?.n) === PLAN_CHANGE_REQUEST_COLUMNS.length;
      } catch {
        return false;
      }
    })();
  return schemaProbe;
}

// Any versioned binding at all for the subscription (cheap existence read, outside tx).
export async function hasAnyVersion(db: any, subscriptionId: string, userId: string): Promise<boolean> {
  return !!(
    await db.execute(
      sql`SELECT 1 FROM studio_plan_current_bindings WHERE subscription_id=${subscriptionId} AND user_id=${userId} LIMIT 1`,
    )
  )[0];
}

// Effective current binding. Call inside the caller's transaction with the user lock
// already held (same lock discipline as fulfillment and grants).
export async function currentBinding(tx: any, subscriptionId: string, userId: string): Promise<CurrentBinding | null> {
  const v = (
    await tx.execute(
      sql`SELECT * FROM studio_plan_current_bindings WHERE subscription_id=${subscriptionId} AND user_id=${userId} ORDER BY version DESC LIMIT 1`,
    )
  )[0];
  if (v)
    return {
      version: Number(v.version),
      planKey: v.plan_key,
      saleId: String(v.sale_id),
      interval: v.billing_interval,
      stripePriceId: v.stripe_price_id,
      amountMinor: Number(v.amount_minor),
      monthlyCredits: Number(v.monthly_credits),
    };
  const o = (
    await tx.execute(
      sql`SELECT * FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subscriptionId} AND user_id=${userId}`,
    )
  )[0];
  if (!o) return null;
  return {
    version: 0,
    planKey: o.plan_key,
    saleId: String(o.sale_id),
    interval: o.billing_interval,
    stripePriceId: o.stripe_price_id,
    amountMinor: Number(o.amount_minor),
    monthlyCredits: Number(o.monthly_credits),
  };
}

// An ACTIVE (non-terminal) durable plan-change request for the subscription, if any.
// Read-only; the transition seam revalidates under FOR UPDATE.
export async function activePlanChangeRequest(tx: any, subscriptionId: string, userId: string) {
  return (
    (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE subscription_id=${subscriptionId} AND user_id=${userId} AND status NOT IN ('finalized','expired') ORDER BY created_at DESC LIMIT 1`,
      )
    )[0] ?? null
  );
}

// Transaction-scoped transition seam. REQUIRES (a) an explicit caller decision - the
// durable, immutable plan-change request in a provider-verified state - and (b) verified
// provider facts: the paid provider invoice proving the change was applied (upgrade:
// the request-bound proration invoice; downgrade: the paid cycle invoice at the target
// price). Atomically: appends the next CURRENT version, moves the customer's plan_key,
// and finalizes the request. Idempotent on replay of a finalized request.
// Issues NO credits and decides NO credit policy.
// Approved prorated allowance topup for a verified upgrade transition. Runs INSIDE the
// transition transaction (atomic with the version append + request finalization). Pure
// addition to the plan lot: existing balance, usage debt and purchased credits are
// preserved (debt offsets naturally through addition; nothing is reset or taken away).
// Idempotent via a distinct ledger key per request; replays/retries can never double-add.
export async function issuePlanChangeTopup(
  tx: any,
  input: {
    userId: string;
    subscriptionId: string;
    requestId: string;
    invoiceId: string;
    previousMonthlyCredits: number;
    newMonthlyCredits: number;
    at: Date;
    bindingVersion: number;
  },
): Promise<{ applied: boolean; amount: number; reason?: string }> {
  const b = (
    await tx.execute(
      sql`SELECT credit_anchor,paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${input.subscriptionId} AND user_id=${input.userId}`,
    )
  )[0];
  // Inconsistent state must NEVER finalize as if the topup succeeded: throw -> tx rolls back.
  if (!b) fail("plan_change_transition_stale");
  const diff = input.newMonthlyCredits - input.previousMonthlyCredits;
  if (diff <= 0) fail("plan_change_target_unverified"); // an upgrade always increases the allowance
  // Current credit month from the ORIGINAL anchor (annual plans still credit monthly).
  const due0 = dueCreditMonth(new Date(b.credit_anchor as string), new Date(b.paid_through as string), input.at);
  if (!due0) fail("plan_change_not_verified");
  const due = due0!; // guarded above (const-arrow fail() does not narrow for tsc)
  const fraction = Math.max(
    0,
    Math.min(1, (due.end.getTime() - input.at.getTime()) / (due.end.getTime() - due.start.getTime())),
  );
  const amount = Math.floor(diff * fraction);
  // A computed ZERO (pinned at the very end of the credit month) is a real, auditable
  // outcome: the 0-amount entry records the decision AND is the idempotency marker.
  const applied = await applyEntry(tx, {
    userId: input.userId,
    lot: "plan",
    amount,
    entryType: "grant_plan_change_topup",
    idempotencyKey: `sale-plan-change-topup:${input.subscriptionId}:${input.requestId}`,
    refType: "sale_plan_change",
    refId: input.requestId,
    metadata: {
      invoiceId: input.invoiceId,
      requestId: input.requestId,
      previousMonthlyCredits: input.previousMonthlyCredits,
      newMonthlyCredits: input.newMonthlyCredits,
      periodStart: due.start.toISOString(),
      periodEnd: due.end.toISOString(),
      at: input.at.toISOString(),
      bindingVersion: input.bindingVersion,
    },
  });
  return { applied, amount, reason: applied ? undefined : "already_granted" };
}

// Credit month containing a timestamp, from the ORIGINAL immutable anchor/paid_through.
async function creditMonthOf(tx: any, subscriptionId: string, userId: string, at: Date) {
  const b = (
    await tx.execute(
      sql`SELECT credit_anchor,paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subscriptionId} AND user_id=${userId}`,
    )
  )[0];
  if (!b) fail("plan_change_transition_stale");
  return dueCreditMonth(new Date(b.credit_anchor as string), new Date(b.paid_through as string), at);
}

// Pinned topup basis for an upgrade: the provider-pinned quote's prorationAt when present,
// else the immutable snapshot's prorationAt (identical when a quote was pinned). Missing
// basis FAILS the transition - an upgrade NEVER finalizes without its atomic topup.
async function topupForUpgrade(tx: any, r: any, snap: any, userId: string, version: number, invoiceId: string) {
  const prorationAt = Number((r.provider_quote as any)?.prorationAt ?? snap?.prorationAt);
  if (!Number.isSafeInteger(prorationAt) || prorationAt <= 0) fail("plan_change_not_verified");
  const res = await issuePlanChangeTopup(tx, {
    userId,
    subscriptionId: String(r.subscription_id),
    requestId: String(r.id),
    invoiceId,
    previousMonthlyCredits: Number(snap?.current?.monthlyCredits ?? 0),
    newMonthlyCredits: Number(snap?.target?.monthlyCredits),
    at: new Date(prorationAt * 1000),
    bindingVersion: version,
  });
  if (!res.applied && res.reason !== "already_granted") fail("plan_change_not_verified"); // never masquerade
}

// Result: the committed new CurrentBinding, or {held:true} when a delayed upgrade crossed
// a credit-month reset - the request is durably marked held/renewal_boundary (an explicit,
// recoverable NOT-final state) and NOTHING else commits.
export async function transitionCurrentBinding(
  tx: any,
  input: { requestId: string; userId: string; providerInvoiceId: string; now?: number },
): Promise<CurrentBinding | { held: true; requestId: string }> {
  // Lock order: USER first (fulfillment/grant discipline), then the request row.
  await tx.execute(sql`SELECT id FROM "user" WHERE id=${input.userId} FOR NO KEY UPDATE`);
  await assertAccountNotDeleting(tx, input.userId);
  const r = (
    await tx.execute(
      sql`SELECT * FROM studio_plan_change_requests WHERE id=${input.requestId}::uuid AND user_id=${input.userId} FOR UPDATE`,
    )
  )[0];
  if (!r) fail("plan_change_request_missing");
  const snap = r.change_snapshot as any,
    cur = await currentBinding(tx, String(r.subscription_id), input.userId);
  if (String(r.status) === "finalized") {
    // Idempotent seam replay is READ-ONLY verification: the same bound provider invoice, the
    // same committed current version, and - for upgrades - the EXACT keyed topup marker the
    // atomic transition wrote. A missing or inconsistent marker is a diagnostic failure,
    // NEVER a late-minted grant: no legacy empty-finalization rows exist to repair (the
    // rejected candidate that could have produced them was never served).
    if (String(r.invoice_id ?? "") !== input.providerInvoiceId) fail("plan_change_invoice_binding_mismatch");
    if (cur && cur.stripePriceId === snap?.target?.priceId && cur.planKey === snap?.target?.planKey) {
      // The durable topup marker exists only when a topup was DUE (monthly allowance
      // increase). Same-tier interval switches keep the identical monthly allowance (same
      // monthly credit rule, phonemsg-01M7EJ2BHC0Z5JAXSBHMMHDGWJ) and commit with NO topup
      // entry, so their replay must not demand one.
      if (
        String(r.kind) === "upgrade" &&
        Number(snap?.target?.monthlyCredits) > Number(snap?.current?.monthlyCredits)
      ) {
        const marker = (
          await tx.execute(
            sql`SELECT ref_type,ref_id FROM studio_billing_ledger WHERE idempotency_key=${`sale-plan-change-topup:${String(r.subscription_id)}:${String(r.id)}`} AND entry_type='grant_plan_change_topup'`,
          )
        )[0];
        if (
          !marker ||
          String(marker.ref_type ?? "") !== "sale_plan_change" ||
          String(marker.ref_id ?? "") !== String(r.id)
        )
          fail("plan_change_not_verified");
      }

      return cur;
    }

    fail("plan_change_transition_conflict");
  }

  if (!["verified", "scheduled"].includes(String(r.status))) fail("plan_change_not_verified");
  if (typeof input.providerInvoiceId !== "string" || !input.providerInvoiceId) fail("plan_change_invoice_required");
  // Verified provider invoice binding: upgrades are bound at provider-pending time;
  // downgrades bind the paid cycle invoice here (once, immutably).
  if (r.invoice_id && String(r.invoice_id) !== input.providerInvoiceId) fail("plan_change_invoice_binding_mismatch");
  if (String(r.kind) === "upgrade" && String(r.invoice_id ?? "") !== input.providerInvoiceId)
    fail("plan_change_invoice_binding_mismatch");
  // The request must still describe the EFFECTIVE CURRENT world: a stale request (another
  // change landed, or facts drifted since preparation) never transitions.
  if (
    !cur ||
    cur.stripePriceId !== snap?.current?.priceId ||
    cur.planKey !== snap?.current?.planKey ||
    cur.interval !== snap?.current?.interval
  )
    fail("plan_change_transition_stale");
  if (snap?.current?.subscriptionId !== String(r.subscription_id) || snap?.current?.userId !== input.userId)
    fail("plan_change_transition_stale");
  // Target revalidation against the sale catalog: the sale row must still resolve with
  // exactly the prepared facts (id, interval, amount, credits, plan).
  const price = await findPlanSalePrice(String(snap?.target?.priceId ?? ""));
  if (
    !price ||
    String(price.sale.id) !== String(snap?.target?.saleId) ||
    price.interval !== snap?.target?.interval ||
    price.amountMinor !== snap?.target?.amountMinor ||
    price.monthlyCredits !== snap?.target?.monthlyCredits ||
    price.sale.plan_key !== snap?.target?.planKey
  )
    fail("plan_change_target_unverified");
  // The credit topup is owed only when the monthly allowance INCREASES (approved prorated
  // rule, phonemsg-01M7EKJFMD98QBRFQJYZJ6JT6Z). No-allowance-change immediate transitions
  // (same-tier monthly->yearly switches) owe nothing, so the renewal-boundary hold and the
  // topup below are both skipped - the binding still transitions (interval/price change).
  const allowanceIncrease =
    String(r.kind) === "upgrade" && Number(snap?.target?.monthlyCredits) > Number(snap?.current?.monthlyCredits);
  if (allowanceIncrease) {
    // Renewal boundary: a delayed upgrade whose pinned prorationAt lies in an EARLIER credit
    // month than the transition time must NOT add an old-month topup in the new month (and
    // never finalize without it). Durably mark the request held/renewal_boundary - an
    // explicit, recoverable NOT-final state reconciliation owns - and commit NOTHING else.
    const pAt = Number((r.provider_quote as any)?.prorationAt ?? snap?.prorationAt);
    if (!Number.isSafeInteger(pAt) || pAt <= 0) fail("plan_change_not_verified");
    const nowD = new Date((input.now ?? Math.floor(Date.now() / 1000)) * 1000);
    const pm = await creditMonthOf(tx, String(r.subscription_id), input.userId, new Date(pAt * 1000));
    const nm = await creditMonthOf(tx, String(r.subscription_id), input.userId, nowD);
    if (!pm || !nm || pm.start.getTime() !== nm.start.getTime()) {
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='held',hold_reason='renewal_boundary',updated_at=now() WHERE id=${String(r.id)}::uuid`,
      );
      return { held: true as const, requestId: String(r.id) };
    }
  }

  const next = (
    await tx.execute(
      sql`SELECT COALESCE(MAX(version),0)+1 AS v FROM studio_plan_current_bindings WHERE subscription_id=${String(r.subscription_id)}`,
    )
  )[0];
  const version = Number(next?.v ?? 1);
  await tx.execute(
    sql`INSERT INTO studio_plan_current_bindings(subscription_id,version,user_id,plan_key,sale_id,billing_interval,stripe_price_id,currency,amount_minor,monthly_credits,origin,plan_change_request_id,provider_invoice_id,livemode) VALUES(${String(r.subscription_id)},${version},${input.userId},${String(snap.target.planKey)},${String(snap.target.saleId)}::uuid,${String(snap.target.interval)},${String(snap.target.priceId)},'usd',${Number(snap.target.amountMinor)},${Number(snap.target.monthlyCredits)},${String(r.kind)},${String(r.id)}::uuid,${input.providerInvoiceId},${r.livemode === true})`,
  );
  const moved = await tx.execute(
    sql`UPDATE studio_billing_customers SET plan_key=${String(snap.target.planKey)},updated_at=now() WHERE user_id=${input.userId} AND stripe_subscription_id=${String(r.subscription_id)} RETURNING plan_key`,
  );
  if (moved.length !== 1) fail("plan_change_customer_mismatch");
  if (String(r.kind) === "upgrade") {
    // Extend paid-through to the VERIFIED new provider period end (proven by the paid
    // proration invoice at verification, recorded on the request row). Without this, an
    // immediate monthly->yearly switch leaves paid_through at the OLD monthly end and
    // monthly credit grants stop inside the paid year. The credit anchor is untouched:
    // monthly allowances continue on the original cadence and the balance is preserved
    // (approved: paid year starts after payment succeeds; same monthly credit rule).
    // Same-interval upgrades are a greatest() no-op.
    const vpe = r.verified_period_end ? new Date(r.verified_period_end as string) : null;
    if (!vpe || !Number.isSafeInteger(vpe.getTime())) fail("plan_change_not_verified");
    await tx.execute(
      sql`UPDATE studio_plan_sale_subscriptions SET paid_through=greatest(paid_through,${vpe!.toISOString()}::timestamptz),updated_at=now() WHERE stripe_subscription_id=${String(r.subscription_id)} AND user_id=${input.userId}`,
    );
    await tx.execute(
      sql`UPDATE studio_billing_customers SET plan_current_period_end=greatest(coalesce(plan_current_period_end,'epoch'::timestamp),${vpe!.toISOString()}::timestamptz),updated_at=now() WHERE user_id=${input.userId} AND stripe_subscription_id=${String(r.subscription_id)}`,
    );
  }

  if (String(r.status) === "scheduled") {
    // 2908 lifecycle guard: scheduled -> verified -> finalized, no direct finalize. The fully
    // validated paid cycle invoice at the target price IS the provider proof for a downgrade;
    // bind it once as the verification record (immutable-facts trigger allows null->value).
    await tx.execute(
      sql`UPDATE studio_plan_change_requests SET status='verified',invoice_id=${input.providerInvoiceId},updated_at=now() WHERE id=${String(r.id)}::uuid`,
    );
  }

  // Upgrades arrive already 'verified' with the bound proration invoice (untouched here).
  await tx.execute(
    sql`UPDATE studio_plan_change_requests SET status='finalized',updated_at=now() WHERE id=${String(r.id)}::uuid`,
  );
  if (allowanceIncrease) {
    // Approved topup, ATOMIC with the transition (same tx): version + plan_key + finalize +
    // topup all commit or all roll back. Basis is the durable pinned prorationAt - the same
    // timestamp the payment proration is pinned to (delayed payment cannot diverge money vs
    // credits). Same-month guaranteed by the boundary check above.
    await topupForUpgrade(tx, r, snap, input.userId, version, input.providerInvoiceId);
  }

  return {
    version,
    planKey: String(snap.target.planKey),
    saleId: String(snap.target.saleId),
    interval: snap.target.interval,
    stripePriceId: String(snap.target.priceId),
    amountMinor: Number(snap.target.amountMinor),
    monthlyCredits: Number(snap.target.monthlyCredits),
  };
}

// Standalone wrapper for the orchestration lane (HIS): opens the transaction. The
// fulfillment path uses transitionCurrentBinding inside its own transaction instead.
export async function runPlanChangeTransition(input: {
  requestId: string;
  userId: string;
  providerInvoiceId: string;
  now?: number;
}): Promise<CurrentBinding | { held: true; requestId: string }> {
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => transitionCurrentBinding(tx, input));
}

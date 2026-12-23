// Non-provider transaction core. No route, Stripe call, checkout or credit mutation.
// The workflow cash SALE lane (intent creation) was removed 2026-11-14 with the ended
// product path; this module now only applies verified refund/dispute events to
// historical orders (processor record keeping).
type DB = any;

const fail = (reason: string): never => {
  throw new Error(reason);
};

// Sole entry reserved for a future raw-body signature-verifying adapter. This
// module is NOT an authenticated webhook endpoint. bool is no authenticity proof.
export type VerifiedMoneyEvent = {
  id: string;
  order: string;
  payment: string;
  kind: "paid" | "refunded" | "disputed";
  amount: number;
  currency: string;
  exponent: number;
  digest: string;
  signatureVerified: true;
};

export async function applyMoneyEvent(db: DB, e: VerifiedMoneyEvent) {
  if (
    e.signatureVerified !== true ||
    !/^[a-f0-9]{64}$/.test(e.digest) ||
    !e.payment ||
    !e.id ||
    !["paid", "refunded", "disputed"].includes(e.kind)
  )
    fail("unverified_or_invalid_event");
  return db.begin(async (tx: DB) => {
    const inserted =
      await tx`insert into studio_money_payment_events(provider_event_id,order_id,event_type,signature_verified,payload_sha256,amount_minor,currency,currency_exponent,provider_payment_id) values(${e.id},null,${e.kind},true,${e.digest},${e.amount},${e.currency},${e.exponent},${e.payment}) on conflict do nothing returning provider_event_id`;
    if (!inserted.length) {
      const [existing] =
        await tx`select payload_sha256,provider_payment_id from studio_money_payment_events where provider_event_id=${e.id}`;
      if (existing.payload_sha256 !== e.digest || existing.provider_payment_id !== e.payment)
        fail("event_replay_mismatch");
      return { result: "duplicate" };
    }

    const [identity] = await tx`select buyer_id,workflow_id from studio_money_orders where id=${e.order}`;
    if (identity)
      await tx`select pg_advisory_xact_lock(hashtextextended(${identity.buyer_id + ":" + identity.workflow_id},0))`;
    const [o] = await tx`select * from studio_money_orders where id=${e.order} for update`;
    const reconcile = async (reason: string) => {
      await tx`update studio_money_payment_events set reconciliation_reason=${reason},processed_at=now() where provider_event_id=${e.id}`;
      return { result: "reconcile", reason };
    };
    if (!o) return reconcile("unknown_order");
    await tx`update studio_money_payment_events set order_id=${o.id} where provider_event_id=${e.id}`;
    if (Number(o.price_minor) !== e.amount || o.currency !== e.currency || o.currency_exponent !== e.exponent)
      return reconcile("money_mismatch");
    await tx`select pg_advisory_xact_lock(hashtextextended(${e.payment},1))`;
    if (
      (o.provider_payment_id && o.provider_payment_id !== e.payment) ||
      (await tx`select 1 from studio_money_orders where provider_payment_id=${e.payment} and id<>${o.id}`).length
    )
      return reconcile("payment_binding_mismatch");
    if (e.kind !== "paid") {
      if (["refunded", "disputed"].includes(o.status)) return reconcile("terminal_or_reordered");
      if (o.status !== "paid" && o.status !== "paid_reconcile") return reconcile("nonpaid_refund_or_dispute");
      // Owner refund/dispute access policy unresolved. Retain legacy/other access;
      // mark this order for review, never revoke an entitlement automatically.
      await tx`update studio_money_orders set status=${e.kind},provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
      return reconcile("access_policy_unresolved");
    }

    if (["refunded", "disputed", "paid", "paid_reconcile"].includes(o.status))
      return reconcile("terminal_or_reordered");
    // Negative payment state precedes any grant path (finding 2): a refund/dispute event
    // recorded for this payment (it may have arrived before this paid event) makes the order
    // terminal-negative; the payment is recorded, never granted.
    const [neg] =
      await tx`select event_type from studio_money_payment_events where provider_payment_id=${e.payment} and event_type in ('refunded','disputed') order by created_at asc limit 1`;
    if (neg) {
      await tx`update studio_money_orders set status=${neg.event_type},provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
      return reconcile("refund_or_dispute_precedes_payment");
    }

    const [w] = await tx`select owner_id,status,visibility from studio_workflows where id=${o.workflow_id} for share`;
    const eligible =
      w &&
      w.owner_id === o.seller_id &&
      o.buyer_id !== o.seller_id &&
      w.status === "active" &&
      w.visibility === "public" &&
      !(await tx`select 1 from studio_user_suspensions where user_id in (${o.buyer_id},${o.seller_id}) limit 1`).length;
    // Purchased-version policy remains unresolved: default stays no grant, even
    // for valid paid evidence. No environment toggle silently supplies policy.
    const reason =
      o.status !== "pending" || new Date(o.expires_at).getTime() <= Date.now()
        ? "late_payment"
        : !eligible
          ? "workflow_unavailable"
          : "purchased_version_policy_unresolved";
    await tx`update studio_money_orders set status='paid_reconcile',provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
    return reconcile(reason);
  });
}

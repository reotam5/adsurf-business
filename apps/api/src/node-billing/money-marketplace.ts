// Non-provider transaction core. No route, Stripe call, checkout or credit mutation.
// The caller must derive intent fields from a locked server-side price snapshot.
import { randomUUID } from 'node:crypto';
type DB = any;
export type MoneyIntent = { buyer: string; workflow: string; seller: string; version: number; title: string; priceBasis: string; amount: number; currency: string; exponent: number; key: string; expiresAt: Date; listingId?: string | null; publishedVersion?: number | null; publishedFingerprint?: string | null };
const fail = (reason: string): never => { throw new Error(reason); };
function validate(i: MoneyIntent) {
 if (!i.buyer || !i.seller || i.buyer === i.seller || !i.key || i.key.length > 200 || !Number.isSafeInteger(i.amount) || i.amount <= 0 || !Number.isInteger(i.exponent) || i.exponent < 0 || i.exponent > 3 || !/^[A-Z]{3}$/.test(i.currency) || !i.priceBasis || !Number.isInteger(i.version) || i.version < 1 || !(i.expiresAt instanceof Date) || i.expiresAt.getTime() <= Date.now()) fail('invalid_money_intent');
}
export async function createMoneyIntent(db: DB, i: MoneyIntent) {
 validate(i);
 return db.begin(async (tx: DB) => {
  await tx`select pg_advisory_xact_lock(hashtextextended(${i.buyer + ':' + i.workflow},0))`;
  const [old] = await tx`select * from studio_money_orders where buyer_id=${i.buyer} and idempotency_key=${i.key} for update`;
  if (old) {
   if (old.workflow_id !== i.workflow || old.seller_id !== i.seller || old.workflow_version !== i.version || Number(old.price_minor) !== i.amount || old.currency !== i.currency || old.currency_exponent !== i.exponent || old.price_basis_version !== i.priceBasis) fail('idempotency_binding_mismatch');
   // Publication binding: a re-published snapshot (fingerprint/version change) is a changed
   // purchase promise - refuse silent reuse of the old intent.
   if ((old.listing_id ?? null) !== (i.listingId ?? null) || (old.published_fingerprint ?? null) !== (i.publishedFingerprint ?? null) || (old.published_version ?? null) !== (i.publishedVersion ?? null)) fail('idempotency_binding_mismatch');
   if (old.status !== 'pending' || new Date(old.expires_at).getTime() <= Date.now()) fail('intent_not_reusable');
   return old;
  }
  await tx`update studio_money_orders set status='expired',updated_at=now() where buyer_id=${i.buyer} and workflow_id=${i.workflow} and status='pending' and expires_at<=now()`;
  // Temporary activation guard pending owner refund/repurchase policy, not a permanent product rule.
  if ((await tx`select 1 from studio_money_orders where buyer_id=${i.buyer} and workflow_id=${i.workflow} and status in ('pending','paid','paid_reconcile','disputed','refunded') limit 1`).length || (await tx`select 1 from studio_money_entitlements where buyer_id=${i.buyer} and workflow_id=${i.workflow} limit 1`).length) fail('existing_purchase_or_intent');
  const [row] = await tx`insert into studio_money_orders(id,buyer_id,workflow_id,seller_id,workflow_version,workflow_title_snapshot,seller_reference_snapshot,price_basis_version,price_minor,currency,currency_exponent,idempotency_key,status,expires_at,listing_id,published_version,published_fingerprint) values(${randomUUID()},${i.buyer},${i.workflow},${i.seller},${i.version},${i.title},${i.seller},${i.priceBasis},${i.amount},${i.currency},${i.exponent},${i.key},'pending',${i.expiresAt.toISOString()},${i.listingId ?? null},${i.publishedVersion ?? null},${i.publishedFingerprint ?? null}) returning *`;
  return row;
 });
}
// Sole entry reserved for a future raw-body signature-verifying adapter. This
// module is NOT an authenticated webhook endpoint. bool is no authenticity proof.
export type VerifiedMoneyEvent = { id: string; order: string; payment: string; kind: 'paid'|'refunded'|'disputed'; amount: number; currency: string; exponent: number; digest: string; signatureVerified: true };
export async function applyMoneyEvent(db: DB, e: VerifiedMoneyEvent) {
 if (e.signatureVerified !== true || !/^[a-f0-9]{64}$/.test(e.digest) || !e.payment || !e.id || !['paid','refunded','disputed'].includes(e.kind)) fail('unverified_or_invalid_event');
 return db.begin(async (tx: DB) => {
  const inserted = await tx`insert into studio_money_payment_events(provider_event_id,order_id,event_type,signature_verified,payload_sha256,amount_minor,currency,currency_exponent,provider_payment_id) values(${e.id},null,${e.kind},true,${e.digest},${e.amount},${e.currency},${e.exponent},${e.payment}) on conflict do nothing returning provider_event_id`;
  if (!inserted.length) {
   const [existing] = await tx`select payload_sha256,provider_payment_id from studio_money_payment_events where provider_event_id=${e.id}`;
   if (existing.payload_sha256!==e.digest || existing.provider_payment_id!==e.payment) fail('event_replay_mismatch');
   return {result:'duplicate'};
  }
  const [identity] = await tx`select buyer_id,workflow_id from studio_money_orders where id=${e.order}`;
  if (identity) await tx`select pg_advisory_xact_lock(hashtextextended(${identity.buyer_id + ':' + identity.workflow_id},0))`;
  const [o] = await tx`select * from studio_money_orders where id=${e.order} for update`;
  const reconcile = async (reason: string) => {
   await tx`update studio_money_payment_events set reconciliation_reason=${reason},processed_at=now() where provider_event_id=${e.id}`;
   return {result:'reconcile',reason};
  };
  if (!o) return reconcile('unknown_order');
  await tx`update studio_money_payment_events set order_id=${o.id} where provider_event_id=${e.id}`;
  if (Number(o.price_minor)!==e.amount || o.currency!==e.currency || o.currency_exponent!==e.exponent) return reconcile('money_mismatch');
  await tx`select pg_advisory_xact_lock(hashtextextended(${e.payment},1))`;
  if ((o.provider_payment_id && o.provider_payment_id!==e.payment) || (await tx`select 1 from studio_money_orders where provider_payment_id=${e.payment} and id<>${o.id}`).length) return reconcile('payment_binding_mismatch');
  if (e.kind !== 'paid') {
   if (['refunded','disputed'].includes(o.status)) return reconcile('terminal_or_reordered');
   if (o.status!=='paid' && o.status!=='paid_reconcile') return reconcile('nonpaid_refund_or_dispute');
   // Owner refund/dispute access policy unresolved. Retain legacy/other access;
   // mark this order for review, never revoke an entitlement automatically.
   await tx`update studio_money_orders set status=${e.kind},provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
   return reconcile('access_policy_unresolved');
  }
  if (['refunded','disputed','paid','paid_reconcile'].includes(o.status)) return reconcile('terminal_or_reordered');
  // Negative payment state precedes any grant path (finding 2): a refund/dispute event
  // recorded for this payment (it may have arrived before this paid event) makes the order
  // terminal-negative; the payment is recorded, never granted.
  const [neg] = await tx`select event_type from studio_money_payment_events where provider_payment_id=${e.payment} and event_type in ('refunded','disputed') order by created_at asc limit 1`;
  if (neg) {
   await tx`update studio_money_orders set status=${neg.event_type},provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
   return reconcile('refund_or_dispute_precedes_payment');
  }
  const [w] = await tx`select owner_id,status,visibility from studio_workflows where id=${o.workflow_id} for share`;
  const eligible = w && w.owner_id===o.seller_id && o.buyer_id!==o.seller_id && w.status==='active' && w.visibility==='public' && !(await tx`select 1 from studio_user_suspensions where user_id in (${o.buyer_id},${o.seller_id}) limit 1`).length;
  // Purchased-version policy remains unresolved: default stays no grant, even
  // for valid paid evidence. No environment toggle silently supplies policy.
  const reason = o.status!=='pending' || new Date(o.expires_at).getTime()<=Date.now() ? 'late_payment' : !eligible ? 'workflow_unavailable' : 'purchased_version_policy_unresolved';
  await tx`update studio_money_orders set status='paid_reconcile',provider_payment_id=${e.payment},updated_at=now() where id=${o.id}`;
  return reconcile(reason);
 });
}

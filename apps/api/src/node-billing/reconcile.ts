// CRD: authenticated, same-owner reconciliation of a completed PACK checkout.
// The embedded checkout can finish while the Stripe webhook never reaches this runtime.
// Only the session id comes from the client; everything else is verified against the
// canonical Stripe session/payment intent and the caller's own intent row, then fulfilled
// through the SAME shared function the webhook uses (fulfillPackCheckout, key
// `stripe:<sessionId>`), so webhook and reconcile together grant at most once.
// Plans are NOT reconciled here: subscription association, invoice binding and the plan
// grant policy gates are webhook-owned, so this route never claims plan credits.
// Setup sessions have no intent and are never found.
import { and, asc, count, eq, isNotNull } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "../db/index.js";
import { studioBillingCheckoutIntents } from "../db/node-billing-schema.js";
import { BILLING_POLICY, USD_PACKS } from "./catalog.js";
import { packAmountMatches, packLineMatches } from "./plan-sale-totals.js";
import { fulfillPackCheckout } from "./webhook.js";
import { BillingError, WebhookPermanent } from "./errors.js";
import { users } from "../db/schema.js";
import { attributionFromMetadata, dispatchPurchaseConversionInBackground } from "./conversions.js";

export type ReconcileResult =
  | { status: "fulfilled"; kind: "pack"; itemKey: string; newlyGranted: boolean }
  // Provider says payment is not (yet) complete. Nothing granted.
  | { status: "pending"; kind: "pack"; itemKey: string; reason: "payment_incomplete" | "payment_processing" }
  // Provider says the session expired unpaid. Authoritative: no payment was taken.
  | { status: "expired"; kind: "pack"; itemKey: string }
  // Plan intents: webhook-owned, nothing verified or granted here.
  | { status: "unsupported"; kind: "plan"; itemKey: string };

const refuse = (msg: string) => new BillingError("checkout_verification_failed", msg, 409);

export async function reconcileCheckoutSession(
  client: Stripe,
  input: { userId: string; sessionId: string; expectedLivemode: boolean },
): Promise<ReconcileResult> {
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(input.sessionId)) {
    throw new BillingError("invalid_session", "決済セッションが不正です。", 400);
  }
  const [intent] = await db.select().from(studioBillingCheckoutIntents).where(and(
    eq(studioBillingCheckoutIntents.sessionId, input.sessionId),
    eq(studioBillingCheckoutIntents.userId, input.userId),
  ));
  if (!intent) throw new BillingError("checkout_not_found", "購入情報が見つかりません。", 404);
  if (intent.kind !== "pack") return { status: "unsupported", kind: "plan", itemKey: intent.itemKey };
  const pack = (USD_PACKS as Record<string, { priceMinor: number; credits: number; currency: string }>)[intent.itemKey];
  // Fail closed: the intent must carry the customer and price it was created with.
  if (!pack || !intent.stripeCustomerId || !intent.stripePriceId) throw refuse("購入情報を確認できません。");

  const s = await client.checkout.sessions.retrieve(input.sessionId, { expand: ["payment_intent"] });
  if (s.id !== input.sessionId || s.livemode !== input.expectedLivemode || s.mode !== "payment") throw refuse("決済セッションを確認できません。");
  if (s.metadata?.userId !== intent.userId || s.metadata?.itemKey !== intent.itemKey) throw refuse("決済セッションの紐付けが一致しません。");
  const itemKey = intent.itemKey;
  if (s.status === "expired") {
    // Only claim "expired, nothing charged" when the provider state is consistent with it:
    // not paid and no succeeded payment intent. Contradictory or unverifiable -> refuse.
    const xpi = s.payment_intent;
    if (s.payment_status === "paid" || (xpi && (typeof xpi === "string" || xpi.status === "succeeded" || xpi.status === "processing"))) {
      throw refuse("決済セッションの状態を確認できません。");
    }
    // Canonical binding BEFORE any "expired" claim (and before recovery closes the intent):
    // the session must be this intent's customer, catalog price and single priced line.
    const xCust = typeof s.customer === "string" ? s.customer : s.customer?.id ?? null;
    if (xCust !== intent.stripeCustomerId) throw refuse("Stripeカスタマーが一致しません。");
    if (String(s.currency) !== "usd" || !packAmountMatches(s, pack.priceMinor, BILLING_POLICY.packTaxPosture)) throw refuse("金額がカタログと一致しません。");
    const xItems = await client.checkout.sessions.listLineItems(input.sessionId, { limit: 3 });
    const xLine = xItems.data.length === 1 && !xItems.has_more ? xItems.data[0] : null;
    if (!packLineMatches(xLine,s,intent.stripePriceId,pack.priceMinor)) throw refuse("購入明細が一致しません。");
    return { status: "expired", kind: "pack", itemKey };
  }
  if (s.status !== "complete") return { status: "pending", kind: "pack", itemKey, reason: "payment_incomplete" };

  const custId = typeof s.customer === "string" ? s.customer : s.customer?.id ?? null;
  if (custId !== intent.stripeCustomerId) throw refuse("Stripeカスタマーが一致しません。");
  if (String(s.currency) !== "usd" || !packAmountMatches(s, pack.priceMinor, BILLING_POLICY.packTaxPosture)) throw refuse("金額がカタログと一致しません。");

  // Payment proof comes from the payment intent, not session.payment_status alone.
  const pi = s.payment_intent;
  if (!pi || typeof pi === "string") throw refuse("支払い情報を確認できません。");
  if (pi.status === "processing" || s.payment_status !== "paid" && pi.status !== "succeeded") {
    return { status: "pending", kind: "pack", itemKey, reason: "payment_processing" };
  }
  const piCust = typeof pi.customer === "string" ? pi.customer : pi.customer?.id ?? null;
  // The PI collects the PAID total (pre-tax price + any automatic tax), so it is verified
  // against the already-verified session total - never against the pre-tax price directly.
  if (s.payment_status !== "paid" || pi.status !== "succeeded" || pi.livemode !== input.expectedLivemode
    || String(pi.currency) !== "usd" || Number(pi.amount_received) !== Number(s.amount_total) || piCust !== intent.stripeCustomerId) {
    throw refuse("支払い内容を確認できません。");
  }

  // Exactly one line, exact price and quantity; has_more would mean extra lines we never saw.
  const items = await client.checkout.sessions.listLineItems(input.sessionId, { limit: 3 });
  const line = items.data.length === 1 && !items.has_more ? items.data[0] : null;
  if (!packLineMatches(line,s,intent.stripePriceId,pack.priceMinor)) throw refuse("購入明細が一致しません。");

  let newlyGranted: boolean;
  try {
    ({ newlyGranted } = await fulfillPackCheckout(intent, s, { refType: "pack_purchase", refId: s.id, via: "reconcile" }));
  } catch (e) {
    // Binding / existing-ledger-entry mismatch is a definitive refusal, never a retryable 500.
    if (e instanceof WebhookPermanent) throw refuse("購入記録を確認できません。");
    throw e;
  }
  // TRK #58: same purchase conversion as the webhook lane; newlyGranted is exactly-once
  // across both lanes (ledger idempotency), so a webhook+reconcile pair reports once.
  if (newlyGranted) {
    const [buyer] = await db.select({ email: users.email }).from(users).where(eq(users.id, intent.userId));
    dispatchPurchaseConversionInBackground({
      eventId: String(s.id), userId: intent.userId, email: buyer?.email ?? null,
      valueUsd: pack.priceMinor / 100, currency: "usd", itemKey,
      kind: "pack", clickIds: attributionFromMetadata((s as { metadata?: Record<string, string | undefined> | null }).metadata ?? null),
    });
  }
  return { status: "fulfilled", kind: "pack", itemKey, newlyGranted };
}

// CRD: automatic recovery for a pack checkout whose browser never confirmed (modal closed
// while pending, tab closed, reload). Authority comes ONLY from the server: the caller's own
// durable pending pack intents. No client-supplied id is read. Each candidate goes through the
// same full verification + exactly-once fulfillment as reconcileCheckoutSession.
// Fair progress without any age cutoff (a paid session stays "complete" and fulfillable long
// after the unpaid-session lifetime): each pass takes the RECOVERY_MAX_INTENTS least recently
// examined pending pack intents (updated_at ascending), then
//   - provider-verified "expired" intents are closed (status expired) so they leave the set;
//   - intents still pending/unverified are touched (updated_at = now) so they rotate to the
//     back and can never starve an older paid intent behind them.
// Per-intent failures never fail the batch and never grant.
export const RECOVERY_MAX_INTENTS = 5;
// remaining: pending pack intents this pass did not examine (more passes needed for fair coverage).
// processing: examined intents whose payment is still processing at the provider (worth a bounded retry).
export type RecoverResult = { checked: number; fulfilled: number; newlyGranted: number; pending: number; expired: number; unverified: number; remaining: number; processing: number };

export async function recoverPendingPackCheckouts(
  client: Stripe,
  input: { userId: string; expectedLivemode: boolean },
): Promise<RecoverResult> {
  const cand = and(
    eq(studioBillingCheckoutIntents.userId, input.userId),
    eq(studioBillingCheckoutIntents.kind, "pack"),
    eq(studioBillingCheckoutIntents.status, "pending"),
    isNotNull(studioBillingCheckoutIntents.sessionId),
  );
  const [{ total }] = await db.select({ total: count() }).from(studioBillingCheckoutIntents).where(cand);
  const rows = await db.select({ id: studioBillingCheckoutIntents.id, sessionId: studioBillingCheckoutIntents.sessionId }).from(studioBillingCheckoutIntents).where(cand).orderBy(asc(studioBillingCheckoutIntents.updatedAt), asc(studioBillingCheckoutIntents.createdAt)).limit(RECOVERY_MAX_INTENTS);
  const out: RecoverResult = { checked: 0, fulfilled: 0, newlyGranted: 0, pending: 0, expired: 0, unverified: 0, remaining: Math.max(0, Number(total) - rows.length), processing: 0 };
  const settle = (id: string, status: "expired" | null) => db.update(studioBillingCheckoutIntents)
    .set({ ...(status ? { status } : {}), updatedAt: new Date() })
    .where(and(eq(studioBillingCheckoutIntents.id, id), eq(studioBillingCheckoutIntents.userId, input.userId), eq(studioBillingCheckoutIntents.status, "pending")));
  for (const r of rows) {
    if (!r.sessionId) continue;
    out.checked++;
    try {
      const x = await reconcileCheckoutSession(client, { userId: input.userId, sessionId: r.sessionId, expectedLivemode: input.expectedLivemode });
      if (x.status === "fulfilled") { out.fulfilled++; if (x.newlyGranted) out.newlyGranted++; }
      else if (x.status === "expired") { out.expired++; await settle(r.id, "expired"); }
      else { if (x.status === "pending") { out.pending++; if (x.reason === "payment_processing") out.processing++; } await settle(r.id, null); }
    } catch {
      out.unverified++;
      try { await settle(r.id, null); } catch { /* rotation is best effort */ }
    }
  }
  return out;
}

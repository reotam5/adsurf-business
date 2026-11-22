import {recoveryContext} from "../recovery-context.js";
import {startOwnedInterval} from '../owned-interval.js';
import {reconcileOwnedSetupCompletion} from './billing-auxiliary.js';
import {boundedProvider} from './provider-boundary.js';
import {assertAccountFinancialAdmission,assertAccountNotDeleting} from './account-deletion-fence.js';
import{fulfillPlanChangeInvoice}from"./plan-change-webhook.js";
import{verifySaleCheckout,fulfillSaleInvoice,fulfillScheduledSaleUpdate}from'./plan-sale-webhook.js';
// Stripe TEST-mode checkout lifecycle + webhook processing for the revamp billing module.
//
// Rules (lead review 2026-11-04, all enforced here):
// - No external Stripe call ever happens inside a DB transaction. The durable checkout intent
//   row is written FIRST (its id is the Stripe idempotency key), so a rollback can never
//   orphan an unrecorded paid session, and a concurrent plan checkout sees the pending intent.
// - Every subscription lifecycle write is serialized per user (FOR NO KEY UPDATE user lock)
//   and the current-subscription check + state write happen in ONE transaction (no TOCTOU).
// - Event payloads are never trusted for lifecycle state: subscription.updated/.deleted and
//   invoice.paid re-retrieve the CANONICAL subscription from Stripe before applying anything.
//   An event whose subscription id is not the customer's current subscription is stale:
//   recorded and skipped, never applied (old events cannot overwrite a newer subscription).
// - invoice.paid must bind: owned checkout intent association, metadata userId/itemKey,
//   customer match (subscription + invoice vs stored customer), catalog price match on the
//   actual line item, exact amount_paid (NO amount_due fallback), currency usd, and a period
//   taken ONLY from that verified matching line item (no event.created invention), bounded to
//   a monthly span. Anything unverifiable -> permanent skip, never a grant.
// - Permanent failures (validation/binding/staleness) are recorded + acknowledged (200), so
//   Stripe stops retrying; they stay visible in studio_billing_stripe_events for reconcile.
//   Genuinely transient states (owned intent not committed yet within the retry window,
//   internal errors) return 500 so Stripe retries. NO automatic grant, ever.
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import {
  studioBillingCheckoutIntents, studioBillingCustomers, studioBillingLedger,
  studioBillingPendingEvents, studioBillingStripeEvents,
} from "../db/node-billing-schema.js";
import { BILLING_POLICY, USD_PACKS } from "./catalog.js";
import { PLAN_VALUES } from "./plan-value-policy.js";
import { grantCreditsThen } from "./ledger.js";
import { BillingError, WebhookPermanent, WebhookTransient } from "./errors.js";
import { expectedStripeLivemode } from "./stripe.js";
import { packAmountMatches, packLineMatches, saleCheckoutAmountMatches } from "./plan-sale-totals.js";
import { onMoneyRefundOrDispute } from "./money-stripe.js";
import { findPlanSalePrice } from "./plan-sales.js";

// Informational only (reconcile display). A pending intent is NEVER expired locally on a
// timer: its Stripe session may still be open and payable (security review 2026-11-04).
// Closure requires verifying the external session (retrieve/expire) or webhook completion.
export const PLAN_INTENT_TTL_MS = 30 * 60 * 1000;
// An unknown owned-intent/association is only retried while the event is this young
// (covers the commit-ordering race where the webhook arrives before our own commit).
// Older unknown events are permanently skipped for manual reconcile - retrying forever
// can never succeed.
export const WEBHOOK_RETRY_WINDOW_MS = 60 * 60 * 1000;
// Plans are monthly; a verified line-item period longer than this is not ours.
const MAX_PLAN_PERIOD_MS = 32 * 24 * 60 * 60 * 1000;

const isActive = (status: string) => status === "active" || status === "trialing";

async function lockUser(tx: any, userId: string) {
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!u) throw new WebhookPermanent("user_not_found", "unknown user on billing lifecycle event");
  await assertAccountNotDeleting(tx,userId);
}

// Retry only while young; a permanently unknown reference is skipped + recorded.
function unknownReference(eventCreatedSec: number, code: string, msg: string): never {
  if (Date.now() - eventCreatedSec * 1000 < WEBHOOK_RETRY_WINDOW_MS) throw new WebhookTransient(code, msg);
  throw new WebhookPermanent(code, msg);
}

// ---------- Checkout (finding 1: durable pending intent, external calls outside any tx) ----------

// Tx A only: validation + durable intent row. Caller performs Stripe calls afterwards.
// A live pending intent is REUSED, never replaced: its external session may still be payable,
// or its sessions.create may have succeeded during a timeout. The caller must verify/expire
// the external session before a fresh intent is allowed, or retry creation with the SAME
// intent id as the idempotency key (Stripe replays the original session if it exists).
export type BeginCheckoutResult =
  | { outcome: "created"; intentId: string; stripeCustomerId: string | null }
  | { outcome: "existing"; intentId: string; sessionId: string | null; itemKey: string; kind: "pack" | "plan"; stripeCustomerId: string | null; stripePriceId:string|null };

export async function beginCheckoutIntent(input: {
  userId: string; itemKey: string; kind: "pack" | "plan"; stripePriceId: string;
}): Promise<BeginCheckoutResult> {
  return db.transaction(async (tx) => {
    await lockUser(tx, input.userId);
    await assertAccountFinancialAdmission(tx,input.userId);
    const [customer] = await tx.select().from(studioBillingCustomers)
      .where(eq(studioBillingCustomers.userId, input.userId));
    if (input.kind === "plan" && customer?.stripeSubscriptionId) {
      // Guard on the stored subscription id ALONE, not id+planKey: the lifecycle handler
      // (onSubscriptionLifecycle) clears both together on lapse and checkout sets both
      // together on purchase, so id-present + planKey-absent is a mid-transition or
      // unverified state - never a clean re-subscribe. Fail closed in both branches; the
      // guidance never sends the user to cancel/rebuy.
      if (customer.planKey) {
        throw new BillingError("plan_already_active", "現在ご利用中のプランがあるため、新しいプランの購入はできません。", 409);
      }
      throw new BillingError("plan_binding_unverified", "支払い状況を確認できないため、新しいプランの購入はできません。しばらくしてからお試しください。", 409);
    }
    const pendings = await tx.select().from(studioBillingCheckoutIntents)
      .where(and(
        eq(studioBillingCheckoutIntents.userId, input.userId),
        eq(studioBillingCheckoutIntents.kind, input.kind),
        eq(studioBillingCheckoutIntents.status, "pending"),
      ))
      .orderBy(desc(studioBillingCheckoutIntents.createdAt));
    // Plan: any live pending plan intent blocks a second plan session. Pack: only the same
    // item is reused; different pack items may coexist (each paid session delivers its pack).
    const existing = pendings.find((p: any) => input.kind === "plan" || p.itemKey === input.itemKey);
    if (existing) {
      return {
        outcome: "existing", intentId: existing.id, sessionId: existing.sessionId,
        itemKey: existing.itemKey, kind: existing.kind as "pack" | "plan",
        stripeCustomerId: existing.stripeCustomerId,stripePriceId:existing.stripePriceId,
      };
    }
    const [row] = await tx.insert(studioBillingCheckoutIntents).values({
      userId: input.userId, itemKey: input.itemKey, kind: input.kind,
      status: "pending", stripePriceId: input.stripePriceId,
      stripeCustomerId: customer?.stripeTestCustomerId ?? null,
      expiresAt: new Date(Date.now() + PLAN_INTENT_TTL_MS),
    }).returning({ id: studioBillingCheckoutIntents.id });
    return { outcome: "created", intentId: row.id, stripeCustomerId: customer?.stripeTestCustomerId ?? null };
  });
}

// Close an intent ONLY after the external session is verified (retrieve said expired, we
// expired it ourselves, or it completed). Never called on a timer alone.
export async function closeCheckoutIntent(intentId: string, status: "expired" | "completed") {
  await db.update(studioBillingCheckoutIntents)
    .set({ status, updatedAt: new Date() })
    .where(eq(studioBillingCheckoutIntents.id, intentId));
}

export async function attachStripeCustomer(intentId: string, userId: string, stripeCustomerId: string) {
  await db.insert(studioBillingCustomers).values({ userId, stripeTestCustomerId: stripeCustomerId })
    .onConflictDoUpdate({
      target: studioBillingCustomers.userId,
      set: { stripeTestCustomerId: stripeCustomerId, updatedAt: new Date() },
    });
  await db.update(studioBillingCheckoutIntents)
    .set({ stripeCustomerId, updatedAt: new Date() })
    .where(eq(studioBillingCheckoutIntents.id, intentId));
}

export async function attachCheckoutSession(intentId: string, sessionId: string) {
  await db.update(studioBillingCheckoutIntents)
    .set({ sessionId, updatedAt: new Date() })
    .where(eq(studioBillingCheckoutIntents.id, intentId));
}

// ONLY for deterministic rejections (StripeInvalidRequestError: bad price/params - retry
// would fail identically). Timeout/5xx leaves the intent pending for same-key retry.
export async function failCheckoutIntent(intentId: string) {
  await db.update(studioBillingCheckoutIntents)
    .set({ status: "failed", updatedAt: new Date() })
    .where(eq(studioBillingCheckoutIntents.id, intentId))
    .catch(() => {});
}

// Full checkout-session resolution with external-session verification (security 2026-11-04).
// Guarantees: at most ONE open payable session per plan intent lineage; a timed-out create is
// retried with the SAME intent id as idempotency key (Stripe replays the original session);
// an old open session for a different item is expired BEFORE a fresh intent is created, so it
// can never be paid afterwards.
export async function resolveCheckoutSession(client: Stripe, input: {
  userId: string; userEmail?: string | null; itemKey: string; kind: "pack" | "plan"; stripePriceId: string; webUrl: string; returnTo?: string | null;
}): Promise<{ sessionId: string; url: string | null; clientSecret: string | null }> {
  let begin = await beginCheckoutIntent(input);
  if(begin.outcome==='existing'&&!begin.sessionId&&(begin.itemKey!==input.itemKey||begin.stripePriceId!==input.stripePriceId))throw new BillingError('plan_checkout_in_progress','前の購入処理を確認中です。元のプランで再試行してください。',409);
  if (begin.outcome === "existing" && begin.sessionId) {
    const sess = await client.checkout.sessions.retrieve(begin.sessionId);
    if (sess.status === "open") {
      if (begin.itemKey === input.itemKey && begin.stripePriceId===input.stripePriceId) {
        // Continue the SAME session: no new external object, no duplicate charge path.
        // Embedded checkout (EMB): only an embedded session (no redirect url, has
        // client_secret) can be mounted in-page. A hosted remnant from before the
        // switch falls through: expired so it can never be paid, then recreated embedded.
        if (!sess.url && sess.client_secret) {
          await ensureCustomerEmail(client, begin.stripeCustomerId, input.userEmail);
          return { sessionId: sess.id, url: null, clientSecret: sess.client_secret };
        }
      }
      // Different item or hosted remnant: expire the old session first so it can never be paid.
      await client.checkout.sessions.expire(sess.id);
      await closeCheckoutIntent(begin.intentId, "expired");
    } else if (sess.status === "expired") {
      await closeCheckoutIntent(begin.intentId, "expired");
    } else {
      // complete: paid, webhook may not have processed yet. For a plan, a second session
      // would stack a subscription - refuse and let the webhook/reconcile settle first.
      if (begin.kind === "plan") {
        throw new BillingError("plan_checkout_in_progress", "プランの購入処理を確認中です。しばらく待ってから再度お試しください。", 409);
      }
      await closeCheckoutIntent(begin.intentId, "completed");
    }
    begin = await beginCheckoutIntent(input);
    if (begin.outcome !== "created") {
      throw new BillingError("checkout_state_conflict", "購入状態の競合を検出しました。しばらく待ってから再度お試しください。", 409);
    }
  }
  let customerId = begin.stripeCustomerId;
  if (!customerId) {
    const created = await client.customers.create(
      { ...(input.userEmail ? { email: input.userEmail } : {}), metadata: { userId: input.userId } },
      { idempotencyKey: `studio-cust:${input.userId}` },
    );
    customerId = created.id;
    await attachStripeCustomer(begin.intentId, input.userId, customerId);
  } else {
    await ensureCustomerEmail(client, customerId, input.userEmail);
  }
  try {
    // Stripe supports this session override before the installed SDK type does.
    const managedPaymentsOverride = { managed_payments: { enabled: false } };
    const session = await client.checkout.sessions.create({
      ...managedPaymentsOverride,
      mode: input.kind === "pack" ? "payment" : "subscription",
      // EMB: embedded in-page checkout (probe 2026-11-08 confirmed compatible with the
      // current Managed Payments setup for both payment and subscription modes).
      ui_mode: "embedded",
      return_url: `${input.webUrl}${input.returnTo ?? "/billing"}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      customer: customerId,
      line_items: [{ price: input.stripePriceId, quantity: 1 }],
      automatic_tax: { enabled: true },
      customer_update: { address: "auto" },
      metadata: { userId: input.userId, itemKey: input.itemKey },
      ...(input.kind === "plan"
        ? { subscription_data: { metadata: { userId: input.userId, itemKey: input.itemKey } } }
        : // PAY: a pack purchase must SAVE the card - the Run gate (payment_method_required)
          // and the purchase modal's own copy both promise it. Without setup_future_usage
          // Stripe collects the payment but detaches no card, leaving the buyer blocked.
          // Saved on_session only: saving a card grants no off-session recovery authority
          // while EST consent is unresolved.
          { payment_intent_data: { setup_future_usage: "on_session" as const } }),
    }, { idempotencyKey: `studio-intent:${begin.intentId}` });
    await attachCheckoutSession(begin.intentId, session.id);
    return { sessionId: session.id, url: session.url ?? null, clientSecret: session.client_secret ?? null };
  } catch (e: any) {
    // Deterministic rejection: close the intent. Timeout/5xx: Stripe may have accepted -
    // keep the intent pending so the next attempt retries with the SAME idempotency key.
    if (e?.type === "StripeInvalidRequestError") await failCheckoutIntent(begin.intentId);
    throw e;
  }
}

// BUY: fill a MISSING Stripe customer email from the AdSurf account email so Checkout
// renders it prefilled and not editable. Never overwrite an existing Stripe-side
// billing email; a deleted customer or fetch failure must not block checkout.
async function ensureCustomerEmail(client: Stripe, customerId: string | null, email: string | null | undefined): Promise<void> {
  if (!customerId || !email) return;
  const existing = await client.customers.retrieve(customerId);
  if (!("deleted" in existing && existing.deleted) && !existing.email) {
    await client.customers.update(customerId, { email }, { idempotencyKey: `studio-cust-email:${customerId}:${email}` });
  }
}

// ---------- Webhook processing ----------

export type WebhookOutcome = { outcome: "processed" | "skipped" | "pending"; detail?: string };
type Log = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) => void;
const PLAN_SALE_REVIEW_EVENTS = [
  "charge.refunded", "charge.refund.updated", "refund.created", "refund.updated", "refund.failed",
  "charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed",
  "charge.dispute.funds_reinstated", "charge.dispute.funds_withdrawn",
] as const;
const isPlanSaleReviewEvent = (type: string) => (PLAN_SALE_REVIEW_EVENTS as readonly string[]).includes(type);
const stripeObjectId = (value: any): string | null => typeof value === "string" ? value : typeof value?.id === "string" ? value.id : null;
type RefundRecordKind = "refunded" | "refund_failed" | "refund_review" | "disputed";
const refundRecordKind = (type: string, payload: any): RefundRecordKind => {
  if (!type.includes("refund")) return "disputed";
  if (type === "refund.failed" || payload?.status === "failed") return "refund_failed";
  if (type === "charge.refunded" || payload?.status === "succeeded") return "refunded";
  // `refund.created` and `refund.updated` also carry pending, requires_action,
  // and canceled objects. Keep those visible for review without claiming money moved.
  return "refund_review";
};

export async function processStripeEvent(client: Stripe, event: Stripe.Event, log: Log, opts?: { payloadSha256?: string; copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>; expectedLivemode?: boolean }): Promise<WebhookOutcome> {
  if (event.type === "checkout.session.completed") {
    // The workflow cash sale lane was removed 2026-11-14 (owner: no real customers; sales
    // already 410). No new money session can exist; refunds/disputes on historical orders
    // are still recorded below via onMoneyRefundOrDispute.
    return onCheckoutCompleted(client, event, log, opts?.expectedLivemode);
  }
  if (event.type === "charge.refunded" || event.type === "charge.refund.updated" || event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed" || event.type === "charge.dispute.created") {
    const packRefund = await recordPackRefundIfOwned(client, event, log);
    if (packRefund) return packRefund;
    const planHold = await recordPlanSaleReviewHold(client, event, log, opts?.expectedLivemode);
    if (planHold) return planHold;
    if (event.type.includes("refund") && event.type !== "charge.refunded") {
      return { outcome: "processed", detail: "refund_status_recorded_without_reversal" };
    }
    return onMoneyRefundOrDispute(client, event, opts?.payloadSha256, log, opts?.copyRevoker);
  }
  if (isPlanSaleReviewEvent(event.type)) {
    const planHold = await recordPlanSaleReviewHold(client, event, log, opts?.expectedLivemode);
    return planHold ?? { outcome: "processed" };
  }
  if (event.type === "invoice.paid") return onInvoicePaid(client, event, log, opts?.expectedLivemode);
  if (event.type === "customer.subscription.updated") return onSubscriptionLifecycle(client, event, log, false);
  if (event.type === "customer.subscription.deleted") return onSubscriptionLifecycle(client, event, log, true);
  return { outcome: "processed" };
}

// Pack refund/dispute SAFETY NET: a refunded or disputed pack charge is recorded durably
// and surfaced on the admin refunds view, with NO automatic credit movement. The pack
// refund policy is settled (full refund within 7 days, none of that pack's credits used;
// user original phonemsg-01M7E54DQY0GHE6XXPF1AXXK4Q) and executed through the
// owner-reviewed admin lane (pack-refunds.ts); this webhook lane stays record-only so
// dashboard-side refunds/disputes remain visible for owner-settled credit handling.
// Idempotent by
// event id; returns null when the charge is not an owned pack payment (money lane, plans,
// unknown) so those flows continue unchanged.
async function recordPackRefundIfOwned(client: Stripe, event: Stripe.Event, log: Log): Promise<WebhookOutcome | null> {
  const obj = event.data.object as any;
  let paymentId = stripeObjectId(obj?.payment_intent) ?? "";
  if (!paymentId) {
    const chargeId = event.type === "charge.refunded" ? stripeObjectId(obj?.id) : stripeObjectId(obj?.charge);
    if (chargeId) {
      const charge: any = await client.charges.retrieve(chargeId);
      paymentId = stripeObjectId(charge?.payment_intent) ?? "";
    }
  }
  if (!paymentId) return null;
  const sessions = await client.checkout.sessions.list({ payment_intent: paymentId, limit: 1 } as any);
  const session = sessions?.data?.[0];
  if (!session?.id) return null;
  const [intent] = await db.select().from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.sessionId, String(session.id)));
  if (!intent || intent.kind !== "pack") return null;
  const kind = refundRecordKind(event.type, obj);
  const rawAmount = Number(event.type === "charge.refunded" ? (obj.amount_refunded ?? obj.amount ?? 0) : (obj.amount ?? 0));
  await db.execute(sql`
    INSERT INTO studio_billing_pack_refunds (event_id, kind, user_id, session_id, payment_intent_id, amount_minor, currency)
    VALUES (${String(event.id)}, ${kind}, ${intent.userId}, ${String(session.id)}, ${paymentId}, ${Number.isSafeInteger(rawAmount) ? rawAmount : 0}, ${String(obj.currency ?? "").toUpperCase()})
    ON CONFLICT (event_id) DO NOTHING`);
  log("warn", { eventId: event.id, userId: intent.userId, sessionId: String(session.id), kind }, "pack refund/dispute recorded; credits unchanged pending owner policy");
  return { outcome: "processed" };
}

// A subscription refund/dispute is a review hold, not an automatic access or credit
// reversal. Stripe's signed event only supplies a starting point: re-read Charge,
// Invoice, Subscription, and the app's owned checkout binding before opening a hold.
async function recordPlanSaleReviewHold(client: Stripe, event: Stripe.Event, log: Log, expectedLivemode?: boolean): Promise<WebhookOutcome | null> {
  const payload = event.data.object as any;
  let chargeId = event.type === "charge.refunded"
    ? stripeObjectId(payload?.id)
    : stripeObjectId(payload?.charge ?? (event.type.startsWith("charge.dispute.") ? payload?.id : null));
  if (!chargeId && event.type.includes("refund")) {
    const paymentIntentId = stripeObjectId(payload?.payment_intent);
    if (paymentIntentId) {
      const paymentIntent: any = await client.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] } as any);
      chargeId = stripeObjectId(paymentIntent?.latest_charge);
    }
  }
  if (!chargeId) return null;
  const charge: any = await client.charges.retrieve(chargeId);
  const paymentIntentId = stripeObjectId(charge?.payment_intent);
  let invoiceId = stripeObjectId(charge?.invoice);
  let invoicePayment: any = null;
  // Newer Stripe API versions surface Charge -> PaymentIntent and Invoice ->
  // InvoicePayment, rather than Charge -> Invoice. Resolve the canonical link through
  // Stripe's InvoicePayment endpoint when the legacy Charge.invoice field is absent.
  if (!invoiceId && paymentIntentId && client.invoicePayments?.list) {
    const payments = await client.invoicePayments.list({
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      limit: 10,
    });
    const matches = payments.data.filter((row: any) =>
      row.status === "paid" && row.payment?.type === "payment_intent"
      && stripeObjectId(row.payment?.payment_intent) === paymentIntentId);
    if (matches.length > 1) {
      throw new WebhookPermanent("plan_review_invoice_ambiguous", "請求書と決済の紐付けが一意ではありません。");
    }
    invoicePayment = matches[0] ?? null;
    invoiceId = stripeObjectId(invoicePayment?.invoice);
  }
  if (!invoiceId) return null; // a non-invoice charge cannot be a plan-sale invoice.
  const invoice: any = await client.invoices.retrieve(invoiceId, { expand: ["lines.data.price", "payments.data.payment.payment_intent"] });
  const subscriptionId = stripeObjectId(invoice?.parent?.subscription_details?.subscription ?? invoice?.subscription);
  if (!subscriptionId) return null;
  const subscription: any = await client.subscriptions.retrieve(subscriptionId);
  const eventLane = expectedLivemode ?? event.livemode;
  if (event.livemode !== eventLane || charge?.livemode !== eventLane || invoice?.livemode !== eventLane || subscription?.livemode !== eventLane
      || (invoicePayment && invoicePayment.livemode !== eventLane)) {
    throw new WebhookPermanent("plan_review_livemode_mismatch", "決済モードが一致しません。");
  }
  const userId = String(subscription?.metadata?.userId ?? "");
  const planKey = String(subscription?.metadata?.itemKey ?? "");
  if (!userId || !(PLAN_VALUES as Record<string, unknown>)[planKey]) return null;
  const [binding] = await db.execute(sql`SELECT stripe_subscription_id,user_id,plan_key,sale_id,currency,amount_minor,billing_interval,stripe_price_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subscriptionId}`) as any[];
  if (!binding) {
    // Synchronous test disputes and real event reordering can beat the app's
    // Checkout association. Persist before acknowledging, then replay after binding.
    await db.insert(studioBillingPendingEvents).values({
      eventId: event.id, type: event.type, subscriptionId,
      payload: event as any, state: "pending", detail: "subscription_review_binding_not_committed",
      eventCreated: new Date(event.created * 1000),
    }).onConflictDoNothing({ target: studioBillingPendingEvents.eventId });
    log("warn", { eventId: event.id, subscriptionId }, "subscription refund/dispute held pending owned sale binding");
    return { outcome: "pending", detail: "subscription_review_binding_not_committed" };
  }
  const [intent] = await db.execute(sql`SELECT user_id,item_key,kind,stripe_customer_id FROM studio_billing_checkout_intents WHERE stripe_subscription_id=${subscriptionId} AND kind='plan' ORDER BY created_at DESC LIMIT 1`) as any[];
  const [customer] = await db.execute(sql`SELECT stripe_test_customer_id FROM studio_billing_customers WHERE user_id=${userId} AND stripe_subscription_id=${subscriptionId}`) as any[];
  const invoiceCustomer = stripeObjectId(invoice?.customer);
  const chargeCustomer = stripeObjectId(charge?.customer);
  const subscriptionCustomer = stripeObjectId(subscription?.customer);
  const invoicePaymentIntentIds = [
    stripeObjectId(invoice?.payment_intent),
    ...((invoice?.payments?.data ?? []).map((row: any) => row?.payment?.type === "payment_intent"
      ? stripeObjectId(row?.payment?.payment_intent)
      : null)),
  ].filter((id: string | null): id is string => !!id);
  const invoicePaymentIntentId = invoicePaymentIntentIds.includes(paymentIntentId ?? "") ? paymentIntentId : null;
  let ownedPlanSaleLineCount = 0;
  for (const line of invoice?.lines?.data ?? []) {
    const rawPrice = line?.pricing?.price_details?.price ?? line?.price;
    const priceId = stripeObjectId(rawPrice);
    if (!priceId) continue;
    const salePrice = await findPlanSalePrice(priceId);
    if (!salePrice) continue;
    const linePrice = rawPrice && typeof rawPrice === "object" ? rawPrice : null;
    const linePriceMatchesCatalog = !linePrice || (
      stripeObjectId(linePrice) === priceId
      && Number(linePrice.unit_amount) === Number(salePrice.amountMinor)
      && String(linePrice.currency ?? "").toLowerCase() === salePrice.currency
      && linePrice.recurring?.interval === salePrice.interval
      && String(linePrice.metadata?.sale_id ?? "") === String(salePrice.sale.id)
      && linePrice.metadata?.plan_key === salePrice.sale.plan_key
    );
    if (!linePriceMatchesCatalog) {
      throw new WebhookPermanent("plan_review_sale_mismatch", "請求書の商品が購入済みプランと一致しません。");
    }
    let saleBindingMatches = String(binding?.sale_id) === String(salePrice.sale.id)
      && binding?.plan_key === salePrice.sale.plan_key
      && binding?.stripe_price_id === priceId
      && binding?.billing_interval === salePrice.interval
      && Number(binding?.amount_minor) === Number(salePrice.amountMinor);
    if (!saleBindingMatches) {
      const [versionedBinding] = await db.execute(sql`SELECT user_id,plan_key,sale_id,billing_interval,stripe_price_id,currency,amount_minor
        FROM studio_plan_current_bindings
        WHERE subscription_id=${subscriptionId} AND user_id=${userId} AND sale_id=${String(salePrice.sale.id)}::uuid
          AND stripe_price_id=${priceId} AND plan_key=${String(salePrice.sale.plan_key)} AND billing_interval=${String(salePrice.interval)}
          AND currency='usd' AND amount_minor=${Number(salePrice.amountMinor)} AND livemode=${eventLane}
          AND (${invoice?.billing_reason !== "subscription_update"} OR provider_invoice_id=${invoiceId})
        LIMIT 1`) as any[];
      saleBindingMatches = !!versionedBinding;
    }
    if (!saleBindingMatches) {
      throw new WebhookPermanent("plan_review_sale_mismatch", "請求書の販売条件を購入記録と照合できません。");
    }
    ownedPlanSaleLineCount++;
  }
  if (!intent || !customer || binding.user_id !== userId || binding.plan_key !== planKey || binding.currency !== "usd"
      || intent.user_id !== userId || intent.item_key !== planKey || intent.kind !== "plan"
      || !intent.stripe_customer_id || intent.stripe_customer_id !== customer.stripe_test_customer_id
      || invoiceCustomer !== chargeCustomer || chargeCustomer !== subscriptionCustomer
      || chargeCustomer !== intent.stripe_customer_id || !paymentIntentId || paymentIntentId !== invoicePaymentIntentId
      || String(invoice?.currency ?? "").toLowerCase() !== "usd" || String(charge?.currency ?? "").toLowerCase() !== "usd"
      || ownedPlanSaleLineCount === 0
      || !Number.isSafeInteger(Number(payload?.amount ?? payload?.amount_refunded ?? charge?.amount))) {
    throw new WebhookPermanent("plan_review_binding_mismatch", "決済とプランの紐付けを確認できません。");
  }
  const kind = refundRecordKind(event.type, payload);
  const amount = Number(event.type === "charge.refunded"
    ? payload?.amount_refunded ?? payload?.amount ?? 0
    : payload?.amount ?? charge?.amount_refunded ?? charge?.amount ?? 0);
  const eventCreated = Number.isSafeInteger(event.created) ? Math.max(0, event.created) : 0;
  await db.transaction(async (tx) => {
    // Serialize opening a hold with the monthly grant path, which takes this same
    // user-row lock before it checks for open subscription holds.
    await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR NO KEY UPDATE`);
    await tx.execute(sql`INSERT INTO studio_plan_sale_review_holds
        (stripe_charge_id,stripe_payment_intent_id,stripe_invoice_id,stripe_subscription_id,user_id,kind,event_type,amount_minor,currency,status,latest_event_id,latest_event_created)
      VALUES (${chargeId},${paymentIntentId},${invoiceId},${subscriptionId},${userId},${kind},${event.type},${amount},'USD','open',${event.id},to_timestamp(${eventCreated}))
      ON CONFLICT (stripe_charge_id) DO UPDATE SET
        stripe_payment_intent_id=EXCLUDED.stripe_payment_intent_id,
        stripe_invoice_id=EXCLUDED.stripe_invoice_id,
        stripe_subscription_id=EXCLUDED.stripe_subscription_id,
        user_id=EXCLUDED.user_id,kind=EXCLUDED.kind,event_type=EXCLUDED.event_type,
        amount_minor=EXCLUDED.amount_minor,currency=EXCLUDED.currency,status='open',
        latest_event_id=EXCLUDED.latest_event_id,latest_event_created=EXCLUDED.latest_event_created,
        review_note=NULL,reviewed_by=NULL,reviewed_at=NULL,updated_at=now()
      WHERE (studio_plan_sale_review_holds.status = 'open'
          AND EXCLUDED.latest_event_created >= studio_plan_sale_review_holds.latest_event_created)
        OR (studio_plan_sale_review_holds.status = 'resolved'
          AND EXCLUDED.latest_event_created > GREATEST(
            studio_plan_sale_review_holds.latest_event_created,
            studio_plan_sale_review_holds.reviewed_at
          ))`);
  });
  log("warn", { eventId: event.id, chargeId, invoiceId, subscriptionId, userId, kind }, "subscription refund/dispute recorded; future plan grants paused pending manual review");
  return { outcome: "processed", detail: "subscription_manual_review_hold" };
}

// Shared pack fulfillment: the ONLY place a pack checkout turns into credits. Used by the
// webhook (event payload bound to the owned intent) and by the authenticated reconcile route
// (canonical session retrieved from Stripe). Callers verify binding, paid state, currency and
// amount first. The ledger grant and the intent -> completed flip commit in ONE transaction
// under the standard user lock, so "completed" always implies the grant exists (and a grant
// failure rolls the intent back to pending). Ledger idempotency key `stripe:<sessionId>`
// makes webhook + reconcile + retries exactly-once; a repeat call re-applies nothing and
// just re-asserts completed.
export async function fulfillPackCheckout(
  intent: { id: string; userId: string; itemKey: string; kind: string; sessionId: string | null },
  session: { id: string },
  ref: { refType: string; refId: string; via?: string },
): Promise<{ newlyGranted: boolean }> {
  const pack = (USD_PACKS as Record<string, any>)[intent.itemKey];
  // Binding is enforced HERE, not only by callers: pack intent bound to exactly this session.
  if (!pack || intent.kind !== "pack" || !intent.sessionId || intent.sessionId !== session.id) {
    throw new WebhookPermanent("intent_session_mismatch", "購入情報が一致しません。");
  }
  const key = `stripe:${session.id}`;
  const { applied } = await grantCreditsThen(intent.userId, {
    lot: "pack", amount: pack.credits,
    entryType: "purchase_pack", idempotencyKey: key,
    refType: ref.refType, refId: ref.refId,
    metadata: { itemKey: intent.itemKey, ...(ref.via ? { via: ref.via } : {}) },
  }, async (tx) => {
    // DEL fence (authority, inside the grant transaction): a deletion IN
    // FLIGHT (or ambiguous provider outcome) is transient - the caller's
    // retry settles it. 'done' still GRANTS: pack money was captured and a
    // paid grant is owed; the ledger row lands on the scrubbed id as a
    // preserved financial record (no access follows - the user has no
    // session). Refusing or skipping paid grants would strand real money.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${intent.userId}))`);
    const delRow = (await tx.execute(sql`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${intent.userId}`)) as any[];
    if (delRow[0]?.state === 'deleting') {
      throw new WebhookTransient("account_deletion_in_flight", "アカウント削除の処理中です。");
    }
    // applied=false only proves the key exists: verify the existing entry is THIS user's
    // pack grant of the expected size before declaring the purchase funded.
    const [entry] = await tx.select().from(studioBillingLedger).where(eq(studioBillingLedger.idempotencyKey, key));
    if (!entry || entry.userId !== intent.userId || entry.lot !== "pack"
      || entry.entryType !== "purchase_pack" || Number(entry.amount) !== pack.credits) {
      throw new WebhookPermanent("ledger_entry_mismatch", "既存の付与記録が購入内容と一致しません。");
    }
    const updated = await tx.update(studioBillingCheckoutIntents)
      .set({ status: "completed", updatedAt: new Date() })
      .where(and(
        eq(studioBillingCheckoutIntents.id, intent.id),
        eq(studioBillingCheckoutIntents.userId, intent.userId),
        eq(studioBillingCheckoutIntents.itemKey, intent.itemKey),
        eq(studioBillingCheckoutIntents.sessionId, session.id),
        eq(studioBillingCheckoutIntents.kind, "pack"),
      )).returning({ id: studioBillingCheckoutIntents.id });
    if (updated.length !== 1) throw new WebhookPermanent("intent_session_mismatch", "購入情報が一致しません。");
  });
  return { newlyGranted: applied };
}

async function onCheckoutCompleted(client: Stripe, event: Stripe.Event, log: Log, expectedLivemode?: boolean): Promise<WebhookOutcome> {
  const s = event.data.object as any;
  if(s.mode==='setup'){
    const lane=expectedLivemode??await expectedStripeLivemode();
    const owned=await reconcileOwnedSetupCompletion(boundedProvider(client),event,lane);
    return {outcome:owned?'processed':'skipped',detail:owned?'owned_setup_recorded':'untracked_setup_session'};
  }
  // Owned-intent verification: grant only for sessions this server created.
  const [intent] = await db.select().from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.sessionId, String(s.id)));
  if (!intent || intent.userId !== s.metadata?.userId || intent.itemKey !== s.metadata?.itemKey) {
    unknownReference(event.created, "unknown_checkout_session", "不明なCheckoutセッションです。");
  }
  if (s.payment_status !== "paid") throw new WebhookPermanent("checkout_not_paid", "支払いが完了していません。");
  // Canonical USD pack lane. FULL PARITY with the reconcile path (reconcile.ts): the
  // signed event is never a bypass - wrong config must not grant. Verified before any
  // credit: lane, payment mode, currency, pre-tax totals (sale-lane rule; automatic tax
  // may add to the PAID total), the intent-pinned customer, exactly ONE line with the
  // intent-pinned price, and payment proof from the canonical PI (succeeded, lane,
  // currency, paid total, customer).
  const pack = (USD_PACKS as Record<string, any>)[intent!.itemKey];
  if (pack) {
    const lane = expectedLivemode ?? (await expectedStripeLivemode());
    if (s.livemode !== lane || s.mode !== "payment" || String(s.currency) !== "usd"
        || !packAmountMatches(s, pack.priceMinor, BILLING_POLICY.packTaxPosture)) {
      throw new WebhookPermanent("pack_checkout_mismatch", "購入内容がカタログと一致しません。");
    }
    const sessCust = typeof s.customer === "string" ? s.customer : s.customer?.id ?? null;
    if (!intent!.stripeCustomerId || sessCust !== intent!.stripeCustomerId) {
      throw new WebhookPermanent("pack_customer_mismatch", "購入情報が一致しません。");
    }
    const items = await client.checkout.sessions.listLineItems(String(s.id), { limit: 3 });
    const line = items.data.length === 1 && !items.has_more ? items.data[0] : null;
    if (!packLineMatches(line, s, intent!.stripePriceId!, pack.priceMinor)) {
      throw new WebhookPermanent("pack_line_mismatch", "購入明細が一致しません。");
    }
    const packPiId = typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent as any)?.id ?? null;
    const packPi: any = packPiId ? await client.paymentIntents.retrieve(packPiId) : null;
    const packPiCust = packPi ? (typeof packPi.customer === "string" ? packPi.customer : packPi.customer?.id ?? null) : null;
    if (!packPi || packPi.status !== "succeeded" || packPi.livemode !== lane || String(packPi.currency) !== "usd"
        || Number(packPi.amount_received) !== Number(s.amount_total) || packPiCust !== intent!.stripeCustomerId) {
      throw new WebhookPermanent("pack_payment_mismatch", "支払い内容を確認できません。");
    }
    await fulfillPackCheckout(intent!, { id: String(s.id) }, { refType: "stripe_event", refId: event.id });
    const deleted=(await db.execute(sql`SELECT 1 FROM studio_account_deletion_requests WHERE user_id=${intent!.userId} AND state='done'`)) as any[];
    if(deleted.length){await recordDeletedAccountPaidHold(event,intent!.userId,'');return {outcome:'pending',detail:'paid_after_account_deletion_needs_review'};}
    return { outcome: "processed" };
  }
  if(s.currency==='usd'&&await verifySaleCheckout(client,intent!,s,expectedLivemode)){await replayPendingInvoicePaid(client,String(s.subscription),log,expectedLivemode);return{outcome:'processed'}}
  // The legacy JPY plan lane was removed 2026-11-14 (owner: no real customers; yen logic
  // removed cleanly, processor records preserved). A non-pack, non-USD-sale session is a
  // loud permanent mismatch, never a silent skip.
  throw new WebhookPermanent("currency_mismatch", "通貨が一致しません。");
}


// A paid event for a scrubbed account is an unresolved financial obligation,
// never successful fulfillment or rejected history. Preserve full signed
// payload plus immutable provider ids/amount. This marker makes no refund or
// settlement; a pack moneyrecord has already been preserved by its normal lane.
async function recordDeletedAccountPaidHold(event:Stripe.Event,userId:string,subId:string):Promise<void>{
 const object=event.data.object as any;const isInvoice=event.type==='invoice.paid';
 await db.transaction(async tx=>{
  await tx.execute(sql`INSERT INTO studio_account_deletion_financial_holds(event_id,user_id,subscription_id,provider_invoice_id,provider_checkout_session_id,provider_payment_intent_id,event_type,amount_paid_minor,currency,payload)
   VALUES(${event.id},${userId},${subId||null},${isInvoice?String(object.id):null},${isInvoice?null:String(object.id)},${typeof object.payment_intent==='string'?object.payment_intent:object.payment_intent?.id??null},${event.type},${Number.isSafeInteger(object.amount_paid??object.amount_total)?(object.amount_paid??object.amount_total):null},${typeof object.currency==='string'?object.currency:null},${JSON.stringify(event)}::jsonb)
   ON CONFLICT(event_id) DO NOTHING`);
  // Only invoices belong in the invoice replay queue. The independent hold is
  // authoritative for a paid pack; no fake subscription id enters a sweeper.
  if(isInvoice){
   await tx.execute(sql`INSERT INTO studio_billing_pending_events(event_id,type,subscription_id,payload,state,detail,event_created)
    VALUES(${event.id},${event.type},${subId},${JSON.stringify(event)}::jsonb,'needs_review','paid_after_account_deletion',(${new Date(event.created*1000).toISOString()}::timestamptz AT TIME ZONE 'UTC'))
    ON CONFLICT(event_id) DO UPDATE SET state='needs_review',detail='paid_after_account_deletion',resolved_at=NULL,claimed_at=NULL`);
  }
 });
}
async function onInvoicePaid(client: Stripe, event: Stripe.Event, log: Log, expectedLivemode?: boolean): Promise<WebhookOutcome> {
  const inv = event.data.object as any;
  // Stripe Basil: subscription id moved to parent.subscription_details.subscription.
  const subId = inv.parent?.subscription_details?.subscription ?? inv.subscription ?? null;
  if (!subId) return { outcome: "processed" }; // not a subscription invoice
  const sub = await client.subscriptions.retrieve(String(subId));
  const userId = sub.metadata?.userId;
  const planKey = sub.metadata?.itemKey;
  if (!userId || !planKey || !(PLAN_VALUES as Record<string, any>)[planKey]) {
    throw new WebhookPermanent("unowned_subscription", "管理外のサブスクリプションです。");
  }
  // Ownership binding: the subscription must be associated with an owned checkout intent
  // (persisted at checkout.session.completed). Missing association may be a commit-ordering
  // race -> bounded retry; otherwise permanent skip for reconcile.
  const [intent] = await db.select().from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.stripeSubscriptionId, String(subId)));
  if (!intent || intent.userId !== userId) {
    // Commit-ordering race (invoice.paid before checkout.session.completed persisted the
    // association): record a DURABLE pending event and ack - reconciliation is app-owned, so
    // provider redelivery is never load-bearing (RDY 2026-11-08: Stripe's retry never arrived
    // in 4.5h). NO age gate: an event outside the retry window is still recorded pending (and
    // replayed if a valid owned association EVER commits later), so a late-but-valid
    // association is never silently lost. Replay re-runs every binding check; a subscription
    // that never associates never grants, and the row stays visible for reconcile.
    await recordPendingInvoicePaid(event, String(subId), log,
      Date.now() - event.created * 1000 < WEBHOOK_RETRY_WINDOW_MS
        ? "unknown_subscription_association"
        : "unknown_subscription_association_late");
    return { outcome: "pending", detail: "unknown_subscription_association" };
  }
  // DEL tombstone: a deleted account is never granted (ack so redelivery
  // stops; the credit issuer is tombstoned too). A deletion IN FLIGHT (or an
  // ambiguous provider outcome) stays pending so the retry lands after the
  // fence settles ('done' -> skipped above on redelivery; 'failed' -> normal
  // fulfillment resumes).
  const delState = (await db.execute(sql`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${userId}`)) as any[];
  if (delState[0]?.state === "done") {await recordDeletedAccountPaidHold(event,userId,String(subId));return {outcome:"pending",detail:"paid_after_account_deletion_needs_review"};}
  if (delState[0]?.state === 'deleting') {
    // Durable, same pattern as the association race: the event is recorded
    // BEFORE ack so the settle-after-deletion retry is app-owned, never
    // dependent on provider redelivery.
    await recordPendingInvoicePaid(event, String(subId), log, "account_deletion_in_flight");
    return { outcome: "pending", detail: "account_deletion_in_flight" };
  }
  try {
    if(inv.currency==='usd'&&inv.billing_reason==='subscription_update'&&await fulfillScheduledSaleUpdate(client,intent,inv,expectedLivemode)){await replayPendingInvoicePaid(client,String(subId),log,expectedLivemode);return{outcome:'processed'}}
  } catch (e: any) {
    if ((e instanceof WebhookPermanent || e instanceof BillingError) && ["account_deleted","account_already_deleted"].includes(e.code)) {await recordDeletedAccountPaidHold(event,userId,String(subId));return {outcome:"pending",detail:"paid_after_account_deletion_needs_review"};}
    throw e;
  }
  if(inv.currency==='usd'&&inv.billing_reason==='subscription_update'&&await fulfillPlanChangeInvoice(client,intent,inv,expectedLivemode??await expectedStripeLivemode()))return{outcome:'processed'};
  try {
    if(inv.currency==='usd'&&await fulfillSaleInvoice(client,intent,inv,expectedLivemode)){await replayPendingInvoicePaid(client,String(subId),log,expectedLivemode);return{outcome:'processed'}}
  } catch (e: any) {
    // DEL: the in-tx tombstone guard closed the race after the pre-check -
    // treat a confirmed-deleted account as the processed ack, never a loud
    // permanent failure.
    if ((e instanceof WebhookPermanent || e instanceof BillingError) && ["account_deleted","account_already_deleted"].includes(e.code)) {await recordDeletedAccountPaidHold(event,userId,String(subId));return {outcome:"pending",detail:"paid_after_account_deletion_needs_review"};}
    throw e;
  }
  // Legacy JPY subscription lane removed 2026-11-14: only canonical USD sale invoices are
  // fulfilled. A non-USD invoice on an owned intent is a loud permanent mismatch (visible
  // to reconcile), never a silent skip. Any remaining JPY-era subscription must be
  // cancelled at the provider, not served.
  throw new WebhookPermanent("currency_mismatch", "通貨が一致しません。");
}

// Durable pending record for the invoice-before-checkout race. Idempotent by event id; a
// Stripe redelivery of the same event hits the events-table dedupe before reaching this.
async function recordPendingInvoicePaid(event: Stripe.Event, subId: string, log: Log, detail: string) {
  // Awaited BEFORE the endpoint acks: no ACK-200 exists without the durable row committed.
  // onConflictDoNothing keeps a post-crash redelivery (pending row written, stripe_events row
  // lost) idempotent - the row is simply reused and stays replayable.
  await db.insert(studioBillingPendingEvents).values({
    eventId: event.id, type: event.type, subscriptionId: subId,
    payload: event as any, state: "pending", detail,
    eventCreated: new Date(event.created * 1000),
  }).onConflictDoNothing({ target: studioBillingPendingEvents.eventId });
  log("warn", { eventId: event.id, subId, detail }, "invoice.paid recorded pending: checkout association not committed yet");
}

// A replay claim leases the row; a crash while "replaying" strands it, so claims older than
// this are reclaimable by any later trigger.
const REPLAY_CLAIM_LEASE_MS = 10 * 60 * 1000;

// Application-owned reconciliation for pending invoice.paid events. Runs when the owned
// association commits (checkout.session.completed) or a later same-subscription invoice
// processes. Replay re-runs the FULL onInvoicePaid checks (owned intent, customer, amount,
// price, period); grants stay exactly-once via ledger idempotency keys. The row is marked
// "replaying" before re-entry so the self-heal trigger inside onInvoicePaid cannot recurse.
async function replayPendingInvoicePaid(client: Stripe, subId: string, log: Log, expectedLivemode?: boolean) {
  const claimable = or(
    eq(studioBillingPendingEvents.state, "pending"),
    and(eq(studioBillingPendingEvents.state, "replaying"),
      lt(studioBillingPendingEvents.claimedAt, new Date(Date.now() - REPLAY_CLAIM_LEASE_MS))),
  );
  const pendings = await db.select().from(studioBillingPendingEvents)
    .where(and(eq(studioBillingPendingEvents.subscriptionId, subId), eq(studioBillingPendingEvents.type, "invoice.paid"), claimable)).limit(recoveryContext()?Math.max(0,recoveryContext()!.cap-recoveryContext()!.lanes.invoice.attempted):2147483647);
  // DEL tombstone: done invoices become needs_review, never rejected or
  // fulfilled. Transaction-local deleting is only a defensive retry check.
  const delSub = await client.subscriptions.retrieve(subId).catch(() => null);
  const delUserId = (delSub as any)?.metadata?.userId as string | undefined;
  const delState = delUserId
    ? ((await db.execute(sql`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${delUserId}`)) as any[])[0]?.state as string | undefined
    : undefined;
  if (delState === "deleting") return; // stay pending
  if (delState === "done") {
    for(const p of pendings){const counts=recoveryContext()?.lanes.invoice;if(counts&&counts.attempted>=recoveryContext()!.cap)break;if(counts)counts.attempted++;await recordDeletedAccountPaidHold(p.payload as unknown as Stripe.Event,delUserId!,subId);}
    return;
  }
  for (const p of pendings) {
    const counts=recoveryContext()?.lanes.invoice;if(counts&&counts.attempted>=recoveryContext()!.cap)break;
    const claimed = await db.update(studioBillingPendingEvents)
      .set({ state: "replaying", claimedAt: new Date() })
      .where(and(eq(studioBillingPendingEvents.eventId, p.eventId), claimable))
      .returning({ eventId: studioBillingPendingEvents.eventId });
    if (claimed.length === 0) continue; // claimed by a concurrent replay
    if(counts)counts.attempted++;
    const event = p.payload as unknown as Stripe.Event;
    try {
      const replayResult = await onInvoicePaid(client, event, log, expectedLivemode);
      if (replayResult.outcome === "pending") {
        // Not settled this pass (e.g. account deletion in flight): release the
        // claim back to pending so a later pass settles it - never consume.
        await db.update(studioBillingPendingEvents)
          .set({ state: "pending", claimedAt: null })
          .where(and(eq(studioBillingPendingEvents.eventId, p.eventId),eq(studioBillingPendingEvents.state,"replaying")));
        continue;
      }
      const finalized=await db.update(studioBillingPendingEvents)
        .set({ state: "replayed", detail: null, resolvedAt: new Date() })
        .where(and(eq(studioBillingPendingEvents.eventId, p.eventId),eq(studioBillingPendingEvents.state,"replaying"))).returning({eventId:studioBillingPendingEvents.eventId});
      if(!finalized.length)continue;
      await db.update(studioBillingStripeEvents)
        .set({ outcome: "processed", detail: "replayed_after_association" })
        .where(eq(studioBillingStripeEvents.eventId, p.eventId));
      if(counts)counts.completed++;
      log("warn", { eventId: p.eventId, subId }, "pending invoice.paid replayed after association");
    } catch (e) {
      if (e instanceof WebhookPermanent) {
        const rejected=await db.update(studioBillingPendingEvents)
          .set({ state: "rejected", detail: e.code, resolvedAt: new Date() })
          .where(and(eq(studioBillingPendingEvents.eventId, p.eventId),eq(studioBillingPendingEvents.state,"replaying"))).returning({eventId:studioBillingPendingEvents.eventId});
        if(!rejected.length)continue;
        await db.update(studioBillingStripeEvents)
          .set({ outcome: "skipped", detail: e.code })
          .where(eq(studioBillingStripeEvents.eventId, p.eventId));
        log("warn", { eventId: p.eventId, code: e.code }, "pending invoice.paid rejected on replay");
      } else {
        if(counts)counts.failed++;
        // Transient again (Stripe/API/DB): back to pending for the next trigger.
        await db.update(studioBillingPendingEvents)
          .set({ state: "pending", claimedAt: null })
          .where(and(eq(studioBillingPendingEvents.eventId, p.eventId),eq(studioBillingPendingEvents.state,"replaying")));
        log("error", { err: String(e), eventId: p.eventId }, "pending invoice.paid replay failed transiently; kept pending");
      }
    }
  }
  await replayPendingPlanSaleReviewEvents(client, subId, log, expectedLivemode);
}

async function replayPendingPlanSaleReviewEvents(client: Stripe, subId: string, log: Log, expectedLivemode?: boolean) {
  const claimable = or(
    eq(studioBillingPendingEvents.state, "pending"),
    and(eq(studioBillingPendingEvents.state, "replaying"),
      lt(studioBillingPendingEvents.claimedAt, new Date(Date.now() - REPLAY_CLAIM_LEASE_MS))),
  );
  const pendings = await db.select().from(studioBillingPendingEvents)
    .where(and(eq(studioBillingPendingEvents.subscriptionId, subId), inArray(studioBillingPendingEvents.type, [...PLAN_SALE_REVIEW_EVENTS]), claimable))
    .limit(100);
  for (const pending of pendings) {
    const claimed = await db.update(studioBillingPendingEvents)
      .set({ state: "replaying", claimedAt: new Date() })
      .where(and(eq(studioBillingPendingEvents.eventId, pending.eventId), claimable))
      .returning({ eventId: studioBillingPendingEvents.eventId });
    if (!claimed.length) continue;
    try {
      const event = pending.payload as unknown as Stripe.Event;
      const result = await recordPlanSaleReviewHold(client, event, log, expectedLivemode);
      if (!result || result.outcome === "pending") {
        await db.update(studioBillingPendingEvents).set({ state: "pending", claimedAt: null })
          .where(and(eq(studioBillingPendingEvents.eventId, pending.eventId), eq(studioBillingPendingEvents.state, "replaying")));
        continue;
      }
      const finalized = await db.update(studioBillingPendingEvents)
        .set({ state: "replayed", detail: null, resolvedAt: new Date() })
        .where(and(eq(studioBillingPendingEvents.eventId, pending.eventId), eq(studioBillingPendingEvents.state, "replaying")))
        .returning({ eventId: studioBillingPendingEvents.eventId });
      if (!finalized.length) continue;
      await db.update(studioBillingStripeEvents).set({ outcome: "processed", detail: "replayed_after_association" })
        .where(eq(studioBillingStripeEvents.eventId, pending.eventId));
    } catch (error) {
      if (error instanceof WebhookPermanent) {
        await db.update(studioBillingPendingEvents)
          .set({ state: "rejected", detail: error.code, resolvedAt: new Date() })
          .where(and(eq(studioBillingPendingEvents.eventId, pending.eventId), eq(studioBillingPendingEvents.state, "replaying")));
        await db.update(studioBillingStripeEvents).set({ outcome: "skipped", detail: error.code })
          .where(eq(studioBillingStripeEvents.eventId, pending.eventId));
      } else {
        await db.update(studioBillingPendingEvents).set({ state: "pending", claimedAt: null })
          .where(and(eq(studioBillingPendingEvents.eventId, pending.eventId), eq(studioBillingPendingEvents.state, "replaying")));
        log("error", { eventId: pending.eventId, err: String(error) }, "pending subscription review event replay failed transiently; kept pending");
      }
    }
  }
}

async function onSubscriptionLifecycle(client: Stripe, event: Stripe.Event, log: Log, deleted: boolean): Promise<WebhookOutcome> {
  const payloadSub = event.data.object as any;
  const subId = String(payloadSub.id);
  const userId = payloadSub.metadata?.userId;
  if (!userId) return { outcome: "skipped", detail: "unowned_subscription" };
  const [customer] = await db.select().from(studioBillingCustomers)
    .where(eq(studioBillingCustomers.userId, userId));
  // Stale lifecycle guard: an event for a subscription that is NOT the customer's current one
  // must never touch current state (old .deleted/.updated vs new sub).
  if (!customer?.stripeSubscriptionId || customer.stripeSubscriptionId !== subId) {
    return { outcome: "skipped", detail: "stale_subscription_event" };
  }
  // Canonical state: retrieve the subscription fresh; event payload status/order is untrusted.
  // For .deleted the retrieve may 404 (resource gone): then the payload's terminal state stands.
  let canonical: any = payloadSub;
  try { canonical = await client.subscriptions.retrieve(subId); } catch { /* deleted or transient; payload is terminal anyway */ }
  const active = !deleted && isActive(String(canonical.status));
  const periodEnd = (canonical as any).items?.data?.[0]?.current_period_end ?? (canonical as any).current_period_end ?? null;
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const [cur] = await tx.select().from(studioBillingCustomers)
      .where(eq(studioBillingCustomers.userId, userId));
    if (cur?.stripeSubscriptionId !== subId) return; // replaced between read and lock: leave it
    await tx.update(studioBillingCustomers).set({
      cancelAtPeriodEnd: active ? Boolean(canonical.cancel_at_period_end) : false,
      ...(active && periodEnd ? { planCurrentPeriodEnd: new Date(Number(periodEnd) * 1000) } : {}),
      ...(active ? {} : { planKey: null, stripeSubscriptionId: null, planCurrentPeriodEnd: null, planGrantPending: false }),
      updatedAt: new Date(),
    }).where(eq(studioBillingCustomers.userId, userId));
  });
  return { outcome: "processed" };
}

// Crash backstop (RDY 2026-11-08): if the process died between the association commit and the
// replay call, or while a row was claimed "replaying", the primary triggers may not fire again
// for that subscription until its next renewal. The sweeper reclaims stale claims and replays
// any pending invoice.paid whose OWNED association now exists - app-owned, no provider
// redelivery. Subscriptions without an owned intent never replay and never grant.
export function startPendingInvoicePaidSweeper(log: Log) {
  const tick = async () => {
    const cutoff = new Date(Date.now() - REPLAY_CLAIM_LEASE_MS);
    const rows = await db.selectDistinct({ subscriptionId: studioBillingPendingEvents.subscriptionId })
      .from(studioBillingPendingEvents)
      .where(or(eq(studioBillingPendingEvents.state, "pending"),
        and(eq(studioBillingPendingEvents.state, "replaying"), lt(studioBillingPendingEvents.claimedAt, cutoff))));
    if (rows.length === 0) return;
    const { getStripe } = await import("./stripe.js");
    const client = await getStripe();
    for (const r of rows) {
      const [intent] = await db.select({ id: studioBillingCheckoutIntents.id })
        .from(studioBillingCheckoutIntents)
        .where(eq(studioBillingCheckoutIntents.stripeSubscriptionId, r.subscriptionId));
      if (!intent) continue; // no owned association yet: stays pending, never grants
      // The sweeper has no caller-supplied expectation: the sale lane resolves it from
      // the environment (expectedStripeLivemode) when a USD invoice actually replays.
      await replayPendingInvoicePaid(client, r.subscriptionId, log);
    }
  };
  return startOwnedInterval({ run: tick, intervalMs: 120_000,
    onError: () => log("error", { lane: "pending_invoice_paid" }, "pending invoice.paid sweep failed") });
}

// Single bounded pass. The async context follows recursive invoice replay, so
// a subscription with many events cannot exceed the global event budget.
export async function recoverPendingInvoicePaidOnce(client?:Stripe):Promise<void>{
 const context=recoveryContext();if(!context)throw new Error('recovery_context_required');
 const rows=await db.selectDistinct({subscriptionId:studioBillingPendingEvents.subscriptionId}).from(studioBillingPendingEvents)
 .innerJoin(studioBillingCheckoutIntents,eq(studioBillingCheckoutIntents.stripeSubscriptionId,studioBillingPendingEvents.subscriptionId))
 .where(or(eq(studioBillingPendingEvents.state,'pending'),and(eq(studioBillingPendingEvents.state,'replaying'),lt(studioBillingPendingEvents.claimedAt,new Date(Date.now()-REPLAY_CLAIM_LEASE_MS))))).limit(context.cap);
 if(!rows.length)return;
 const recoveryClient=client??await (await import('./stripe.js')).getStripe();
 for(const row of rows){if(context.lanes.invoice.attempted>=context.cap)break;try{await replayPendingInvoicePaid(recoveryClient,row.subscriptionId,()=>{});}catch{context.lanes.invoice.failed++;}}
}

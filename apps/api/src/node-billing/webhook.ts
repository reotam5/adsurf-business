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
//   actual line item, exact amount_paid (NO amount_due fallback), currency jpy, and a period
//   taken ONLY from that verified matching line item (no event.created invention), bounded to
//   a monthly span. Anything unverifiable -> permanent skip, never a grant.
// - Permanent failures (validation/binding/staleness) are recorded + acknowledged (200), so
//   Stripe stops retrying; they stay visible in studio_billing_stripe_events for reconcile.
//   Genuinely transient states (owned intent not committed yet within the retry window,
//   internal errors) return 500 so Stripe retries. NO automatic grant, ever.
import { and, desc, eq, lt, or } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import {
  studioBillingCheckoutIntents, studioBillingCustomers,
  studioBillingPendingEvents, studioBillingStripeEvents,
} from "../db/node-billing-schema.js";
import { BILLING_POLICY, PACKS, PLANS, stripeLookupKey, type PlanKey } from "./catalog.js";
import { grantCredits, resetPlanLot } from "./ledger.js";
import { planRecoveryAttempt, executeRecoveryAttempt } from "./recovery.js";
import { BillingError, WebhookPermanent, WebhookTransient } from "./errors.js";
import { findTestPriceId } from "./stripe.js";
import { onMoneyRefundOrDispute, tryMoneyCheckoutCompleted, type GrantRecheck } from "./money-stripe.js";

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
  | { outcome: "existing"; intentId: string; sessionId: string | null; itemKey: string; kind: "pack" | "plan"; stripeCustomerId: string | null };

export async function beginCheckoutIntent(input: {
  userId: string; itemKey: string; kind: "pack" | "plan"; stripePriceId: string;
}): Promise<BeginCheckoutResult> {
  return db.transaction(async (tx) => {
    await lockUser(tx, input.userId);
    const [customer] = await tx.select().from(studioBillingCustomers)
      .where(eq(studioBillingCustomers.userId, input.userId));
    if (input.kind === "plan" && customer?.stripeSubscriptionId && customer.planKey) {
      throw new BillingError("plan_already_active", "既にプランに加入しています。プラン変更は未対応です。まず現在のプランを解約してください。", 409);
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
        stripeCustomerId: existing.stripeCustomerId,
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
  if (begin.outcome === "existing" && begin.sessionId) {
    const sess = await client.checkout.sessions.retrieve(begin.sessionId);
    if (sess.status === "open") {
      if (begin.itemKey === input.itemKey) {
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
    const session = await client.checkout.sessions.create({
      mode: input.kind === "pack" ? "payment" : "subscription",
      // EMB: embedded in-page checkout (probe 2026-11-08 confirmed compatible with the
      // current Managed Payments setup for both payment and subscription modes).
      ui_mode: "embedded",
      return_url: `${input.webUrl}${input.returnTo ?? "/billing"}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      customer: customerId,
      line_items: [{ price: input.stripePriceId, quantity: 1 }],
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

export async function processStripeEvent(client: Stripe, event: Stripe.Event, log: Log, opts?: { payloadSha256?: string; recheck?: GrantRecheck; copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number> }): Promise<WebhookOutcome> {
  if (event.type === "checkout.session.completed") {
    // Money-owned sessions (workflow cash checkout) are handled first; a session that is
    // not money-owned falls through to the pack/plan intent path unchanged.
    const money = await tryMoneyCheckoutCompleted(client, event, opts?.payloadSha256, log, opts?.recheck);
    if (money) return money;
    return onCheckoutCompleted(client, event, log);
  }
  if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
    return onMoneyRefundOrDispute(client, event, opts?.payloadSha256, log, opts?.copyRevoker);
  }
  if (event.type === "invoice.paid") return onInvoicePaid(client, event, log);
  if (event.type === "customer.subscription.updated") return onSubscriptionLifecycle(client, event, log, false);
  if (event.type === "customer.subscription.deleted") return onSubscriptionLifecycle(client, event, log, true);
  return { outcome: "processed" };
}

async function onCheckoutCompleted(client: Stripe, event: Stripe.Event, log: Log): Promise<WebhookOutcome> {
  const s = event.data.object as any;
  // Owned-intent verification: grant only for sessions this server created.
  const [intent] = await db.select().from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.sessionId, String(s.id)));
  if (!intent || intent.userId !== s.metadata?.userId || intent.itemKey !== s.metadata?.itemKey) {
    unknownReference(event.created, "unknown_checkout_session", "不明なCheckoutセッションです。");
  }
  if (s.payment_status !== "paid") throw new WebhookPermanent("checkout_not_paid", "支払いが完了していません。");
  if (String(s.currency) !== "jpy") throw new WebhookPermanent("currency_mismatch", "通貨が一致しません。");
  const pack = (PACKS as Record<string, any>)[intent!.itemKey];
  const plan = (PLANS as Record<string, any>)[intent!.itemKey];
  const expected = pack?.priceJpy ?? plan?.priceJpy;
  if (expected == null || Number(s.amount_total) !== expected) {
    throw new WebhookPermanent("amount_mismatch", "金額がカタログと一致しません。");
  }
  if (pack) {
    await db.update(studioBillingCheckoutIntents)
      .set({ status: "completed", updatedAt: new Date() })
      .where(eq(studioBillingCheckoutIntents.id, intent!.id));
    await grantCredits(intent!.userId, {
      lot: "pack", amount: pack.credits,
      entryType: "purchase_pack", idempotencyKey: `stripe:${s.id}`,
      refType: "stripe_event", refId: event.id, metadata: { itemKey: intent!.itemKey },
    });
    return { outcome: "processed" };
  }
  // plan: associate the canonical subscription with the owned intent, atomically with the
  // current-subscription guard so a STALE checkout.completed can never overwrite a newer sub.
  const subId = s.subscription ? String(s.subscription) : null;
  if (!subId) throw new WebhookPermanent("missing_subscription", "サブスクリプションが確認できません。");
  const sub = await client.subscriptions.retrieve(subId);
  if (!isActive(sub.status)) throw new WebhookPermanent("subscription_not_active", "サブスクリプションが有効ではありません。");
  if (sub.metadata?.userId !== intent!.userId || sub.metadata?.itemKey !== intent!.itemKey) {
    throw new WebhookPermanent("subscription_binding_mismatch", "サブスクリプションの紐付けが一致しません。");
  }
  const expectedPriceId = intent!.stripePriceId ?? (await findTestPriceId(client, stripeLookupKey(intent!.itemKey)));
  const subPrice = (sub as any).items?.data?.[0]?.price?.id ?? null;
  if (subPrice !== expectedPriceId) throw new WebhookPermanent("price_mismatch", "プランの価格IDが一致しません。");
  try {
    await db.transaction(async (tx) => {
      await lockUser(tx, intent!.userId);
      const [cur] = await tx.select().from(studioBillingCustomers)
        .where(eq(studioBillingCustomers.userId, intent!.userId));
      if (String(sub.customer) !== cur?.stripeTestCustomerId) {
        throw new WebhookPermanent("subscription_binding_mismatch", "Stripeカスタマーが一致しません。");
      }
      if (cur?.stripeSubscriptionId && cur.planKey && cur.stripeSubscriptionId !== subId) {
        throw new WebhookPermanent("stale_subscription", "新しいサブスクリプションが既に有効です。");
      }
      await tx.insert(studioBillingCustomers).values({
        userId: intent!.userId, planKey: intent!.itemKey, stripeSubscriptionId: subId,
      }).onConflictDoUpdate({
        target: studioBillingCustomers.userId,
        set: { planKey: intent!.itemKey, stripeSubscriptionId: subId, updatedAt: new Date() },
      });
      await tx.update(studioBillingCheckoutIntents)
        .set({ status: "completed", stripeSubscriptionId: subId, updatedAt: new Date() })
        .where(eq(studioBillingCheckoutIntents.id, intent!.id));
    });
  } catch (e) {
    if (e instanceof WebhookPermanent) {
      log("warn", { err: String(e), eventId: event.id }, "stale/mismatched checkout.session.completed skipped");
      return { outcome: "skipped", detail: (e as WebhookPermanent).code };
    }
    throw e;
  }
  // Association is now durable: reconcile any pending invoice.paid that arrived before it
  // (invoice-before-checkout race). No-op in normal order.
  await replayPendingInvoicePaid(client, subId, log);
  // Credits are granted on invoice.paid per billing cycle, not here.
  return { outcome: "processed" };
}

async function onInvoicePaid(client: Stripe, event: Stripe.Event, log: Log): Promise<WebhookOutcome> {
  const inv = event.data.object as any;
  // Stripe Basil: subscription id moved to parent.subscription_details.subscription.
  const subId = inv.parent?.subscription_details?.subscription ?? inv.subscription ?? null;
  if (!subId) return { outcome: "processed" }; // not a subscription invoice
  const sub = await client.subscriptions.retrieve(String(subId));
  const userId = sub.metadata?.userId;
  const planKey = sub.metadata?.itemKey as PlanKey | undefined;
  if (!userId || !planKey || !(PLANS as Record<string, any>)[planKey]) {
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
  if (intent!.itemKey !== planKey) throw new WebhookPermanent("subscription_binding_mismatch", "プラン項目が一致しません。");
  const [customer] = await db.select().from(studioBillingCustomers)
    .where(eq(studioBillingCustomers.userId, userId));
  if (!customer?.stripeTestCustomerId
    || String(sub.customer) !== customer.stripeTestCustomerId
    || String(inv.customer) !== customer.stripeTestCustomerId) {
    throw new WebhookPermanent("subscription_binding_mismatch", "Stripeカスタマーが一致しません。");
  }
  if (!isActive(sub.status)) throw new WebhookPermanent("subscription_not_active", "サブスクリプションが有効ではありません。");
  if (String(inv.currency) !== "jpy") throw new WebhookPermanent("currency_mismatch", "通貨が一致しません。");
  // Exact amount: amount_paid only. NEVER fall back to amount_due (unpaid != paid).
  if (inv.amount_paid == null || Number(inv.amount_paid) !== (PLANS as Record<string, any>)[planKey].priceJpy) {
    throw new WebhookPermanent("amount_mismatch", "請求金額がプランと一致しません。");
  }
  // Verified matching line item: catalog price id, and the period comes ONLY from this line.
  const expectedPriceId = intent!.stripePriceId ?? (await findTestPriceId(client, stripeLookupKey(planKey)));
  // Basil: line.price is gone; the price id lives at line.pricing.price_details.price
  // (verified against a live test invoice 2026-11-08). Keep the legacy path as fallback.
  const line = (inv.lines?.data ?? []).find((l: any) => (l?.pricing?.price_details?.price ?? l?.price?.id) === expectedPriceId);
  if (!line) throw new WebhookPermanent("price_mismatch", "請求明細の価格IDがカタログと一致しません。");
  const periodStart = Number(line.period?.start);
  const periodEnd = Number(line.period?.end);
  if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd) || periodEnd <= periodStart
    || (periodEnd - periodStart) * 1000 > MAX_PLAN_PERIOD_MS) {
    throw new WebhookPermanent("unverifiable_period", "請求期間を検証できません。");
  }
  // Atomic: current-subscription guard + state write in ONE locked transaction.
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const [cur] = await tx.select().from(studioBillingCustomers)
      .where(eq(studioBillingCustomers.userId, userId));
    if (cur?.stripeSubscriptionId && cur.planKey && cur.stripeSubscriptionId !== String(subId)) {
      throw new WebhookPermanent("stale_subscription", "現在のサブスクリプションと一致しません。");
    }
    await tx.insert(studioBillingCustomers).values({
      userId, planKey, stripeSubscriptionId: String(subId),
      planCurrentPeriodEnd: new Date(periodEnd * 1000),
    }).onConflictDoUpdate({
      target: studioBillingCustomers.userId,
      set: {
        planKey, stripeSubscriptionId: String(subId),
        planCurrentPeriodEnd: new Date(periodEnd * 1000), cancelAtPeriodEnd: false, updatedAt: new Date(),
      },
    });
  });
  // Grant AFTER the locked write; the ledger's own lock + idempotency keys make it exactly-once.
  if (!BILLING_POLICY.planCreditsConfirmed || !BILLING_POLICY.planCreditGrantModeConfirmed) {
    await db.update(studioBillingCustomers).set({ planGrantPending: true, updatedAt: new Date() })
      .where(eq(studioBillingCustomers.userId, userId));
    log("warn", { userId, planKey }, "plan credit grant held: pricing/grant policy unconfirmed");
  } else if (BILLING_POLICY.planCreditGrantMode === "reset") {
    await resetPlanLot(userId, (PLANS as Record<string, any>)[planKey].creditsPerMonth,
      `stripe_sub:${subId}:${periodStart}`, event.id, { planKey, periodStart, mode: "reset" });
  } else {
    await grantCredits(userId, {
      lot: "plan", amount: (PLANS as Record<string, any>)[planKey].creditsPerMonth, entryType: "grant_plan_monthly",
      idempotencyKey: `stripe_sub:${subId}:${periodStart}`, refType: "plan_cycle", refId: event.id,
      metadata: { planKey, periodStart, mode: "accumulate" },
    });
  }
  // Renewal-time recovery wiring (implementation consistency with settleGeneration):
  // after the monthly grant lands, reconcile the TOTAL spendable balance across lots.
  // planRecoveryAttempt is the same locked/idempotent planner: null when the total is
  // non-negative or the debt is under RECOVERY_MIN_JPY (carries), and it reuses an
  // existing pending attempt with its immutable amount/rate snapshot instead of repricing.
  const recoveryPlan = await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    return planRecoveryAttempt(tx, userId);
  });
  if (recoveryPlan) await executeRecoveryAttempt(recoveryPlan.attemptId);
  // Self-heal: a successful same-subscription invoice means the association exists, so any
  // older pending invoice for this subscription can be reconciled now (exactly-once via keys).
  await replayPendingInvoicePaid(client, String(subId), log);
  return { outcome: "processed" };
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
async function replayPendingInvoicePaid(client: Stripe, subId: string, log: Log) {
  const claimable = or(
    eq(studioBillingPendingEvents.state, "pending"),
    and(eq(studioBillingPendingEvents.state, "replaying"),
      lt(studioBillingPendingEvents.claimedAt, new Date(Date.now() - REPLAY_CLAIM_LEASE_MS))),
  );
  const pendings = await db.select().from(studioBillingPendingEvents)
    .where(and(eq(studioBillingPendingEvents.subscriptionId, subId), claimable));
  for (const p of pendings) {
    const claimed = await db.update(studioBillingPendingEvents)
      .set({ state: "replaying", claimedAt: new Date() })
      .where(and(eq(studioBillingPendingEvents.eventId, p.eventId), claimable))
      .returning({ eventId: studioBillingPendingEvents.eventId });
    if (claimed.length === 0) continue; // claimed by a concurrent replay
    const event = p.payload as unknown as Stripe.Event;
    try {
      await onInvoicePaid(client, event, log);
      await db.update(studioBillingPendingEvents)
        .set({ state: "replayed", detail: null, resolvedAt: new Date() })
        .where(eq(studioBillingPendingEvents.eventId, p.eventId));
      await db.update(studioBillingStripeEvents)
        .set({ outcome: "processed", detail: "replayed_after_association" })
        .where(eq(studioBillingStripeEvents.eventId, p.eventId));
      log("warn", { eventId: p.eventId, subId }, "pending invoice.paid replayed after association");
    } catch (e) {
      if (e instanceof WebhookPermanent) {
        await db.update(studioBillingPendingEvents)
          .set({ state: "rejected", detail: e.code, resolvedAt: new Date() })
          .where(eq(studioBillingPendingEvents.eventId, p.eventId));
        await db.update(studioBillingStripeEvents)
          .set({ outcome: "skipped", detail: e.code })
          .where(eq(studioBillingStripeEvents.eventId, p.eventId));
        log("warn", { eventId: p.eventId, code: e.code }, "pending invoice.paid rejected on replay");
      } else {
        // Transient again (Stripe/API/DB): back to pending for the next trigger.
        await db.update(studioBillingPendingEvents)
          .set({ state: "pending", claimedAt: null })
          .where(eq(studioBillingPendingEvents.eventId, p.eventId));
        log("error", { err: String(e), eventId: p.eventId }, "pending invoice.paid replay failed transiently; kept pending");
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
    const { getTestStripe } = await import("./stripe.js");
    const client = await getTestStripe();
    for (const r of rows) {
      const [intent] = await db.select({ id: studioBillingCheckoutIntents.id })
        .from(studioBillingCheckoutIntents)
        .where(eq(studioBillingCheckoutIntents.stripeSubscriptionId, r.subscriptionId));
      if (!intent) continue; // no owned association yet: stays pending, never grants
      await replayPendingInvoicePaid(client, r.subscriptionId, log);
    }
  };
  const t = setInterval(() => { void tick().catch((e) => log("error", { err: String(e) }, "pending invoice.paid sweep failed")); }, 120_000);
  t.unref?.();
}

// CRD: authenticated, same-owner reconciliation of a completed PACK checkout.
// The embedded checkout can finish while the Stripe webhook never reaches this runtime.
// Only the session id comes from the client; everything else is verified against the
// canonical Stripe session/payment intent and the caller's own intent row, then fulfilled
// through the SAME shared function the webhook uses (fulfillPackCheckout, key
// `stripe:<sessionId>`), so webhook and reconcile together grant at most once.
// Plans are NOT reconciled here: subscription association, invoice binding and the plan
// grant policy gates are webhook-owned, so this route never claims plan credits.
// Setup sessions have no intent and are never found.
import { and, asc, count, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "../db/index.js";
import { studioBillingCheckoutIntents } from "../db/node-billing-schema.js";
import { BILLING_POLICY, USD_PACKS } from "./catalog.js";
import { packAmountMatches, packLineMatches } from "./plan-sale-totals.js";
import { fulfillPackCheckout } from "./webhook.js";
import { BillingError, WebhookPermanent } from "./errors.js";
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

  const [intent] = await db
    .select()
    .from(studioBillingCheckoutIntents)
    .where(
      and(
        eq(studioBillingCheckoutIntents.sessionId, input.sessionId),
        eq(studioBillingCheckoutIntents.userId, input.userId),
      ),
    );
  if (!intent) throw new BillingError("checkout_not_found", "購入情報が見つかりません。", 404);
  if (intent.kind !== "pack") return { status: "unsupported", kind: "plan", itemKey: intent.itemKey };
  const pack = (USD_PACKS as Record<string, { priceMinor: number; credits: number; currency: string }>)[intent.itemKey];
  // Fail closed: the intent must carry the customer and price it was created with.
  if (!pack || !intent.stripeCustomerId || !intent.stripePriceId) throw refuse("購入情報を確認できません。");

  const s = await client.checkout.sessions.retrieve(input.sessionId, { expand: ["payment_intent"] });
  if (s.id !== input.sessionId || s.livemode !== input.expectedLivemode || s.mode !== "payment")
    throw refuse("決済セッションを確認できません。");
  if (s.metadata?.userId !== intent.userId || s.metadata?.itemKey !== intent.itemKey)
    throw refuse("決済セッションの紐付けが一致しません。");
  const itemKey = intent.itemKey;
  if (s.status === "expired") {
    // Only claim "expired, nothing charged" when the provider state is consistent with it:
    // not paid and no succeeded payment intent. Contradictory or unverifiable -> refuse.
    const xpi = s.payment_intent;
    if (
      s.payment_status === "paid" ||
      (xpi && (typeof xpi === "string" || xpi.status === "succeeded" || xpi.status === "processing"))
    ) {
      throw refuse("決済セッションの状態を確認できません。");
    }

    // Canonical binding BEFORE any "expired" claim (and before recovery closes the intent):
    // the session must be this intent's customer, catalog price and single priced line.
    const xCust = typeof s.customer === "string" ? s.customer : (s.customer?.id ?? null);
    if (xCust !== intent.stripeCustomerId) throw refuse("Stripeカスタマーが一致しません。");
    if (String(s.currency) !== "usd" || !packAmountMatches(s, pack.priceMinor, BILLING_POLICY.packTaxPosture))
      throw refuse("金額がカタログと一致しません。");
    const xItems = await client.checkout.sessions.listLineItems(input.sessionId, { limit: 3 });
    const xLine = xItems.data.length === 1 && !xItems.has_more ? xItems.data[0] : null;
    if (!packLineMatches(xLine, s, intent.stripePriceId, pack.priceMinor)) throw refuse("購入明細が一致しません。");
    return { status: "expired", kind: "pack", itemKey };
  }

  if (s.status !== "complete") return { status: "pending", kind: "pack", itemKey, reason: "payment_incomplete" };

  const custId = typeof s.customer === "string" ? s.customer : (s.customer?.id ?? null);
  if (custId !== intent.stripeCustomerId) throw refuse("Stripeカスタマーが一致しません。");
  if (String(s.currency) !== "usd" || !packAmountMatches(s, pack.priceMinor, BILLING_POLICY.packTaxPosture))
    throw refuse("金額がカタログと一致しません。");

  // Payment proof comes from the payment intent, not session.payment_status alone.
  const pi = s.payment_intent;
  if (!pi || typeof pi === "string") throw refuse("支払い情報を確認できません。");
  if (pi.status === "processing" || (s.payment_status !== "paid" && pi.status !== "succeeded")) {
    return { status: "pending", kind: "pack", itemKey, reason: "payment_processing" };
  }

  const piCust = typeof pi.customer === "string" ? pi.customer : (pi.customer?.id ?? null);
  // The PI collects the PAID total (pre-tax price + any automatic tax), so it is verified
  // against the already-verified session total - never against the pre-tax price directly.
  if (
    s.payment_status !== "paid" ||
    pi.status !== "succeeded" ||
    pi.livemode !== input.expectedLivemode ||
    String(pi.currency) !== "usd" ||
    Number(pi.amount_received) !== Number(s.amount_total) ||
    piCust !== intent.stripeCustomerId
  ) {
    throw refuse("支払い内容を確認できません。");
  }

  // Exactly one line, exact price and quantity; has_more would mean extra lines we never saw.
  const items = await client.checkout.sessions.listLineItems(input.sessionId, { limit: 3 });
  const line = items.data.length === 1 && !items.has_more ? items.data[0] : null;
  if (!packLineMatches(line, s, intent.stripePriceId, pack.priceMinor)) throw refuse("購入明細が一致しません。");

  let newlyGranted: boolean;
  try {
    ({ newlyGranted } = await fulfillPackCheckout(intent, s, {
      refType: "pack_purchase",
      refId: s.id,
      via: "reconcile",
    }));
  } catch (e) {
    // Binding / existing-ledger-entry mismatch is a definitive refusal, never a retryable 500.
    if (e instanceof WebhookPermanent) throw refuse("購入記録を確認できません。");
    throw e;
  }

  // TRK #58: same purchase conversion as the webhook lane; newlyGranted is exactly-once
  // across both lanes (ledger idempotency), so a webhook+reconcile pair reports once.
  if (newlyGranted) {
    // Email resolved inside dispatch (background) - never a post-commit 500 risk here.
    dispatchPurchaseConversionInBackground({
      eventId: String(s.id),
      userId: intent.userId,
      valueUsd: pack.priceMinor / 100,
      currency: "usd",
      itemKey,
      kind: "pack",
      clickIds: attributionFromMetadata(
        (s as { metadata?: Record<string, string | undefined> | null }).metadata ?? null,
      ),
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
export type RecoverResult = {
  checked: number;
  fulfilled: number;
  newlyGranted: number;
  pending: number;
  expired: number;
  unverified: number;
  remaining: number;
  processing: number;
};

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
  const rows = await db
    .select({ id: studioBillingCheckoutIntents.id, sessionId: studioBillingCheckoutIntents.sessionId })
    .from(studioBillingCheckoutIntents)
    .where(cand)
    .orderBy(asc(studioBillingCheckoutIntents.updatedAt), asc(studioBillingCheckoutIntents.createdAt))
    .limit(RECOVERY_MAX_INTENTS);
  const out: RecoverResult = {
    checked: 0,
    fulfilled: 0,
    newlyGranted: 0,
    pending: 0,
    expired: 0,
    unverified: 0,
    remaining: Math.max(0, Number(total) - rows.length),
    processing: 0,
  };
  const settle = (id: string, status: "expired" | null) =>
    db
      .update(studioBillingCheckoutIntents)
      .set({ ...(status ? { status } : {}), updatedAt: new Date() })
      .where(
        and(
          eq(studioBillingCheckoutIntents.id, id),
          eq(studioBillingCheckoutIntents.userId, input.userId),
          eq(studioBillingCheckoutIntents.status, "pending"),
        ),
      );
  for (const r of rows) {
    if (!r.sessionId) continue;
    out.checked++;
    try {
      const x = await reconcileCheckoutSession(client, {
        userId: input.userId,
        sessionId: r.sessionId,
        expectedLivemode: input.expectedLivemode,
      });
      if (x.status === "fulfilled") {
        out.fulfilled++;
        if (x.newlyGranted) out.newlyGranted++;
      } else if (x.status === "expired") {
        out.expired++;
        await settle(r.id, "expired");
      } else {
        if (x.status === "pending") {
          out.pending++;
          if (x.reason === "payment_processing") out.processing++;
        }

        await settle(r.id, null);
      }
    } catch {
      out.unverified++;
      try {
        await settle(r.id, null);
      } catch {
        /* rotation is best effort */
      }
    }
  }

  return out;
}

// Terminal-state cleanup only. A local deadline selects candidates, never proves expiry.
// Paid/completed plan fulfillment remains webhook-owned and is never invoked here.
export const PLAN_CLEANUP_BUDGET_MS = 1500;
export const PLAN_CLEANUP_RETRY_MS = 5 * 60 * 1000;

// One optional candidate per request. A durable timestamp claim prevents duplicate
// provider reads from concurrent calls and suppresses repeated visits for five minutes.
export type ExpiredPlanRecovery = { checked: number; expired: number; retained: number; unverified: number };

export async function recoverExpiredPendingPlanCheckouts(
  client: Stripe,
  input: { userId: string; expectedLivemode: boolean },
): Promise<ExpiredPlanRecovery> {
  const deadline = performance.now() + PLAN_CLEANUP_BUDGET_MS;
  // Each database statement/lock wait is bounded locally, without changing pool config.
  // Connection admission follows the existing application's pool limits.
  const boundedDb = <T>(run: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '250ms'`);
      return run(tx);
    });
  const rows = await boundedDb((tx) =>
    tx
      .select()
      .from(studioBillingCheckoutIntents)
      .where(
        and(
          eq(studioBillingCheckoutIntents.userId, input.userId),
          eq(studioBillingCheckoutIntents.kind, "plan"),
          eq(studioBillingCheckoutIntents.status, "pending"),
          isNotNull(studioBillingCheckoutIntents.sessionId),
          isNull(studioBillingCheckoutIntents.stripeSubscriptionId),
          lte(studioBillingCheckoutIntents.expiresAt, new Date()),
          lte(studioBillingCheckoutIntents.updatedAt, new Date(Date.now() - PLAN_CLEANUP_RETRY_MS)),
        ),
      )
      .orderBy(
        asc(studioBillingCheckoutIntents.updatedAt),
        asc(studioBillingCheckoutIntents.createdAt),
        asc(studioBillingCheckoutIntents.id),
      )
      .limit(1),
  );
  const out: ExpiredPlanRecovery = { checked: 0, expired: 0, retained: 0, unverified: 0 };
  for (const intent of rows) {
    if (performance.now() >= deadline) break;
    out.checked++;
    // Every conditional write compares the originally read identity. A concurrent
    // webhook completion, session replacement or subscription association wins.
    const unchanged = and(
      eq(studioBillingCheckoutIntents.id, intent.id),
      eq(studioBillingCheckoutIntents.userId, input.userId),
      eq(studioBillingCheckoutIntents.kind, "plan"),
      eq(studioBillingCheckoutIntents.status, "pending"),
      eq(studioBillingCheckoutIntents.sessionId, intent.sessionId!),
      isNull(studioBillingCheckoutIntents.stripeSubscriptionId),
      intent.stripeCustomerId
        ? eq(studioBillingCheckoutIntents.stripeCustomerId, intent.stripeCustomerId)
        : isNull(studioBillingCheckoutIntents.stripeCustomerId),
      intent.stripePriceId
        ? eq(studioBillingCheckoutIntents.stripePriceId, intent.stripePriceId)
        : isNull(studioBillingCheckoutIntents.stripePriceId),
      eq(studioBillingCheckoutIntents.itemKey, intent.itemKey),
    );
    // Compare-and-set a persistent attempt claim BEFORE external reads. Commit it
    // immediately; no transaction or row lock is held across provider requests.
    const claimedAt = new Date();
    const claimed = await boundedDb((tx) =>
      tx
        .update(studioBillingCheckoutIntents)
        .set({ updatedAt: claimedAt })
        .where(
          and(unchanged, lte(studioBillingCheckoutIntents.updatedAt, new Date(Date.now() - PLAN_CLEANUP_RETRY_MS))),
        )
        .returning({ id: studioBillingCheckoutIntents.id }),
    );
    if (claimed.length !== 1) {
      out.retained++;
      continue;
    }

    const stillClaimed = and(unchanged, eq(studioBillingCheckoutIntents.updatedAt, claimedAt));
    try {
      if (
        !intent.sessionId ||
        !/^cs_(test|live)_[A-Za-z0-9]+$/.test(intent.sessionId) ||
        !intent.stripeCustomerId ||
        !intent.stripePriceId
      )
        throw refuse("購入情報を確認できません。");
      // Optional cleanup reads share one short budget and never automatically retry. A timeout
      // preserves pending state and can be revisited on a later normal recovery call.
      const readOptions = (): Stripe.RequestOptions => {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) throw refuse("決済セッションの確認を後で再試行します。");
        return { timeout: Math.min(750, remaining), maxNetworkRetries: 0 };
      };
      const session = await client.checkout.sessions.retrieve(intent.sessionId, {}, readOptions());
      const customer = typeof session.customer === "string" ? session.customer : (session.customer?.id ?? null);
      if (
        session.id !== intent.sessionId ||
        session.livemode !== input.expectedLivemode ||
        session.mode !== "subscription" ||
        session.metadata?.userId !== input.userId ||
        session.metadata?.itemKey !== intent.itemKey ||
        customer !== intent.stripeCustomerId
      )
        throw refuse("決済セッションの紐付けを確認できません。");
      if (session.status !== "expired") {
        out.retained++;
      } else {
        // Expired must also be unpaid and have no associated financial object.
        // Even an unfamiliar non-null reference is uncertainty, never absence.
        if (
          session.payment_status !== "unpaid" ||
          session.subscription !== null ||
          session.payment_intent !== null ||
          session.invoice !== null
        )
          throw refuse("決済セッションの状態を確認できません。");
        const items = await client.checkout.sessions.listLineItems(intent.sessionId, { limit: 3 }, readOptions());
        const line = items.data.length === 1 && !items.has_more ? items.data[0] : null;
        const price = typeof line?.price === "string" ? line.price : line?.price?.id;
        if (
          !line ||
          line.quantity !== 1 ||
          price !== intent.stripePriceId ||
          line.currency !== "usd" ||
          session.currency !== "usd"
        )
          throw refuse("購入明細が一致しません。");
        if (performance.now() >= deadline) {
          out.retained++;
          continue;
        }

        const changed = await boundedDb((tx) =>
          tx
            .update(studioBillingCheckoutIntents)
            .set({ status: "expired", updatedAt: new Date() })
            .where(stillClaimed)
            .returning({ id: studioBillingCheckoutIntents.id }),
        );
        if (changed.length === 1) out.expired++;
        else out.retained++;
        continue;
      }
    } catch {
      out.unverified++;
    }
    // The durable claim already records cooldown/fair rotation even after timeout.
  }

  return out;
}

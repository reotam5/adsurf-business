// Same-owner canonical Stripe TEST snapshots replay through existing idempotent billing handlers.
import type Stripe from "stripe";
import { db } from "../db/index.js";
import { and, desc, eq } from "drizzle-orm";
import { studioBillingCheckoutIntents } from "../db/node-billing-schema.js";
import { processStripeEvent } from "./webhook.js";
import { BillingError } from "./errors.js";
import { expectedStripeLivemode } from "./stripe.js";
export async function reconcileOwnedPlan(client: Stripe, userId: string, expectedLivemode?: boolean) {
  const expected = expectedLivemode ?? (await expectedStripeLivemode());
  const [intent] = await db
    .select()
    .from(studioBillingCheckoutIntents)
    .where(and(eq(studioBillingCheckoutIntents.userId, userId), eq(studioBillingCheckoutIntents.kind, "plan")))
    .orderBy(desc(studioBillingCheckoutIntents.createdAt))
    .limit(1);
  if (!intent?.sessionId) return { status: "pending" };
  const s = await client.checkout.sessions.retrieve(intent.sessionId);
  const customer = typeof s.customer === "string" ? s.customer : s.customer?.id;
  if (
    s.livemode !== expected ||
    s.mode !== "subscription" ||
    s.metadata?.userId !== userId ||
    s.metadata?.itemKey !== intent.itemKey ||
    customer !== intent.stripeCustomerId
  )
    throw new BillingError("checkout_verification_failed", "購入情報を確認できません。", 409);
  if (s.status !== "complete" || s.payment_status !== "paid") return { status: "pending" };
  const subId = typeof s.subscription === "string" ? s.subscription : s.subscription?.id;
  if (!subId) throw new BillingError("checkout_verification_failed", "購入情報を確認できません。", 409);
  const sub = await client.subscriptions.retrieve(subId);
  const invoiceId = typeof sub.latest_invoice === "string" ? sub.latest_invoice : sub.latest_invoice?.id;
  if (!invoiceId) return { status: "pending" };
  const inv = await client.invoices.retrieve(invoiceId);
  const linked = (inv as any).parent?.subscription_details?.subscription ?? (inv as any).subscription;
  if (inv.livemode !== expected || inv.status !== "paid" || linked !== subId || String(inv.customer) !== customer)
    throw new BillingError("checkout_verification_failed", "お支払いを確認できません。", 409);
  // Canonical objects are fetched above. No client event, status, amount or metadata is trusted.
  // Replay carries the object's REAL livemode and the verified expectation, so the
  // endpoint-equivalent lane checks inside the sale path still apply.
  const replay = async (type: string, object: any) => {
    const r = await processStripeEvent(
      client,
      {
        id: `reconcile_${object.id}`,
        type,
        created: object.created,
        livemode: object.livemode === true,
        data: { object },
      } as Stripe.Event,
      () => {},
      { expectedLivemode: expected },
    );
    if (r.outcome !== "processed")
      throw new BillingError("checkout_verification_failed", "購入の確認を完了できません。", 409);
  };
  await replay("checkout.session.completed", s);
  await replay("invoice.paid", inv);
  return { status: "fulfilled", itemKey: intent.itemKey };
}

// CRD: session-bound plan reconcile for the MOUNTED embedded checkout. The mounted checkout's
// OWN session id selects the intent - no latest-intent fallback, so a stale surface (an
// earlier session that expired) can never attribute a later purchase of the same item to its
// own session. reconcileOwnedPlan above serves any-plan-access recovery (the subscription
// wall) with its parameterless latest-intent semantics; this helper serves the mounted
// checkout. The response echoes the bound sessionId so the client can require equality.
export async function reconcileMountedPlanSession(
  client: Stripe,
  userId: string,
  expectedLivemode: boolean | undefined,
  sessionId: string,
) {
  const expected = expectedLivemode ?? (await expectedStripeLivemode());
  const [intent] = await db
    .select()
    .from(studioBillingCheckoutIntents)
    .where(
      and(
        eq(studioBillingCheckoutIntents.sessionId, sessionId),
        eq(studioBillingCheckoutIntents.userId, userId),
        eq(studioBillingCheckoutIntents.kind, "plan"),
      ),
    )
    .limit(1);
  if (!intent) throw new BillingError("checkout_not_found", "購入情報を確認できません。", 404);
  if (intent.status === "failed")
    throw new BillingError("checkout_verification_failed", "購入情報を確認できません。", 409);
  const s = await client.checkout.sessions.retrieve(sessionId);
  const customer = typeof s.customer === "string" ? s.customer : s.customer?.id;
  if (
    s.livemode !== expected ||
    s.mode !== "subscription" ||
    s.metadata?.userId !== userId ||
    s.metadata?.itemKey !== intent.itemKey ||
    customer !== intent.stripeCustomerId
  )
    throw new BillingError("checkout_verification_failed", "購入情報を確認できません。", 409);
  if (s.status === "expired") return { status: "expired", itemKey: intent.itemKey, sessionId };
  if (s.status !== "complete" || s.payment_status !== "paid")
    return { status: "pending", itemKey: intent.itemKey, sessionId };
  const subId = typeof s.subscription === "string" ? s.subscription : s.subscription?.id;
  if (!subId) throw new BillingError("checkout_verification_failed", "購入情報を確認できません。", 409);
  const sub = await client.subscriptions.retrieve(subId);
  const invoiceId = typeof sub.latest_invoice === "string" ? sub.latest_invoice : sub.latest_invoice?.id;
  if (!invoiceId) return { status: "pending", itemKey: intent.itemKey, sessionId };
  const inv = await client.invoices.retrieve(invoiceId);
  const linked = (inv as any).parent?.subscription_details?.subscription ?? (inv as any).subscription;
  if (inv.livemode !== expected || inv.status !== "paid" || linked !== subId || String(inv.customer) !== customer)
    throw new BillingError("checkout_verification_failed", "請求情報を確認できません。", 409);
  // Canonical objects are fetched above. No client event, status, amount or metadata is trusted.
  const replay = async (type: string, object: any) => {
    const r = await processStripeEvent(
      client,
      {
        id: `reconcile_${object.id}`,
        type,
        created: object.created,
        livemode: object.livemode === true,
        data: { object },
      } as Stripe.Event,
      () => {},
      { expectedLivemode: expected },
    );
    if (r.outcome !== "processed")
      throw new BillingError("checkout_verification_failed", "購入の確定処理を確認できません。", 409);
  };
  await replay("checkout.session.completed", s);
  await replay("invoice.paid", inv);
  return { status: "fulfilled", itemKey: intent.itemKey, sessionId };
}

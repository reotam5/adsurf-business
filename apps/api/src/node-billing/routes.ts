// /api/studio/billing routes for the node-studio revamp.
// Registered by the lead's staging entry: registerNodeBillingRoutes(app, deps).
// deps.lookupWorkflow is injected by the lead/backend so payments never guesses the
// studio schema; without it the purchase endpoint returns 501 (truthful, not faked).
//
// Stripe EFFECT routes (checkout, connect, subscription cancel) are gated behind
// STUDIO_BILLING_EFFECTS_ENABLED=true, default OFF, until the lead verifies authorized
// test-mode setup (seed script run, webhook secret set). Webhook stays receive-only and
// validates owned intents, paid status, amount and currency before any grant.
// Plan purchase/grant additionally requires confirmed plan pricing policy (PRD shows
// 約165/500/1650 - provisional, user confirm pending); fail closed until then.
import type { FastifyInstance, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { studioBillingCheckoutIntents, studioBillingCustomers, studioBillingStripeEvents, studioCreatorBalances } from "../db/node-billing-schema.js";
import { PACKS, PLANS, CREDIT_YEN, KIE_CREDITS_PER_APP_CREDIT, SIGNUP_BONUS_CREDITS, BILLING_POLICY, stripeLookupKey, type PlanKey } from "./catalog.js";
import { BillingError, billingErrorBody } from "./errors.js";
import { findTestPriceId, getTestStripe, getTestWebhookSecret } from "./stripe.js";
import { ensureSignupBonus, getBalanceSummary, getCreatorEarnings, getPlanState, listPurchases, purchaseWorkflow } from "./helpers.js";
import { grantCredits, resetPlanLot } from "./ledger.js";

// Backend injects moderation facts: status reflects admin unpublish; sellerSuspended reflects
// the studio_user_suspensions table. Billing never reads the studio schema directly.
type WorkflowLookup = (workflowId: string) => Promise<{
  id: string; ownerId: string; priceCredits: number; visibility: string;
  status?: string; sellerSuspended?: boolean;
} | null>;
export type NodeBillingDeps = { lookupWorkflow?: WorkflowLookup; isUserSuspended?: (userId: string) => Promise<boolean> };

async function rejectSuspended(deps: NodeBillingDeps, userId: string) {
  if (deps.isUserSuspended && await deps.isUserSuspended(userId)) {
    throw new BillingError("user_suspended", "このアカウントは停止されています。", 403);
  }
}

const effectsEnabled = () => process.env.STUDIO_BILLING_EFFECTS_ENABLED === "true";

async function requireUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }
  return session.user as { id: string };
}

function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof BillingError) return reply.code(error.statusCode).send(billingErrorBody(error));
  throw error;
}

function requireEffectsEnabled() {
  if (!effectsEnabled()) {
    throw new BillingError("stripe_effects_not_enabled", "決済機能はまだ有効化されていません。", 503);
  }
}

export function registerNodeBillingRoutes(app: FastifyInstance, deps: NodeBillingDeps = {}) {
  app.get("/api/studio/billing/balance", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    const summary = await getBalanceSummary(user.id);
    const plan = await getPlanState(user.id);
    return { balance: summary, plan };
  });

  app.get("/api/studio/billing/catalog", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return {
      creditYen: CREDIT_YEN,
      kieCreditsPerAppCredit: KIE_CREDITS_PER_APP_CREDIT,
      signupBonusCredits: SIGNUP_BONUS_CREDITS,
      packs: Object.values(PACKS),
      plans: Object.values(PLANS).map((p) => ({ ...p, creditsApproximate: !BILLING_POLICY.planCreditsConfirmed })),
      effectsEnabled: effectsEnabled(),
    };
  });

  app.post("/api/studio/billing/checkout", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      await rejectSuspended(deps, user.id);
      const itemKey = String(req.body?.item ?? "");
      const pack = (PACKS as Record<string, any>)[itemKey];
      const plan = (PLANS as Record<string, any>)[itemKey];
      if (!pack && !plan) throw new BillingError("invalid_item", "購入項目が不正です。");
      if (plan && (!BILLING_POLICY.planCreditsConfirmed || !BILLING_POLICY.planCreditGrantModeConfirmed)) {
        throw new BillingError("plan_pricing_unconfirmed", "月額プランのクレジット条件が未確定のため、プラン購入はまだ有効化されていません。", 409);
      }
      const client = await getTestStripe();
      const priceId = await findTestPriceId(client, stripeLookupKey(itemKey));
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      // One transaction holds the user lock across the active-plan check, session create and
      // intent insert, so two concurrent plan checkouts cannot both pass (no stacked subs).
      // Stripe call inside the tx is a short test-mode staging call; correctness first.
      const { users } = await import("../db/schema.js");
      const session = await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");
        const [customer] = await tx.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, user.id));
        if (plan && customer?.stripeSubscriptionId && customer.planKey) {
          // No plan-change path exists yet; fail closed instead of stacking a second subscription.
          throw new BillingError("plan_already_active", "既にプランに加入しています。プラン変更は未対応です。まず現在のプランを解約してください。", 409);
        }
        let customerId = customer?.stripeTestCustomerId;
        if (!customerId) {
          const created = await client.customers.create({ metadata: { userId: user.id } });
          customerId = created.id;
          await tx.insert(studioBillingCustomers).values({ userId: user.id, stripeTestCustomerId: customerId })
            .onConflictDoUpdate({ target: studioBillingCustomers.userId, set: { stripeTestCustomerId: customerId, updatedAt: new Date() } });
        }
        const createdSession = await client.checkout.sessions.create({
          mode: pack ? "payment" : "subscription",
          customer: customerId,
          line_items: [{ price: priceId, quantity: 1 }],
          success_url: `${webUrl}/billing?checkout=success`,
          cancel_url: `${webUrl}/billing?checkout=cancel`,
          metadata: { userId: user.id, itemKey },
          ...(plan ? { subscription_data: { metadata: { userId: user.id, itemKey } } } : {}),
        });
        await tx.insert(studioBillingCheckoutIntents).values({
          sessionId: createdSession.id, userId: user.id, itemKey, kind: pack ? "pack" : "plan",
        }).onConflictDoNothing({ target: studioBillingCheckoutIntents.sessionId });
        return createdSession;
      });
      return { checkout: { id: session.id, url: session.url } };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/billing/webhook", { config: { rawBody: true } }, async (req: any, reply) => {
    let client;
    let secret;
    try { client = await getTestStripe(); secret = await getTestWebhookSecret(); }
    catch { return reply.code(503).send({ error: { code: "webhook_not_configured", message: "Webhook未設定" } }); }
    const signature = req.headers["stripe-signature"];
    const raw = (req as any).rawBody;
    if (!raw || !signature) return reply.code(400).send({ error: { code: "missing_raw_body", message: "Webhookボディを確認できません" } });
    let event;
    try {
      event = client.webhooks.constructEvent(raw, signature, secret);
    } catch {
      return reply.code(400).send({ error: { code: "invalid_signature", message: "Webhook署名を確認できません" } });
    }
    if (event.livemode) return reply.code(400).send({ error: { code: "unexpected_livemode", message: "liveイベントは受け付けません" } });
    // Fast-path dedupe only. The real exactly-once guarantee is the idempotency key on each
    // grant; the replay row is written AFTER successful processing so a handler failure
    // leaves the event unprocessed and Stripe's retry can deliver it again.
    const [seen] = await db.select({ eventId: studioBillingStripeEvents.eventId })
      .from(studioBillingStripeEvents).where(eq(studioBillingStripeEvents.eventId, event.id));
    if (seen) return { received: true, duplicate: true };
    try {
      if (event.type === "checkout.session.completed") {
        const s = event.data.object as any;
        // Owned-intent verification: grant only for sessions this server created.
        const [intent] = await db.select().from(studioBillingCheckoutIntents)
          .where(eq(studioBillingCheckoutIntents.sessionId, String(s.id)));
        if (!intent || intent.userId !== s.metadata?.userId || intent.itemKey !== s.metadata?.itemKey) {
          throw new BillingError("unknown_checkout_session", "不明なCheckoutセッションです。");
        }
        if (s.payment_status !== "paid") throw new BillingError("checkout_not_paid", "支払いが完了していません。");
        if (String(s.currency) !== "jpy") throw new BillingError("currency_mismatch", "通貨が一致しません。");
        const pack = (PACKS as Record<string, any>)[intent.itemKey];
        const plan = (PLANS as Record<string, any>)[intent.itemKey];
        const expected = pack?.priceJpy ?? plan?.priceJpy;
        if (expected == null || Number(s.amount_total) !== expected) {
          throw new BillingError("amount_mismatch", "金額がカタログと一致しません。");
        }
        if (pack) {
          await grantCredits(intent.userId, {
            lot: "pack", amount: pack.credits,
            entryType: "purchase_pack", idempotencyKey: `stripe:${s.id}`,
            refType: "stripe_event", refId: event.id, metadata: { itemKey: intent.itemKey },
          });
        }
        if (plan && s.subscription) {
          await db.insert(studioBillingCustomers).values({
            userId: intent.userId, planKey: intent.itemKey, stripeSubscriptionId: String(s.subscription),
          }).onConflictDoUpdate({
            target: studioBillingCustomers.userId,
            set: { planKey: intent.itemKey, stripeSubscriptionId: String(s.subscription), updatedAt: new Date() },
          });
          // Credits are granted on invoice.paid per billing cycle, not here.
        }
      } else if (event.type === "invoice.paid") {
        const inv = event.data.object as any;
        // Stripe Basil: subscription id moved to parent.subscription_details.subscription.
        const subId = inv.parent?.subscription_details?.subscription ?? inv.subscription ?? null;
        if (subId) {
          // Retrieve the subscription so metadata/period are correct even when this
          // invoice arrives before checkout.session.completed (ordering not guaranteed).
          const sub = await client.subscriptions.retrieve(String(subId));
          const userId = sub.metadata?.userId;
          const planKey = sub.metadata?.itemKey as PlanKey | undefined;
          if (userId && planKey && PLANS[planKey]) {
            if (sub.status !== "active" && sub.status !== "trialing") {
              throw new BillingError("subscription_not_active", "サブスクリプションが有効ではありません。");
            }
            if (String(inv.currency) !== "jpy") throw new BillingError("currency_mismatch", "通貨が一致しません。");
            const paid = Number(inv.amount_paid ?? inv.amount_due ?? NaN);
            if (!Number.isFinite(paid) || paid !== PLANS[planKey].priceJpy) {
              throw new BillingError("amount_mismatch", "請求金額がプランと一致しません。");
            }
            // Stale/overlapping subscription guard BEFORE any state write: grant only for
            // the customer's CURRENT subscription (checkout blocks stacking; defense in depth).
            const [cur] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, userId));
            if (cur?.stripeSubscriptionId && cur.stripeSubscriptionId !== String(subId)) {
              req.log.warn({ userId, subId, current: cur.stripeSubscriptionId }, "invoice.paid for non-current subscription: no grant");
              await db.insert(studioBillingStripeEvents).values({ eventId: event.id, type: event.type, livemode: false })
                .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
              return { received: true };
            }
            const periodStart = inv.lines?.data?.[0]?.period?.start ?? (sub as any).current_period_start ?? event.created;
            const periodEnd = inv.lines?.data?.[0]?.period?.end ?? (sub as any).items?.data?.[0]?.current_period_end ?? (sub as any).current_period_end ?? event.created;
            await db.insert(studioBillingCustomers).values({
              userId, planKey, stripeSubscriptionId: String(subId),
              planCurrentPeriodEnd: new Date(Number(periodEnd) * 1000),
            }).onConflictDoUpdate({
              target: studioBillingCustomers.userId,
              set: { planKey, stripeSubscriptionId: String(subId), planCurrentPeriodEnd: new Date(Number(periodEnd) * 1000), cancelAtPeriodEnd: false, updatedAt: new Date() },
            });
            if (!BILLING_POLICY.planCreditsConfirmed || !BILLING_POLICY.planCreditGrantModeConfirmed) {
              // Plan credit policy UNCONFIRMED: hold the grant, mark for reconcile after user decision.
              await db.update(studioBillingCustomers).set({ planGrantPending: true, updatedAt: new Date() })
                .where(eq(studioBillingCustomers.userId, userId));
              req.log.warn({ userId, planKey }, "plan credit grant held: pricing/grant policy unconfirmed");
            } else if (BILLING_POLICY.planCreditGrantMode === "reset") {
              await resetPlanLot(userId, PLANS[planKey].creditsPerMonth, `stripe_sub:${subId}:${periodStart}`, event.id, { planKey, periodStart, mode: "reset" });
            } else {
              await grantCredits(userId, {
                lot: "plan", amount: PLANS[planKey].creditsPerMonth, entryType: "grant_plan_monthly",
                idempotencyKey: `stripe_sub:${subId}:${periodStart}`, refType: "plan_cycle", refId: event.id,
                metadata: { planKey, periodStart, mode: "accumulate" },
              });
            }
          }
        }
      } else if (event.type === "customer.subscription.updated") {
        const sub = event.data.object as any;
        const periodEnd = sub.items?.data?.[0]?.current_period_end ?? (sub as any).current_period_end ?? null;
        const active = sub.status === "active" || sub.status === "trialing";
        // past_due / unpaid / paused / canceled: deactivate plan benefits immediately,
        // do not let a stored future period end keep storage/quota alive.
        await db.update(studioBillingCustomers).set({
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          ...(periodEnd && active ? { planCurrentPeriodEnd: new Date(Number(periodEnd) * 1000) } : {}),
          ...(active ? {} : { planKey: null, planCurrentPeriodEnd: null, planGrantPending: false }),
          updatedAt: new Date(),
        }).where(eq(studioBillingCustomers.stripeSubscriptionId, String(sub.id)));
      } else if (event.type === "customer.subscription.deleted") {
        const sub = event.data.object as any;
        await db.update(studioBillingCustomers).set({
          planKey: null, stripeSubscriptionId: null, planCurrentPeriodEnd: null, cancelAtPeriodEnd: false, planGrantPending: false, updatedAt: new Date(),
        }).where(eq(studioBillingCustomers.stripeSubscriptionId, String(sub.id)));
      }
    } catch (e) {
      // Permanent validation failures (tampered/mismatched amounts, currency): acknowledge,
      // record, and skip - endless Stripe retries would never succeed and must not grant.
      // Transient states (unknown session, not yet paid, subscription not yet active, DB/grant
      // errors): 500 so Stripe retries; idempotency keys make reprocessing safe.
      const permanent = e instanceof BillingError && (e.code === "amount_mismatch" || e.code === "currency_mismatch");
      if (permanent) {
        req.log.warn({ err: e, eventType: event.type }, "studio billing webhook event permanently rejected");
        await db.insert(studioBillingStripeEvents).values({ eventId: event.id, type: event.type, livemode: false })
          .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
        return { received: true, skipped: (e as BillingError).code };
      }
      req.log.error({ err: e, eventType: event.type }, "studio billing webhook handling failed");
      return reply.code(500).send({ error: { code: "webhook_failed", message: "Webhookの処理に失敗しました" } });
    }
    await db.insert(studioBillingStripeEvents)
      .values({ eventId: event.id, type: event.type, livemode: false })
      .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
    return { received: true };
  });

  app.get("/api/studio/billing/subscription", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return { subscription: await getPlanState(user.id) };
  });

  app.post("/api/studio/billing/subscription/cancel", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      const [customer] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, user.id));
      if (!customer?.stripeSubscriptionId) throw new BillingError("no_subscription", "有効なプランがありません。", 404);
      const client = await getTestStripe();
      await client.subscriptions.update(customer.stripeSubscriptionId, { cancel_at_period_end: true });
      await db.update(studioBillingCustomers).set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
        .where(eq(studioBillingCustomers.userId, user.id));
      return { subscription: { planKey: customer.planKey, cancelAtPeriodEnd: true, activeUntil: customer.planCurrentPeriodEnd } };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/billing/purchases", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      if (!deps.lookupWorkflow) {
        throw new BillingError("workflow_lookup_unwired", "ワークフロー参照が未接続です。", 501);
      }
      await rejectSuspended(deps, user.id);
      const workflowId = String(req.body?.workflowId ?? "");
      const wf = await deps.lookupWorkflow(workflowId);
      if (!wf || wf.visibility !== "public") throw new BillingError("workflow_not_found", "ワークフローが見つかりません。", 404);
      if (wf.status === "unpublished" || wf.sellerSuspended) {
        throw new BillingError("workflow_unavailable", "このワークフローは現在購入できません。", 409);
      }
      if (!wf.priceCredits || wf.priceCredits <= 0) throw new BillingError("not_for_sale", "このワークフローは無料です。購入は不要です。", 409);
      const result = await purchaseWorkflow({ workflowId: wf.id, buyerId: user.id, sellerId: wf.ownerId, priceCredits: wf.priceCredits });
      return { purchase: result.purchase, alreadyOwned: result.alreadyOwned, balance: result.balance };
    } catch (e) { return handleError(reply, e); }
  });

  app.get("/api/studio/billing/purchases", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return { purchases: await listPurchases(user.id) };
  });

  app.get("/api/studio/billing/creator/earnings", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return { creator: await getCreatorEarnings(user.id) };
  });

  // Stripe Connect onboarding (TEST mode only). Real payouts are NOT implemented on staging.
  app.post("/api/studio/billing/creator/connect", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      const client = await getTestStripe();
      const [existing] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, user.id));
      let accountId = existing?.stripeConnectAccountId;
      if (!accountId) {
        const account = await client.accounts.create({ type: "express", country: "JP", capabilities: { transfers: { requested: true } }, metadata: { userId: user.id } });
        accountId = account.id;
        await db.insert(studioCreatorBalances).values({ creatorId: user.id, stripeConnectAccountId: accountId })
          .onConflictDoUpdate({ target: studioCreatorBalances.creatorId, set: { stripeConnectAccountId: accountId, updatedAt: new Date() } });
      }
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      const link = await client.accountLinks.create({
        account: accountId, type: "account_onboarding",
        refresh_url: `${webUrl}/billing?connect=refresh`, return_url: `${webUrl}/billing?connect=return`,
      });
      return { connect: { accountId, onboardingUrl: link.url } };
    } catch (e) { return handleError(reply, e); }
  });

  // Payouts: truthfully disabled on staging (no transfers, no rounding/threshold policy chosen).
  app.post("/api/studio/billing/creator/payouts", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return reply.code(503).send({ error: { code: "payouts_disabled_on_staging", message: "ステージングでは作者への支払いは実行できません。" } });
  });
}

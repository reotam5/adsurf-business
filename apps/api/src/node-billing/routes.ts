// /api/studio/billing routes for the node-studio revamp.
// Registered by the lead's staging entry: registerNodeBillingRoutes(app, deps).
// deps.lookupWorkflow is injected by the lead/backend so payments never guesses the
// studio schema; without it the purchase endpoint returns 501 (truthful, not faked).
//
// Stripe EFFECT routes (checkout, connect, subscription cancel) are gated behind
// STUDIO_BILLING_EFFECTS_ENABLED=true, default OFF, until the lead verifies authorized
// test-mode setup (seed script run, webhook secret set). The webhook additionally requires
// STUDIO_BILLING_WEBHOOK_ENABLED=true (default OFF): even a configured secret keeps the
// endpoint closed until setup is verified. Processing rules live in ./webhook.ts.
// Plan purchase/grant additionally requires confirmed plan pricing policy (PRD shows
// 約165/500/1650 - provisional, user confirm pending); fail closed until then.
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, eq, ne, sql } from "drizzle-orm";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { studioBillingCheckoutIntents, studioBillingCustomers, studioBillingStripeEvents, studioCreatorBalances, studioMoneyOrders, studioWorkflowPurchases } from "../db/node-billing-schema.js";
import { studioNodeRuns, studioWorkflows, studioWorkflowViews } from "../db/node-studio-schema.js";
import { PACKS, PLANS, CREDIT_YEN, KIE_CREDITS_PER_APP_CREDIT, SIGNUP_BONUS_CREDITS, BILLING_POLICY, stripeLookupKey } from "./catalog.js";
import { BillingError, WebhookPermanent, billingErrorBody } from "./errors.js";
import { createConnectRecipientAccountV2, findTestPriceId, getTestStripe, getTestWebhookSecret } from "./stripe.js";
import { processStripeEvent, resolveCheckoutSession } from "./webhook.js";
import { createHash } from "node:crypto";
import { marketplacePurchaseCapability, requireMarketplacePurchasesEnabled } from "./marketplace-gate.js";
import { beginWorkflowCheckout, isMoneySchemaReady, workflowCheckoutCapability } from "./money-stripe.js";
import { ensureSignupBonus, getBalanceSummary, getCreatorEarnings, getPlanState, hasWorkflowPurchase, listPurchases, purchaseWorkflow } from "./helpers.js";
import { listRefundAttempts, processAdminRefund } from "./refund.js";

// Backend injects moderation facts: status is the workflow moderation state and
// sellerSuspended reflects the studio_user_suspensions table. Billing never reads the
// studio schema directly. Canonical status domain agreed with backend/security
// 2026-11-04: "active" | "suspended". status is REQUIRED: a lookup that cannot report
// an explicit status fails closed (only "active" is purchasable).
type WorkflowLookup = (workflowId: string) => Promise<{
  id: string; ownerId: string; priceCredits: number; visibility: string;
  status: "active" | "suspended"; sellerSuspended?: boolean;
  // Cash-checkout facts (real-money purchases, user 2026-11-04). OPTIONAL on the contract:
  // while the backend workflow row has no cash price column, the workflow-checkout route
  // fails closed (workflow_price_unavailable) instead of deriving money from credits.
  priceJpy?: number | null; name?: string | null; version?: number | null;
  // Publication binding fields, filled from deps.getMarketplaceListing when wired.
  listingId?: string | null; publishedVersion?: number | null; publishedFingerprint?: string | null;
} | null>;
// isUserSuspended is REQUIRED (security 2026-11-04): registration throws without it, so
// suspension gating can never be silently absent on money routes.
// getStripeClient/getWebhookSecret default to the managed-secret test-mode accessors; they
// are overridable ONLY so route-level tests can inject a fake provider (no live Stripe).
export type NodeBillingDeps = {
  lookupWorkflow?: WorkflowLookup; isUserSuspended: (userId: string) => Promise<boolean>;
  getStripeClient?: typeof getTestStripe; getWebhookSecret?: typeof getTestWebhookSecret;
  // Lead-lane seam (optional, lead v3 contract): on refund effects, suspend copies the
  // buyer already imported from the workflow. Runs INSIDE the refund transaction (tx
  // threaded) - atomic with the seller debit + order flip. Unwired => copiesRevoked
  // reported null (unknown), never claimed.
  revokeBuyerCopies?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>;
  // Lead publication seam (optional): the marketplace listing a buyer actually sees
  // (immutable published snapshot). When wired, cash checkout prices and binds the order
  // to THIS row (priceJpy/publishedVersion/publishedFingerprint), never the seller draft.
  getMarketplaceListing?: (workflowId: string) => Promise<{ listingId: string; priceJpy: number | null; publishedVersion: number; publishedAt: Date; publishedFingerprint: string } | null>;
};

async function rejectSuspended(deps: NodeBillingDeps, userId: string) {
  if (await deps.isUserSuspended(userId)) {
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

// Operator policy mirrors node-studio/access.ts (ADMIN_EMAILS env, owner default). Kept
// local so node-billing stays self-contained.
const adminEmails = new Set((process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
async function requireAdminUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  const u = session?.user as { id: string; email?: string } | undefined;
  if (!u?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }
  if (!adminEmails.has(String(u.email ?? "").trim().toLowerCase())) {
    reply.code(403).send({ error: { code: "forbidden", message: "管理者権限がありません。" } });
    return null;
  }
  return { id: u.id };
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

export function registerNodeBillingRoutes(app: FastifyInstance, deps: NodeBillingDeps) {
  if (typeof deps?.isUserSuspended !== "function") {
    throw new Error("node-billing: deps.isUserSuspended is required; refusing to register money routes without suspension gating");
  }
  app.get("/api/studio/billing/balance", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    const summary = await getBalanceSummary(user.id);
    const plan = await getPlanState(user.id);
    return { balance: summary, plan };
  });

  app.get("/api/studio/billing/catalog", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    // Capability DTO (UI v10 contract): purchasesEnabled is the SERVER truth - it is exactly
    // the flag gating the checkout effect route, never a client-invented or "later" value.
    // Per-item available/purchaseNote reflect the actual policy gates; absent flag on the
    // client renders unavailable (fail-closed for money).
    const effects = effectsEnabled();
    const planGate = BILLING_POLICY.planCreditsConfirmed && BILLING_POLICY.planCreditGrantModeConfirmed;
    const effectsNote = "決済機能はまだ有効化されていません。";
    const planNote = "月額プランのクレジット条件が未確定のため、プラン購入はまだ有効化されていません。";
    return {
      creditYen: CREDIT_YEN,
      kieCreditsPerAppCredit: KIE_CREDITS_PER_APP_CREDIT,
      signupBonusCredits: SIGNUP_BONUS_CREDITS,
      purchasesEnabled: effects,
      ...marketplacePurchaseCapability(),
      ...workflowCheckoutCapability(),
      ...(effects ? {} : { purchaseNote: effectsNote }),
      packs: Object.values(PACKS).map((p) => ({
        ...p, available: effects, ...(effects ? {} : { purchaseNote: effectsNote }),
      })),
      plans: Object.values(PLANS).map((p) => ({
        ...p,
        creditsApproximate: !BILLING_POLICY.planCreditsConfirmed,
        available: effects && planGate,
        ...(effects && planGate ? {} : { purchaseNote: effects ? planNote : effectsNote }),
      })),
      effectsEnabled: effects,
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
      const client = await (deps.getStripeClient ?? getTestStripe)();
      const priceId = await findTestPriceId(client, stripeLookupKey(itemKey));
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      // BUY: the canvas purchase modal sends returnTo so the buyer lands back on the editor.
      // Whitelist in-app paths only - never an arbitrary redirect target.
      const returnTo = typeof req.body?.returnTo === "string" ? req.body.returnTo : null;
      if (returnTo !== null && !/^\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?$/.test(returnTo)) throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
      // Durable intent first, external-session verification before any fresh session, same-key
      // retry after timeouts - see resolveCheckoutSession in ./webhook.ts (security 2026-11-04).
      const session = await resolveCheckoutSession(client, {
        userId: user.id, userEmail: (user as { email?: string }).email ?? null, itemKey, kind: pack ? "pack" : "plan", stripePriceId: priceId, webUrl, returnTo,
      });
      return { checkout: { id: session.sessionId, url: session.url, clientSecret: session.clientSecret, publishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? null } };
    } catch (e) { return handleError(reply, e); }
  });

  // PAY: free card registration for users who already completed a purchase. The saved-PM
  // Run gate must be satisfiable without a second payment; a completed pack/plan checkout
  // is the eligibility proof (the legacy rule allowed plan subscribers only). Setup-mode
  // Checkout saves the card for future use; no charge is made here.
  app.post("/api/studio/billing/card-setup", async (req: any, reply) => {
    try {
      const user = await requireUser(req, reply); if (!user) return;
      await rejectSuspended(deps, user.id);
      const [prior] = await db.select({ id: studioBillingCheckoutIntents.id }).from(studioBillingCheckoutIntents)
        .where(and(eq(studioBillingCheckoutIntents.userId, user.id), eq(studioBillingCheckoutIntents.status, "completed"))).limit(1);
      if (!prior) throw new BillingError("purchase_required", "カードの登録はプランまたはクレジットパックの購入後にご利用いただけます。", 402);
      const returnTo = typeof req.body?.returnTo === "string" ? req.body.returnTo : null;
      if (returnTo !== null && !/^\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?$/.test(returnTo)) throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
      const client = await (deps.getStripeClient ?? getTestStripe)();
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      const [cust] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, user.id)).limit(1);
      let customerId = cust?.stripeTestCustomerId ?? null;
      if (!customerId) {
        const email = (user as { email?: string }).email ?? null;
        const created = await client.customers.create({ ...(email ? { email } : {}), metadata: { userId: user.id } }, { idempotencyKey: `studio-cust:${user.id}` });
        customerId = created.id;
        await db.insert(studioBillingCustomers).values({ userId: user.id, stripeTestCustomerId: customerId })
          .onConflictDoUpdate({ target: studioBillingCustomers.userId, set: { stripeTestCustomerId: customerId, updatedAt: new Date() } });
      }
      const session = await client.checkout.sessions.create({
        mode: "setup", ui_mode: "embedded", currency: "jpy", locale: "ja", customer: customerId,
        return_url: `${webUrl}${returnTo ?? "/billing"}?card=ready`,
        metadata: { userId: user.id, source: "card-setup" },
        // Managed Payments is account-default on this Stripe account and rejects setup mode;
        // disable per-session, matching the legacy billing endpoint's setup sessions.
        managed_payments: { enabled: false },
      // No fixed idempotency key: setup sessions are free and re-runnable (registering a
      // new card later must not collide with an earlier key). Matches the legacy endpoint.
      } as never);
      if (!session.client_secret) throw new BillingError("setup_unavailable", "カード登録ページを開始できませんでした。", 502);
      return { checkout: { id: session.id, url: session.url ?? null, clientSecret: session.client_secret, publishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? null } };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/billing/webhook", { config: { rawBody: true } }, async (req: any, reply) => {
    // Explicit enable gate (lead review 2026-11-04): even with a configured secret the
    // endpoint stays CLOSED until the lead verifies authorized test-mode setup.
    if (process.env.STUDIO_BILLING_WEBHOOK_ENABLED !== "true") {
      return reply.code(503).send({ error: { code: "webhook_disabled", message: "Webhookはまだ有効化されていません" } });
    }
    let client;
    let secret;
    try { client = await (deps.getStripeClient ?? getTestStripe)(); secret = await (deps.getWebhookSecret ?? getTestWebhookSecret)(); }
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
    // Raw-body digest for the money-event replay binding (money-marketplace.ts requires a
    // sha256 of the exact verified payload so a replayed event id with different bytes fails).
    const payloadSha256 = createHash("sha256").update(raw as any).digest("hex");
    // Fast-path dedupe only. The real exactly-once guarantee is the idempotency key on each
    // grant; the replay row is written AFTER processing (processed or permanently skipped) so
    // a handler failure leaves the event unprocessed and Stripe's retry can deliver it again.
    const [seen] = await db.select({ eventId: studioBillingStripeEvents.eventId })
      .from(studioBillingStripeEvents).where(eq(studioBillingStripeEvents.eventId, event.id));
    if (seen) return { received: true, duplicate: true };
    const logEvt = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) =>
      (req.log[level] as any)({ ...obj, eventType: event.type }, msg);
    try {
      // Grant recheck deps for the money fulfillment path (used only when the purchased-version
      // policy is confirmed; while closed the paid event reconciles without granting).
      const recheck = deps.lookupWorkflow
        ? { lookupWorkflow: deps.lookupWorkflow, isUserSuspended: deps.isUserSuspended }
        : undefined;
      const result = await processStripeEvent(client, event, logEvt, { payloadSha256, recheck, copyRevoker: deps.revokeBuyerCopies });
      await db.insert(studioBillingStripeEvents)
        .values({ eventId: event.id, type: event.type, livemode: false, outcome: result.outcome, detail: result.detail ?? null })
        .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
      // "pending": durably recorded for app-owned replay (invoice-before-checkout race);
      // acked so Stripe stops retrying - redelivery is no longer load-bearing.
      return result.outcome === "skipped" ? { received: true, skipped: result.detail }
        : result.outcome === "pending" ? { received: true, pending: result.detail }
        : { received: true };
    } catch (e) {
      if (e instanceof WebhookPermanent) {
        // Permanent (validation/binding/staleness): acknowledge + record for reconcile.
        // Endless Stripe retries would never succeed and must not grant.
        req.log.warn({ err: String(e), eventType: event.type }, "studio billing webhook event permanently rejected");
        await db.insert(studioBillingStripeEvents)
          .values({ eventId: event.id, type: event.type, livemode: false, outcome: "skipped", detail: e.code })
          .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
        return { received: true, skipped: e.code };
      }
      // Transient (commit-ordering race within the retry window, internal/Stripe API
      // errors): 500 so Stripe retries. Idempotency keys make reprocessing safe.
      req.log.error({ err: e, eventType: event.type }, "studio billing webhook handling failed");
      return reply.code(500).send({ error: { code: "webhook_failed", message: "Webhookの処理に失敗しました" } });
    }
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
      const client = await (deps.getStripeClient ?? getTestStripe)();
      await client.subscriptions.update(customer.stripeSubscriptionId, { cancel_at_period_end: true });
      await db.update(studioBillingCustomers).set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
        .where(eq(studioBillingCustomers.userId, user.id));
      return { subscription: { planKey: customer.planKey, cancelAtPeriodEnd: true, activeUntil: customer.planCurrentPeriodEnd } };
    } catch (e) { return handleError(reply, e); }
  });

  // Real-money workflow checkout (user 2026-11-04: workflow purchases use real money, not
  // credits). Creates a durable money order (advisory-locked, idempotent, price-snapshot
  // binding) and a dynamic-price Stripe test-mode session. Fails closed while cash pricing
  // policy is unconfirmed; the grant path stays closed until purchased-version policy is set.
  app.post("/api/studio/billing/workflow-checkout", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      if (!deps.lookupWorkflow) {
        throw new BillingError("workflow_lookup_unwired", "ワークフロー参照が未接続です。", 501);
      }
      await rejectSuspended(deps, user.id);
      const workflowId = String(req.body?.workflowId ?? "");
      const wf = await deps.lookupWorkflow(workflowId);
      if (!wf || wf.visibility !== "public") throw new BillingError("workflow_not_found", "ワークフローが見つかりません。", 404);
      if (wf.status !== "active" || wf.sellerSuspended) {
        throw new BillingError("workflow_unavailable", "このワークフローは現在購入できません。", 409);
      }
      // Publication seam (lead v3): when wired, the purchase binds to the immutable
      // published snapshot - its price, its version, its fingerprint. A seller draft edit
      // or re-publish after checkout begin is a binding mismatch, never a silent swap.
      // A public workflow without a publication fails closed (lead: owner must publish).
      if(!deps.getMarketplaceListing||!deps.revokeBuyerCopies)throw new BillingError("workflow_integration_unwired","公開版・アクセス取り消しの接続を確認できません。",503);
      if (deps.getMarketplaceListing) {
        const listing = await deps.getMarketplaceListing(workflowId);
        if (!listing) throw new BillingError("workflow_not_published", "このワークフローはまだマーケットに公開されていません。", 409);
        wf.priceJpy = listing.priceJpy;
        wf.version = listing.publishedVersion;
        wf.listingId = listing.listingId;
        wf.publishedVersion = listing.publishedVersion;
        wf.publishedFingerprint = listing.publishedFingerprint;
      }
      if (wf.ownerId === user.id) throw new BillingError("self_purchase", "自分のワークフローは購入できません。", 409);
      if (await hasWorkflowPurchase(user.id, wf.id)) {
        throw new BillingError("already_owned", "このワークフローはすでに購入済みです。", 409);
      }
      const client = await (deps.getStripeClient ?? getTestStripe)();
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      const r = await beginWorkflowCheckout(client, { userId: user.id, workflow: wf, webUrl });
      return { checkout: { orderId: r.orderId, id: r.sessionId, url: r.url } };
    } catch (e) { return handleError(reply, e); }
  });

  // Buyer-facing order status (billing return state). The checkout success/cancel URL
  // lands on the shared workflow page, which polls this to show the real outcome
  // (paid / processing / expired) and refresh access. Buyer-only: another user's order
  // is 404, never leaked. NOT effects-gated (a read of the buyer's own record), but it
  // FAILS CLOSED pre-migration rather than guessing.
  app.get("/api/studio/billing/orders/:orderId", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      if (!(await isMoneySchemaReady())) {
        throw new BillingError("money_schema_not_ready", "購入機能はまだ準備中です。", 409);
      }
      const orderId = String(req.params.orderId ?? "");
      const [order] = await db.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId));
      if (!order || order.buyerId !== user.id) {
        throw new BillingError("order_not_found", "注文が見つかりません。", 404);
      }
      const purchased = await hasWorkflowPurchase(user.id, order.workflowId);
      return { order: { id: order.id, workflowId: order.workflowId, status: order.status, amountMinor: order.priceMinor, currency: order.currency, createdAt: order.createdAt }, purchased };
    } catch (e) { return handleError(reply, e); }
  });

  app.post("/api/studio/billing/purchases", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireMarketplacePurchasesEnabled();
      if (!deps.lookupWorkflow) {
        throw new BillingError("workflow_lookup_unwired", "ワークフロー参照が未接続です。", 501);
      }
      await rejectSuspended(deps, user.id);
      const workflowId = String(req.body?.workflowId ?? "");
      const wf = await deps.lookupWorkflow(workflowId);
      if (!wf || wf.visibility !== "public") throw new BillingError("workflow_not_found", "ワークフローが見つかりません。", 404);
      // Fail closed: only an explicit "active" status is purchasable; missing/undefined
      // status or any other value (including "suspended") blocks, as does seller suspension.
      if (wf.status !== "active" || wf.sellerSuspended) {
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
    const creator = await getCreatorEarnings(user.id);
    // Live Stripe Connect status: account-ID presence or a stale onboarding flag never
    // proves registration. When an account exists, read its actual Stripe state and
    // derive display flags; if Stripe is unreachable, keep the stored flags and mark
    // connectStatusLive=false so the UI never claims live verification it did not do.
    let connectStatusLive = false;
    let connectRequirementsDue: boolean | null = null;
    let connectRestricted: boolean | null = null;
    let connectPayoutsEnabled: boolean | null = null;
    let detailsSubmitted = creator.connectDetailsSubmitted;
    if (creator.connectAccountExists) {
      try {
        const client = await (deps.getStripeClient ?? getTestStripe)();
        const [bal] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, user.id));
        if (bal?.stripeConnectAccountId) {
          const acct = await client.accounts.retrieve(bal.stripeConnectAccountId);
          detailsSubmitted = acct.details_submitted ?? detailsSubmitted;
          connectRequirementsDue = (acct.requirements?.currently_due?.length ?? 0) > 0;
          connectRestricted = Boolean(acct.requirements?.disabled_reason);
          connectPayoutsEnabled = acct.payouts_enabled ?? false;
          connectStatusLive = true;
        }
      } catch (e) { req.log.warn({ err: e }, "creator connect status unavailable; using stored flags"); }
    }
    return { creator: { ...creator, connectDetailsSubmitted: detailsSubmitted, connectRequirementsDue, connectRestricted, connectPayoutsEnabled, connectStatusLive } };
  });

  // ACC (user 2026-11-07, phonemsg-01M6VY61QY0Q9SDW9WZPAQC4ZM): creator impact metrics
  // for the account page. Real attribution only: sales from studioWorkflowPurchases;
  // usage = credits settled to OTHER users running this creator's original workflows,
  // directly or via imported copies (entitlementWorkflowId -> original). Views are
  // prospective aggregates from studio_workflow_views (no history before 2026-11-07).
  app.get("/api/studio/billing/creator/impact", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      const [usage] = await db.select({
        credits: sql<number>`coalesce(sum(${studioNodeRuns.creditsCharged}),0)::int`,
        users: sql<number>`count(distinct ${studioNodeRuns.userId})::int`,
      }).from(studioNodeRuns)
        .innerJoin(studioWorkflows, eq(studioNodeRuns.workflowId, studioWorkflows.id))
        .where(and(
          eq(studioNodeRuns.billingStatus, "settled"),
          ne(studioNodeRuns.userId, user.id),
          sql`(${studioWorkflows.ownerId} = ${user.id} OR ${studioWorkflows.entitlementWorkflowId} IN (SELECT id FROM studio_workflows WHERE owner_id = ${user.id}))`,
        ));
      const [views] = await db.select({
        total: sql<number>`count(*)::int`,
        users: sql<number>`count(distinct ${studioWorkflowViews.viewerId})::int`,
      }).from(studioWorkflowViews)
        .innerJoin(studioWorkflows, eq(studioWorkflowViews.workflowId, studioWorkflows.id))
        .where(eq(studioWorkflows.ownerId, user.id));
      const [sales] = await db.select({
        count: sql<number>`count(*)::int`,
        credits: sql<number>`coalesce(sum(${studioWorkflowPurchases.priceCredits}),0)::int`,
      }).from(studioWorkflowPurchases).where(eq(studioWorkflowPurchases.sellerId, user.id));
      return { impact: {
        usageCredits: usage?.credits ?? 0, usageNominalYen: (usage?.credits ?? 0) * CREDIT_YEN, usageUsers: usage?.users ?? 0,
        views: views?.total ?? 0, viewUsers: views?.users ?? 0,
        salesCount: sales?.count ?? 0, salesCredits: sales?.credits ?? 0,
      } };
    } catch (e) { return handleError(reply, e); }
  });

  // Stripe Connect onboarding (TEST mode only). Real payouts are NOT implemented on staging.
  app.post("/api/studio/billing/creator/connect", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      const client = await (deps.getStripeClient ?? getTestStripe)();
      const [existing] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, user.id));
      let accountId = existing?.stripeConnectAccountId;
      if (!accountId) {
        accountId = await createConnectRecipientAccountV2(user.id, (user as { email?: string }).email ?? "");
        await db.insert(studioCreatorBalances).values({ creatorId: user.id, stripeConnectAccountId: accountId })
          .onConflictDoUpdate({ target: studioCreatorBalances.creatorId, set: { stripeConnectAccountId: accountId, updatedAt: new Date() } });
      }
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      // Fully onboarded accounts get Stripe-hosted account management (account_update);
      // everyone else resumes onboarding. Both land back on /account.
      const link = await client.accountLinks.create({
        account: accountId, type: existing?.connectDetailsSubmitted ? "account_update" : "account_onboarding",
        refresh_url: `${webUrl}/account?connect=refresh`, return_url: `${webUrl}/account?connect=return`,
      });
      // EMB: embedded onboarding (Account Sessions + connect-js). The hosted AccountLink
      // stays as the fallback whenever an AccountSession cannot be created.
      let clientSecret: string | null = null;
      const embeddedMode = existing?.connectDetailsSubmitted ? "management" : "onboarding";
      try {
        const accountSession = await client.accountSessions.create({
          account: accountId,
          components: embeddedMode === "management"
            ? { account_management: { enabled: true } }
            : { account_onboarding: { enabled: true } },
        });
        clientSecret = accountSession.client_secret ?? null;
      } catch (e) {
        req.log?.warn({ err: String(e) }, "connect account session unavailable; hosted link fallback");
      }
      return { connect: { accountId, onboardingUrl: link.url, clientSecret, embeddedMode, publishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? null } };
    } catch (e) { return handleError(reply, e); }
  });

  // Owner-processed FULL refund (management view). Policy: user original
  // phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G - owner decides; 1-week window; debit seller
  // balance + revoke buyer access. Execution: node-billing/refund.ts (durable intent,
  // merchant success first, idempotent local effects, pending states reported honestly).
  // On staging the merchant client is the test-mode fixture: a completed refund proves
  // the FLOW ONLY, never that real money moved.
  app.post("/api/studio/billing/admin/refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply); if (!user) return;
    try {
      requireEffectsEnabled();
      const orderId = String(req.body?.orderId ?? "");
      if (!orderId) throw new BillingError("invalid_request", "orderId が必要です。", 400);
      const client = await (deps.getStripeClient ?? getTestStripe)();
      const r = await processAdminRefund(client, { orderId, adminUserId: user.id }, deps.revokeBuyerCopies);
      return r;
    } catch (e) { return handleError(reply, e); }
  });

  // Management view: refund attempts (durable states, incl. pending/failed honesty).
  app.get("/api/studio/billing/admin/refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply); if (!user) return;
    return { refunds: await listRefundAttempts() };
  });

  // Payouts: truthfully disabled on staging (no transfers, no rounding/threshold policy chosen).
  // When ever enabled: ONLY withdrawable cash (held = within the owner-settled 2-week
  // cashout hold; see getCreatorEarnings cash fields) may be paid out.
  app.post("/api/studio/billing/creator/payouts", async (req: any, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    return reply.code(503).send({ error: { code: "payouts_disabled_on_staging", message: "ステージングでは作者への支払いは実行できません。" } });
  });
}

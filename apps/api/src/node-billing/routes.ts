import { startOwnedInterval } from "../owned-interval.js";
import { startBillingAuxiliary } from "./billing-auxiliary.js";
import { makeTransferFeeEvidenceClient } from "./creator-payout-fee-evidence.js";
import { registerPlanChangeRoutes } from "./plan-change-routes.js";
import { getCurrentBillingCatalog, getPublicBillingOffers, createCurrentCheckout } from "./current-checkout.js";
import { planSalesEnabled, planSaleCatalog } from "./plan-sale-catalog.js";
import { planValueEnabled } from "./plan-value.js";
import { PLAN_VALUES, type ValuePlanKey } from "./plan-value-policy.js";
import { currentAdmin, refreshAdminState } from "../node-studio/admin-state.js";
import { subscriptionAllowsAppUse } from "../node-studio/subscription-access.js";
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
import {
  studioBillingCheckoutIntents,
  studioBillingCustomers,
  studioBillingStripeEvents,
  studioCreatorBalances,
  studioMoneyOrders,
  studioWorkflowPurchases,
} from "../db/node-billing-schema.js";
import { studioNodeRuns, studioWorkflows, studioWorkflowViews } from "../db/node-studio-schema.js";
import { BillingError, WebhookPermanent, billingErrorBody } from "./errors.js";
import {
  createConnectRecipientAccountV2,
  expectedStripeLivemode,
  getPublishableKey,
  getStripe,
  getTestStripe,
  getTestWebhookSecret,
  getWebhookSecret,
  resolvePackPriceId,
  getBoundStripeCredential,
} from "./stripe.js";
import { processStripeEvent, resolveCheckoutSession } from "./webhook.js";
import {
  reconcileCheckoutSession,
  recoverPendingPackCheckouts,
  recoverExpiredPendingPlanCheckouts,
} from "./reconcile.js";
import { createHash } from "node:crypto";
import { isMoneySchemaReady } from "./money-stripe.js";
import {
  ensureSignupBonus,
  getBalanceSummary,
  getCreatorEarnings,
  getPlanState,
  hasWorkflowPurchase,
  listPurchases,
} from "./helpers.js";
import {
  retryStalledAccountDeletion,
  prepareAccountDeletion,
  getAccountDeletionFacts,
  requestPeriodEndDeletion,
  registerAccountDeletionSweep,
  withdrawAccountDeletionRequest,
  sweepAccountDeletionWork,
  retryAccountDeletionStorageDeletions,
  type SettlementDeps,
} from "./account-deletion.js";
import {
  assertAccountFinancialAdmission,
  confirmTokenResolveAllowed,
  parseAccountDeletionConfirmToken,
  resolveDeletedByConfirmToken,
} from "./account-deletion-fence.js";
import { listRefundAttempts, processAdminRefund } from "./refund.js";
import { listPackRefundEligibility, processAdminPackRefund } from "./pack-refunds.js";
import {
  getPayoutPolicyConfig,
  isPayoutPolicySchemaReady,
  requireConfiguredPayoutPolicy,
  createConfigSendingFeeGate,
} from "./payout-policy-config.js";
import {
  cancelCreatorPayout,
  commitCreatorPayout,
  getCreatorPayoutSummary,
  reconcileCreatorRefundObligations,
  recoverCreatorPayout,
  requestCreatorPayout,
  type CreatorPayoutAccountGate,
} from "./creator-payouts.js";
import { runDueMonthEndPayouts } from "./creator-payout-month-end.js";
import { monthKeyOf } from "./creator-payout-monthly-fee.js";
import { DEFAULT_PAYOUT_TIMEZONE } from "./payout-policy-config.js";
import type { CreatorSendingFeeGate } from "./creator-payout-accounting.js";
import { makeRouteEvidenceClient, compareExecutedRoute } from "./creator-payout-route-verify.js";
import { fetchV2AccountWithKey, type V2AccountFetcher } from "./creator-payout-account-gate.js";
import type { TransferClient } from "./stripe-transfers.js";

// Backend injects moderation facts: status is the workflow moderation state and
// sellerSuspended reflects the studio_user_suspensions table. Billing never reads the
// studio schema directly. Canonical status domain agreed with backend/security
// 2026-11-04: "active" | "suspended". status is REQUIRED: a lookup that cannot report
// an explicit status fails closed (only "active" is purchasable).
type WorkflowLookup = (workflowId: string) => Promise<{
  id: string;
  ownerId: string;
  priceCredits: number;
  visibility: string;
  status: "active" | "suspended";
  sellerSuspended?: boolean;
  // Cash-checkout facts (real-money purchases, user 2026-11-04). OPTIONAL on the contract:
  // while the backend workflow row has no cash price column, the workflow-checkout route
  // fails closed (workflow_price_unavailable) instead of deriving money from credits.
  name?: string | null;
  version?: number | null;
  // Publication binding fields, filled from deps.getMarketplaceListing when wired.
  listingId?: string | null;
  publishedVersion?: number | null;
  publishedFingerprint?: string | null;
} | null>;

// isUserSuspended is REQUIRED (security 2026-11-04): registration throws without it, so
// suspension gating can never be silently absent on money routes.
// getStripeClient/getWebhookSecret default to the managed-secret test-mode accessors; they
// are overridable ONLY so route-level tests can inject a fake provider (no live Stripe).
export type NodeBillingDeps = {
  lookupWorkflow?: WorkflowLookup;
  isUserSuspended: (userId: string) => Promise<boolean>;
  getStripeClient?: typeof getTestStripe;
  getWebhookSecret?: typeof getTestWebhookSecret;
  /** Paired v2 evidence fetcher for an injected SDK seam: when the SDK client
   * is injected, the diagnostic v2 read uses THIS fetcher or fails unknown
   * with no network - never an independently-resolved real credential. */
  getV2Fetcher?: () => V2AccountFetcher | Promise<V2AccountFetcher>;
  // Test-only seam: expected Stripe livemode for webhook/reconcile verification. Default:
  // the environment lane (expectedStripeLivemode) when the real accessors are in use, and
  // test-mode when only a fake provider is injected (existing test contract). A fake LIVE
  // provider injects () => true here alongside it.
  getExpectedLivemode?: () => Promise<boolean>;
  createConnectRecipient?: typeof createConnectRecipientAccountV2;
  // Creator payout lanes (BIL #8/#12). Wiring these deps does NOT enable money
  // movement: request fails closed on the owner-unset PAYOUT_POLICY, and commit
  // additionally requires a verified sending fee (payoutSendingFeeGate absent =>
  // payout_fee_unverifiable). The account gate reads FRESH provider state on
  // every call (creator-payout-account-gate.ts).
  payoutAccountGate?: CreatorPayoutAccountGate;
  payoutTransferClient?: TransferClient;
  payoutSendingFeeGate?: CreatorSendingFeeGate;
  // Lead-lane seam (optional, lead v3 contract): on refund effects, suspend copies the
  // buyer already imported from the workflow. Runs INSIDE the refund transaction (tx
  // threaded) - atomic with the seller debit + order flip. Unwired => copiesRevoked
  // reported null (unknown), never claimed.
  revokeBuyerCopies?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>;
  // Lead publication seam (optional): the marketplace listing a buyer actually sees
  // (immutable published snapshot). When wired, cash checkout prices and binds the order
  // to THIS row (priceJpy/publishedVersion/publishedFingerprint), never the seller draft.
  getMarketplaceListing?: (
    workflowId: string,
  ) => Promise<{ listingId: string; publishedVersion: number; publishedAt: Date; publishedFingerprint: string } | null>;
};

async function rejectSuspended(deps: NodeBillingDeps, userId: string) {
  if (await deps.isUserSuspended(userId)) {
    throw new BillingError("user_suspended", "このアカウントは停止されています。", 403);
  }
}

const effectsEnabled = () => process.env.STUDIO_BILLING_EFFECTS_ENABLED === "true";

// Expected livemode for route-level Stripe verification (webhook + reconcile).
async function routeExpectedLivemode(deps: NodeBillingDeps): Promise<boolean> {
  if (deps.getExpectedLivemode) return deps.getExpectedLivemode();
  return deps.getStripeClient ? false : expectedStripeLivemode();
}

// Session check WITHOUT writing a reply: routes that carry an alternate
// proof path (account deletion) must decide the response AFTER evaluating
// both proofs, so the 401 cannot be sent before the token check .
async function sessionUser(req: any): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  return session?.user?.id ? (session.user as { id: string }) : null;
}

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
async function requireAdminUser(req: any, reply: FastifyReply): Promise<{ id: string } | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  const u = session?.user as { id: string; email?: string } | undefined;
  if (!u?.id) {
    reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    return null;
  }

  await refreshAdminState();
  if (!currentAdmin(u)) {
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

let incentiveSeenReady: Promise<unknown> | null = null;

const ensureIncentiveSeenSchema = () =>
  (incentiveSeenReady ??= db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_creator_incentive_seen(user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,first_seen_at timestamptz NOT NULL DEFAULT now())`,
  ));

export function registerNodeBillingRoutes(app: FastifyInstance, deps: NodeBillingDeps) {
  if (typeof deps?.isUserSuspended !== "function") {
    throw new Error(
      "node-billing: deps.isUserSuspended is required; refusing to register money routes without suspension gating",
    );
  }

  registerPlanChangeRoutes(app, {
    requireUser,
    rejectSuspended: (id) => rejectSuspended(deps, id),
    client: deps.getStripeClient ?? getStripe,
    expectedLivemode: () => routeExpectedLivemode(deps),
    requireEffects: requireEffectsEnabled,
    handleError,
  });
  app.post("/api/studio/billing/checkout/reconcile-plan", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      await rejectSuspended(deps, user.id);
      const client = await (deps.getStripeClient ?? getStripe)();
      const { reconcileOwnedPlan } = await import("./plan-reconcile.js");
      return { reconcile: await reconcileOwnedPlan(client, user.id, await routeExpectedLivemode(deps)) };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/checkout/reconcile-plan-session", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      await rejectSuspended(deps, user.id);
      const sessionId = String(req.body?.sessionId ?? "");
      if (!sessionId) throw new BillingError("checkout_session_required", "購入情報を確認できません。", 400);
      const client = await (deps.getStripeClient ?? getStripe)();
      const { reconcileMountedPlanSession } = await import("./plan-reconcile.js");
      return {
        reconcile: await reconcileMountedPlanSession(client, user.id, await routeExpectedLivemode(deps), sessionId),
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/billing/balance", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (planSalesEnabled(user.id)) {
      const { refreshPlanSaleCredits } = await import("./plan-sale-credits.js");
      await refreshPlanSaleCredits(user.id);
    }

    const summary = await getBalanceSummary(user.id);
    const plan = await getPlanState(user.id);
    return { balance: summary, plan };
  });

  // CVS #83: first-incentive celebration. The first SETTLED usage reward arms a
  // one-time flag; the next app visit shows a confetti screen with the creator's
  // cumulative settled incentive, and acking retires the flag forever. Read is
  // settled-only (same join as the admin users directory), so a pending ticket
  // never teases money that has not landed.
  app.get("/api/studio/billing/incentive-celebration", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      await ensureIncentiveSeenSchema();
      const seen = await db.execute(sql`SELECT user_id FROM studio_creator_incentive_seen WHERE user_id=${user.id}`);
      if (seen.length) return { pending: false, amountUsdMicros: 0, firstAt: null };
      const rows = await db.execute(
        sql`SELECT coalesce(sum(r.amount_usd_micros),0)::bigint AS total, min(r.created_at) AS first_at FROM studio_creator_usage_rewards r JOIN studio_billing_tickets t ON t.id=r.ticket_id WHERE t.status='settled' AND r.creator_id=${user.id}`,
      );
      const total = Number(rows[0]?.total ?? 0);
      if (!total) return { pending: false, amountUsdMicros: 0, firstAt: null };
      return {
        pending: true,
        amountUsdMicros: total,
        firstAt: rows[0]?.first_at ? new Date(String(rows[0].first_at)).toISOString() : null,
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/incentive-celebration/ack", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      await ensureIncentiveSeenSchema();
      await db.execute(
        sql`INSERT INTO studio_creator_incentive_seen(user_id) VALUES(${user.id}) ON CONFLICT(user_id) DO NOTHING`,
      );
      return { acknowledged: true };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get("/api/studio/billing/catalog", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await getCurrentBillingCatalog(user);
  });

  app.get("/api/studio/billing/public-offers", async () => await getPublicBillingOffers());

  app.post("/api/studio/billing/checkout", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await createCurrentCheckout(user, deps, req.body);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // CRD: completion reconciliation. Called by the checkout modal after onComplete so the
  // UI shows success only once the credits are actually in the ledger. Body carries only the
  // session id; everything else is verified server-side against Stripe and the owned intent.
  app.post("/api/studio/billing/checkout/reconcile", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const client = await (deps.getStripeClient ?? getStripe)();
      const expectedLivemode = await routeExpectedLivemode(deps);
      const result = await reconcileCheckoutSession(client, {
        userId: user.id,
        sessionId: String(req.body?.sessionId ?? ""),
        expectedLivemode,
      });
      return { reconcile: result };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // CRD: automatic recovery of the caller's own unconfirmed pack checkouts. No body: the
  // server reads the caller's durable pending pack intents and verifies each against Stripe.
  app.post("/api/studio/billing/checkout/reconcile-pending", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const client = await (deps.getStripeClient ?? getStripe)();
      const expectedLivemode = await routeExpectedLivemode(deps);
      // Recover packs first so optional plan provider reads cannot delay pack fulfillment.
      const recover = await recoverPendingPackCheckouts(client, { userId: user.id, expectedLivemode });
      // Canonical expired/unpaid plan cleanup grants nothing and creates no session. It runs
      // AFTER the pack result is returned, never on the response path: its budget bounds work,
      // but pool admission is not a caller deadline, so no await here. Best-effort by design;
      // a skipped pass is retried by the next normal recovery call after the durable cooldown.
      void (async () => {
        try {
          const plan = await recoverExpiredPendingPlanCheckouts(client, { userId: user.id, expectedLivemode });
          if (plan.unverified > 0)
            req.log.warn(
              { code: "expired_plan_cleanup_unverified", ...plan },
              "Expired plan checkout cleanup could not verify every candidate",
            );
        } catch {
          req.log.warn({ code: "expired_plan_cleanup_unverified" }, "Expired plan checkout cleanup could not complete");
        }
      })();
      return { recover };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // PAY: free card registration for users who already completed a purchase. The saved-PM
  // Run gate must be satisfiable without a second payment; a completed pack/plan checkout
  // is the eligibility proof (the legacy rule allowed plan subscribers only). Setup-mode
  // Checkout saves the card for future use; no charge is made here.
  app.post("/api/studio/billing/card-setup", async (req: any, reply) => {
    try {
      const user = await requireUser(req, reply);
      if (!user) return;
      await rejectSuspended(deps, user.id);
      const [prior] = await db
        .select({ id: studioBillingCheckoutIntents.id })
        .from(studioBillingCheckoutIntents)
        .where(
          and(eq(studioBillingCheckoutIntents.userId, user.id), eq(studioBillingCheckoutIntents.status, "completed")),
        )
        .limit(1);
      if (!prior && !subscriptionAllowsAppUse(await getPlanState(user.id)))
        throw new BillingError("purchase_required", "カードの登録には有効なプランまたは購入履歴が必要です。", 402);
      const returnTo = typeof req.body?.returnTo === "string" ? req.body.returnTo : null;
      if (returnTo !== null && !/^\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?$/.test(returnTo))
        throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
      requireEffectsEnabled();
      const publishableKey = await getPublishableKey();
      const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
      const result = await startBillingAuxiliary(
        user.id,
        "card_setup",
        {
          email: (user as { email?: string }).email ?? null,
          returnUrl: `${webUrl}${returnTo ?? "/billing"}?card=ready`,
        },
        { getClient: () => (deps.getStripeClient ?? getStripe)(), expectedLivemode: () => routeExpectedLivemode(deps) },
      );
      if (!result.checkout?.clientSecret)
        throw new BillingError("setup_unavailable", "カード登録ページを開始できませんでした。", 409);
      return { checkout: { ...result.checkout, publishableKey } };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/billing/webhook", { config: { rawBody: true } }, async (req: any, reply) => {
    // Explicit enable gate (lead review 2026-11-04): even with a configured secret the
    // endpoint stays CLOSED until the lead verifies authorized test-mode setup.
    if (process.env.STUDIO_BILLING_WEBHOOK_ENABLED !== "true") {
      return reply
        .code(503)
        .send({ error: { code: "webhook_disabled", message: "Webhookはまだ有効化されていません" } });
    }

    let client;
    let secret;
    try {
      client = await (deps.getStripeClient ?? getStripe)();
      secret = await (deps.getWebhookSecret ?? getWebhookSecret)();
    } catch {
      return reply.code(503).send({ error: { code: "webhook_not_configured", message: "Webhook未設定" } });
    }

    const signature = req.headers["stripe-signature"];
    const raw = (req as any).rawBody;
    if (!raw || !signature)
      return reply.code(400).send({ error: { code: "missing_raw_body", message: "Webhookボディを確認できません" } });
    let event;
    try {
      event = client.webhooks.constructEvent(raw, signature, secret);
    } catch {
      return reply.code(400).send({ error: { code: "invalid_signature", message: "Webhook署名を確認できません" } });
    }

    // Lane check: events must match THIS environment's expected livemode (test in
    // development, live elsewhere). A live event on a test deployment - or a test event
    // on production - is rejected before any processing.
    const expectedLivemode = await routeExpectedLivemode(deps);
    if (event.livemode !== expectedLivemode)
      return reply
        .code(400)
        .send({ error: { code: "unexpected_livemode", message: "この環境のイベントではありません" } });
    // Raw-body digest for the money-event replay binding (money-marketplace.ts requires a
    // sha256 of the exact verified payload so a replayed event id with different bytes fails).
    const payloadSha256 = createHash("sha256")
      .update(raw as any)
      .digest("hex");
    // Fast-path dedupe only. The real exactly-once guarantee is the idempotency key on each
    // grant; the replay row is written AFTER processing (processed or permanently skipped) so
    // a handler failure leaves the event unprocessed and Stripe's retry can deliver it again.
    const [seen] = await db
      .select({ eventId: studioBillingStripeEvents.eventId })
      .from(studioBillingStripeEvents)
      .where(eq(studioBillingStripeEvents.eventId, event.id));
    if (seen) return { received: true, duplicate: true };
    const logEvt = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) =>
      (req.log[level] as any)({ ...obj, eventType: event.type }, msg);
    try {
      const result = await processStripeEvent(client, event, logEvt, {
        payloadSha256,
        copyRevoker: deps.revokeBuyerCopies,
        expectedLivemode,
      });
      await db
        .insert(studioBillingStripeEvents)
        .values({
          eventId: event.id,
          type: event.type,
          livemode: event.livemode,
          outcome: result.outcome,
          detail: result.detail ?? null,
        })
        .onConflictDoNothing({ target: studioBillingStripeEvents.eventId });
      // "pending": durably recorded for app-owned replay (invoice-before-checkout race);
      // acked so Stripe stops retrying - redelivery is no longer load-bearing.
      return result.outcome === "skipped"
        ? { received: true, skipped: result.detail }
        : result.outcome === "pending"
          ? { received: true, pending: result.detail }
          : { received: true };
    } catch (e) {
      if (e instanceof WebhookPermanent) {
        // Permanent (validation/binding/staleness): acknowledge + record for reconcile.
        // Endless Stripe retries would never succeed and must not grant.
        req.log.warn({ err: String(e), eventType: event.type }, "studio billing webhook event permanently rejected");
        await db
          .insert(studioBillingStripeEvents)
          .values({ eventId: event.id, type: event.type, livemode: event.livemode, outcome: "skipped", detail: e.code })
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
    const user = await requireUser(req, reply);
    if (!user) return;
    return { subscription: await getPlanState(user.id) };
  });

  // Combined account-page UI; preserve existing cancellation API compatibility.
  app.post("/api/studio/billing/subscription/cancel", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      return await startBillingAuxiliary(
        user.id,
        "cancel",
        {},
        { getClient: () => (deps.getStripeClient ?? getStripe)(), expectedLivemode: () => routeExpectedLivemode(deps) },
      );
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/billing/account/deletion-facts", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return { facts: await getAccountDeletionFacts(user.id) };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  const deletionDeps = {
    getClient: () => (deps.getStripeClient ?? getStripe)() as Promise<any>,
    expectedLivemode: () => routeExpectedLivemode(deps),
  };
  registerAccountDeletionSweep(deletionDeps, () => effectsEnabled());
  // DEL owns only its own durable queues. Unrelated cleanup and payout gates
  // stay unchanged. Both shutdown hooks stop admission before awaiting IO.
  if (process.env.STUDIO_BACKGROUND_ENABLED === "1") {
    const lane = (run: () => Promise<unknown>, label: string) => {
      const owner = startOwnedInterval({
        intervalMs: 60_000,
        immediate: true,
        run: async () => {
          if (effectsEnabled()) await run();
        },
        onError: () => app.log.error({ lane: label }, "DEL background pass failed"),
      });
      app.addHook("preClose", () => owner.stop());
      app.addHook("onClose", () => owner.stop());
    };
    lane(sweepAccountDeletionWork, "account_deletion");
    lane(retryAccountDeletionStorageDeletions, "account_deletion_storage");
  }

  app.post("/api/studio/billing/account/delete/prepare", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      return await prepareAccountDeletion(user.id);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/account/delete/withdraw", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const requestId = String(req.body?.requestId ?? "");
      if (!requestId)
        throw new BillingError(
          "delete_withdraw_unavailable",
          "削除予定を確認できませんでした。アカウントは削除されていません。",
          409,
        );
      return await withdrawAccountDeletionRequest(user.id, requestId);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/admin/deletion-operator-act", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!currentAdmin(user)) return reply.code(403).send({ error: "admin_required" });
    try {
      requireEffectsEnabled();
      const queue = String(req.body?.queue ?? ""),
        target = String(req.body?.target ?? ""),
        action = String(req.body?.action ?? "");
      const note = req.body?.note != null ? String(req.body.note) : null;
      const outcome = req.body?.outcome != null ? String(req.body.outcome) : null;
      // Identity comes from the authenticated admin session, never from the
      // request body; the SQL function re-resolves it against memberships.
      return await db.execute(
        sql`SELECT public.studio_deletion_operator_act(${queue},${target},${action},${user.id},${note},${outcome})`,
      );
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/account/delete/retry-stalled", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const requestId = String(req.body?.requestId ?? "");
      if (!requestId) throw new BillingError("delete_not_prepared", "削除の申請を確認できませんでした。", 409);
      return await retryStalledAccountDeletion(user.id, requestId);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/account/delete", async (req: any, reply) => {
    const token = parseAccountDeletionConfirmToken(req.body?.confirmToken);
    const user = await sessionUser(req);
    if (!user) {
      if (token && confirmTokenResolveAllowed(token) && (await resolveDeletedByConfirmToken(token).catch(() => false)))
        return { deleted: true, already: true };
      return reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
    }

    try {
      requireEffectsEnabled();
      if (!token) throw new BillingError("delete_not_prepared", "削除の事前確認が見つかりません。", 409);
      // Admission verifies this exact receipt under the user/fence locks.
      return await requestPeriodEndDeletion(user.id, deletionDeps, token, String(req.body?.actionMode ?? ""));
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Real-money workflow checkout (user 2026-11-04: workflow purchases use real money, not
  // credits). Creates a durable money order (advisory-locked, idempotent, price-snapshot
  // binding) and a dynamic-price Stripe test-mode session. Fails closed while cash pricing
  // policy is unconfirmed; the grant path stays closed until purchased-version policy is set.
  // SUB: historical orders remain readable, but no new priced workflow sale.
  app.post("/api/studio/billing/workflow-checkout", async (_req: any, reply) => {
    return reply
      .code(410)
      .send({ error: { code: "workflow_sales_removed", message: "ワークフローの販売は終了しました。" } });
  });

  // Buyer-facing order status (billing return state). The checkout success/cancel URL
  // lands on the shared workflow page, which polls this to show the real outcome
  // (paid / processing / expired) and refresh access. Buyer-only: another user's order
  // is 404, never leaked. NOT effects-gated (a read of the buyer's own record), but it
  // FAILS CLOSED pre-migration rather than guessing.
  app.get("/api/studio/billing/orders/:orderId", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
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
      return {
        order: {
          id: order.id,
          workflowId: order.workflowId,
          status: order.status,
          amountMinor: order.priceMinor,
          currency: order.currency,
          createdAt: order.createdAt,
        },
        purchased,
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // SUB: historical orders remain readable, but no new priced workflow sale.
  app.post("/api/studio/billing/purchases", async (_req: any, reply) => {
    return reply
      .code(410)
      .send({ error: { code: "workflow_sales_removed", message: "ワークフローの販売は終了しました。" } });
  });

  app.get("/api/studio/billing/purchases", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return { purchases: await listPurchases(user.id) };
  });

  app.get("/api/studio/billing/creator/earnings", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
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
        const client = await (deps.getStripeClient ?? getStripe)();
        const [bal] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, user.id));
        if (bal?.stripeConnectAccountId) {
          const acct = await client.accounts.retrieve(bal.stripeConnectAccountId);
          detailsSubmitted = acct.details_submitted ?? detailsSubmitted;
          connectRequirementsDue = (acct.requirements?.currently_due?.length ?? 0) > 0;
          connectRestricted = Boolean(acct.requirements?.disabled_reason);
          connectPayoutsEnabled = acct.payouts_enabled ?? false;
          connectStatusLive = true;
        }
      } catch (e) {
        req.log.warn({ err: e }, "creator connect status unavailable; using stored flags");
      }
    }

    return {
      creator: {
        ...creator,
        connectDetailsSubmitted: detailsSubmitted,
        connectRequirementsDue,
        connectRestricted,
        connectPayoutsEnabled,
        connectStatusLive,
      },
    };
  });

  // ACC (user 2026-11-07, phonemsg-01M6VY61QY0Q9SDW9WZPAQC4ZM): creator impact metrics
  // for the account page. Real attribution only: sales from studioWorkflowPurchases;
  // usage = credits settled to OTHER users running this creator's original workflows,
  // directly or via imported copies (entitlementWorkflowId -> original). Views are
  // prospective aggregates from studio_workflow_views (no history before 2026-11-07).
  app.get("/api/studio/billing/creator/impact", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      const [usage] = await db
        .select({
          credits: sql<number>`coalesce(sum(${studioNodeRuns.creditsCharged}),0)::int`,
          users: sql<number>`count(distinct ${studioNodeRuns.userId})::int`,
        })
        .from(studioNodeRuns)
        .innerJoin(studioWorkflows, eq(studioNodeRuns.workflowId, studioWorkflows.id))
        .where(
          and(
            eq(studioNodeRuns.billingStatus, "settled"),
            ne(studioNodeRuns.userId, user.id),
            sql`(${studioWorkflows.ownerId} = ${user.id} OR ${studioWorkflows.entitlementWorkflowId} IN (SELECT id FROM studio_workflows WHERE owner_id = ${user.id}))`,
          ),
        );
      const [views] = await db
        .select({
          total: sql<number>`count(*)::int`,
          users: sql<number>`count(distinct ${studioWorkflowViews.viewerId})::int`,
        })
        .from(studioWorkflowViews)
        .innerJoin(studioWorkflows, eq(studioWorkflowViews.workflowId, studioWorkflows.id))
        .where(eq(studioWorkflows.ownerId, user.id));
      const [sales] = await db
        .select({
          count: sql<number>`count(*)::int`,
          credits: sql<number>`coalesce(sum(${studioWorkflowPurchases.priceCredits}),0)::int`,
        })
        .from(studioWorkflowPurchases)
        .where(eq(studioWorkflowPurchases.sellerId, user.id));
      return {
        impact: {
          usageCredits: usage?.credits ?? 0,
          usageUsers: usage?.users ?? 0,
          views: views?.total ?? 0,
          viewUsers: views?.users ?? 0,
          salesCount: sales?.count ?? 0,
          salesCredits: sales?.credits ?? 0,
        },
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Stripe Connect onboarding (TEST mode only). Real payouts are NOT implemented on staging.
  app.post("/api/studio/billing/creator/connect", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      const { createCreatorConnect } = await import("../node-studio/app/billing.js");
      return await createCreatorConnect(user, deps, req.log, req.body);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.post("/api/studio/billing/admin/refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const orderId = String(req.body?.orderId ?? "");
      if (!orderId) throw new BillingError("invalid_request", "orderId が必要です。", 400);
      const client = await (deps.getStripeClient ?? getStripe)();
      const r = await processAdminRefund(client, { orderId, adminUserId: user.id }, deps.revokeBuyerCopies);
      return r;
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Management view: refund attempts (durable states, incl. pending/failed honesty).
  // Pack refunds (BIL #10): owner-reviewed execution of the settled policy
  // (full refund within 7 days, none of that pack's credits used; user original
  // phonemsg-01M7E54DQY0GHE6XXPF1AXXK4Q). GET is the review list; POST executes or
  // continues the durable attempt. See pack-refunds.ts for the safety contract.
  app.get("/api/studio/billing/admin/pack-refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    // Advisory pre-screen only: execution re-audits every field under the user
    // lock against provider facts (window vs the succeeded charge, provable-unused).
    try {
      return { advisory: true, packs: await listPackRefundEligibility() };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/admin/pack-refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const sessionId = String(req.body?.sessionId ?? "");
      if (!sessionId) throw new BillingError("invalid_request", "sessionId が必要です。", 400);
      const client = await (deps.getStripeClient ?? getStripe)();
      return await processAdminPackRefund(client, { sessionId, adminUserId: user.id });
    } catch (e) {
      return handleError(reply, e);
    }
  });

  app.get("/api/studio/billing/admin/refunds", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    // Pack refunds/disputes recorded by the webhook safety net (credits untouched;
    // owner-settled handling while the pack refund policy is pending).
    const packRefunds = await db.execute(
      sql`SELECT event_id AS "eventId", kind, user_id AS "userId", session_id AS "sessionId", amount_minor AS "amountMinor", currency, status, created_at AS "createdAt" FROM studio_billing_pack_refunds ORDER BY created_at DESC LIMIT 100`,
    );
    return { refunds: await listRefundAttempts(), packRefunds };
  });

  // Creator payouts (USD reward pool, BIL #12). Wiring is NOT enablement: the
  // request path fails closed while the owner leaves PAYOUT_POLICY unset
  // (payout_policy_unset) or the fresh account gate is not ready; commit
  // additionally requires a verified sending fee (payout_fee_unverifiable while
  // no fee gate is wired). ONLY matured unallocated rewards are payable
  // (creator-payout-earnings.ts allocation accounting).
  app.get("/api/studio/billing/creator/payouts", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await getCreatorPayoutSummary(user.id);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/creator/payouts", async (req: any, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      await rejectSuspended(deps, user.id);
      // Owner's 2026-11-15 cadence decision is month-end ONLY
      // (payout-policy-config.ts header): under a stored month_end schedule,
      // creator-initiated requests are refused and the batch runner (or an
      // admin commit of an existing payout) is the only lane. The runner
      // calls requestCreatorPayout directly, so this route-level gate never
      // blocks it.
      if ((await requireConfiguredPayoutPolicy()).schedule === "month_end") {
        throw new BillingError("payout_schedule_month_end", "出金は月末の一括処理のみです。", 409);
      }

      return await requestCreatorPayout(user.id, {
        accountGate: deps.payoutAccountGate,
        expectedLivemode: await routeExpectedLivemode(deps),
      });
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Owner payout policy config (BIL #12): makes "policy unset" a config state,
  // never an invented code value. GET shows the stored config + which fields
  // still block payouts; PUT upserts with strict validation (all-or-nothing
  // per-payout fee components, 'on_request' or 'month_end' cadence, IANA
  // month-boundary timezone). The stored fee is the owner-DEFINED platform
  // price (payout-policy-config.ts header), NOT an attestation of Stripe's
  // actual fees; the month-end automatic run stays env-gated
  // (STUDIO_PAYOUT_MONTH_END_AUTO, creator-payout-month-end.ts).
  app.get("/api/studio/billing/admin/payout-policy", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      return { policy: await getPayoutPolicyConfig() };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.put("/api/studio/billing/admin/payout-policy", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      // Fail closed and VISIBLY while the policy migration is missing (HIS
      // v16.13): the upsert writes the monthly columns, so a partial table
      // must refuse here instead of failing as a raw 42703.
      if (!(await isPayoutPolicySchemaReady()))
        throw new BillingError("payout_policy_schema_not_ready", "出金ポリシーのスキーマが未導入です。", 503);
      const b: any = req.body ?? {};
      const nn = (v: any) => v === null || v === undefined;
      const minimumUsdMicros = nn(b.minimumUsdMicros) ? null : Number(b.minimumUsdMicros);
      const schedule = nn(b.schedule) ? null : String(b.schedule);
      const feeFlatUsdMicros = nn(b.feeFlatUsdMicros) ? null : Number(b.feeFlatUsdMicros);
      const feeBps = nn(b.feeBps) ? null : Number(b.feeBps);
      const feeCollection = nn(b.feeCollection) ? null : String(b.feeCollection);
      const feeMonthlyActiveUsdMicros = nn(b.feeMonthlyActiveUsdMicros) ? null : Number(b.feeMonthlyActiveUsdMicros);
      const payoutTimezone = nn(b.payoutTimezone) ? null : String(b.payoutTimezone).trim();
      const note = nn(b.note) ? null : String(b.note);
      if (minimumUsdMicros !== null && (!Number.isSafeInteger(minimumUsdMicros) || minimumUsdMicros < 0))
        throw new BillingError("invalid_policy", "minimumUsdMicros が不正です。", 400);
      if (schedule !== null && schedule !== "on_request" && schedule !== "month_end")
        throw new BillingError("invalid_policy", "schedule は on_request または month_end のみです。", 400);
      if (feeFlatUsdMicros !== null && (!Number.isSafeInteger(feeFlatUsdMicros) || feeFlatUsdMicros < 0))
        throw new BillingError("invalid_policy", "feeFlatUsdMicros が不正です。", 400);
      if (feeBps !== null && (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10000))
        throw new BillingError("invalid_policy", "feeBps が不正です。", 400);
      if (feeCollection !== null && feeCollection !== "platform_withheld" && feeCollection !== "provider_deducted")
        throw new BillingError("invalid_policy", "feeCollection が不正です。", 400);
      if (
        feeMonthlyActiveUsdMicros !== null &&
        (!Number.isSafeInteger(feeMonthlyActiveUsdMicros) || feeMonthlyActiveUsdMicros < 0)
      )
        throw new BillingError("invalid_policy", "feeMonthlyActiveUsdMicros が不正です。", 400);
      if (payoutTimezone !== null) {
        if (!payoutTimezone || payoutTimezone.length > 64)
          throw new BillingError("invalid_policy", "payout_timezone が不正です。", 400);
        try {
          new Intl.DateTimeFormat("en-CA", { timeZone: payoutTimezone });
        } catch {
          throw new BillingError("invalid_policy", "payout_timezone が不正です。", 400);
        }
      }

      const feeSet = [feeFlatUsdMicros, feeBps, feeCollection].filter((v) => v !== null).length;
      if (feeSet !== 0 && feeSet !== 3)
        throw new BillingError("invalid_policy", "手数料の設定は3項目すべて必要です。", 400);
      // Controlled activation anchor (HIS v16.2 finding 1): the FIRST write
      // of the month_end schedule pins the CURRENT month in the EFFECTIVE
      // boundary zone as the immutable anchor, in this same upsert - the
      // first due batch is that month-end, never a back-payment, and no
      // lazy runner tick (which could land a month later) decides it.
      const anchorKey =
        schedule === "month_end"
          ? monthKeyOf(
              new Date(),
              payoutTimezone ?? (await getPayoutPolicyConfig())?.payoutTimezone ?? DEFAULT_PAYOUT_TIMEZONE,
            )
          : null;
      await db.execute(sql`
        INSERT INTO studio_billing_payout_policy (id, minimum_usd_micros, schedule, fee_flat_usd_micros, fee_bps, fee_collection, fee_monthly_active_usd_micros, payout_timezone, month_end_anchor_month_key, note, updated_by, updated_at)
        VALUES (1, ${minimumUsdMicros}, ${schedule}, ${feeFlatUsdMicros}, ${feeBps}, ${feeCollection}, ${feeMonthlyActiveUsdMicros}, ${payoutTimezone}, ${anchorKey}, ${note}, ${user.id}, now())
        ON CONFLICT (id) DO UPDATE SET
          minimum_usd_micros = EXCLUDED.minimum_usd_micros, schedule = EXCLUDED.schedule,
          fee_flat_usd_micros = EXCLUDED.fee_flat_usd_micros, fee_bps = EXCLUDED.fee_bps,
          fee_collection = EXCLUDED.fee_collection,
          fee_monthly_active_usd_micros = EXCLUDED.fee_monthly_active_usd_micros,
          payout_timezone = EXCLUDED.payout_timezone, note = EXCLUDED.note,
          month_end_anchor_month_key = CASE WHEN EXCLUDED.schedule = 'month_end'
            THEN coalesce(studio_billing_payout_policy.month_end_anchor_month_key, EXCLUDED.month_end_anchor_month_key)
            ELSE studio_billing_payout_policy.month_end_anchor_month_key END,
          updated_by = EXCLUDED.updated_by, updated_at = now()`);
      return { policy: await getPayoutPolicyConfig() };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Owner payout management. Commit records the destination BEFORE the provider
  // call and never invents a fee; recover re-reads canonical transfer state
  // (succeeded -> reversed is the documented post-success lane).
  app.get("/api/studio/billing/admin/payouts", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    const rows = await db.execute(sql`SELECT * FROM studio_creator_payouts ORDER BY created_at DESC LIMIT 200`);
    return { payouts: rows };
  });
  // Read-only transfer-fee evidence. No payout ledger/status/fee-readiness mutation.
  app.get("/api/studio/billing/admin/payouts/:payoutId/transfer-fee-evidence", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      const payoutId = String(req.params?.payoutId ?? "");
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(payoutId))
        throw new BillingError("invalid_request", "出金IDが不正です。", 400);
      // ONE coherent read of every fact the check binds to (HIS R3 review
      // point 5): money row AND recorded route snapshot together.
      const row = (
        await db.execute(
          sql`SELECT stripe_transfer_id,stripe_connect_account_id,transfer_amount_minor,transfer_currency,expected_livemode,transfer_route,destination_country FROM studio_creator_payouts WHERE id=${payoutId}::uuid`,
        )
      )[0];
      if (!row) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
      if (!row.stripe_transfer_id || typeof row.expected_livemode !== "boolean")
        return { scope: "platform_transfer_only", sendingFeeReady: false, status: "not_bound" };
      const storedRoute = typeof row.transfer_route === "string" ? row.transfer_route : null;
      const rowDestinationCountry = typeof row.destination_country === "string" ? row.destination_country : null;
      const checkedAt = new Date().toISOString(); // BEFORE every provider read below
      const mode = await routeExpectedLivemode(deps);
      if (mode !== row.expected_livemode)
        throw new BillingError("payout_livemode_conflict", "送金モードが一致しません。", 409);
      // ONE credential pair for ALL provider reads of this check (SDK + v2),
      // with the same mock isolation as the commit lane (HIS R3 review
      // point 2). The injected test seam keeps the self-resolving fetcher.
      const boundCred = deps.getStripeClient ? null : await getBoundStripeCredential();
      const client = boundCred ? boundCred.client : await deps.getStripeClient!();
      // Injected SDK seam with NO paired v2 fetcher: the v2 read fails
      // unknown WITHOUT network - an injected mock SDK is never mixed with
      // an independently-resolved real credential (HIS R3 review).
      const noNetworkV2 = async (): Promise<unknown> => {
        throw new Error("v2 evidence unavailable: injected SDK without a paired v2 fetcher");
      };
      const laneFetchV2 = boundCred
        ? (accountId: string) => fetchV2AccountWithKey(accountId, boundCred.key)
        : deps.getV2Fetcher
          ? await deps.getV2Fetcher()
          : noNetworkV2;
      const transfer = await client.transfers.retrieve(String(row.stripe_transfer_id));
      // R3 executed-route diagnostic BEFORE the binding throw: even a
      // binding-mismatched transfer leaves a persisted diagnostic.
      const routeEv = await makeRouteEvidenceClient(
        {
          transfers: { retrieve: async () => transfer },
          balanceTransactions: { retrieve: (id) => client.balanceTransactions.retrieve(id) },
          accounts: { retrieve: () => client.accounts.retrieve() },
        },
        laneFetchV2,
      ).getExecutedRouteEvidence(String(row.stripe_transfer_id), String(row.stripe_connect_account_id));
      const routeCheck = compareExecutedRoute(
        {
          transferRoute: storedRoute,
          transferId: String(row.stripe_transfer_id),
          stripeConnectAccountId: String(row.stripe_connect_account_id),
          destinationCountry: rowDestinationCountry,
          transferAmountMinor: Number(row.transfer_amount_minor),
          transferCurrency: String(row.transfer_currency),
          expectedLivemode: row.expected_livemode,
        },
        routeEv,
      );
      // Bound write on the FULL checked tuple (HIS R3 review point 5): the
      // write is refused unless every fact the comparison used still stands,
      // and the caller is TOLD when the guard refused (stale), never implied
      // landed. route_checked_at stays monotonic for same-facts rechecks.
      const wrote = await db.execute(
        sql`UPDATE studio_creator_payouts SET route_check=${routeCheck.outcome},route_check_detail=${routeCheck.detail},route_check_transfer_id=${String(row.stripe_transfer_id)},route_checked_at=${checkedAt}::timestamptz WHERE id=${payoutId}::uuid AND stripe_transfer_id=${String(row.stripe_transfer_id)} AND stripe_connect_account_id=${String(row.stripe_connect_account_id)} AND transfer_amount_minor=${Number(row.transfer_amount_minor)} AND transfer_currency=${String(row.transfer_currency)} AND expected_livemode=${row.expected_livemode} AND destination_country IS NOT DISTINCT FROM ${rowDestinationCountry} AND transfer_route IS NOT DISTINCT FROM ${storedRoute} AND (route_checked_at IS NULL OR route_checked_at<=${checkedAt}::timestamptz) RETURNING id`,
      );
      const routeCheckPersisted = (wrote as unknown[]).length > 0;
      const destination = typeof transfer.destination === "string" ? transfer.destination : transfer.destination?.id;
      if (
        destination !== row.stripe_connect_account_id ||
        transfer.amount !== Number(row.transfer_amount_minor) ||
        transfer.currency.toUpperCase() !== String(row.transfer_currency).toUpperCase()
      )
        throw new BillingError("payout_binding_mismatch", "送金と出金記録が一致しません。", 409);
      // Fee evidence LAST (HIS R3 review point 3): its failure (BT absent,
      // unreadable, provider rejection) never costs the persisted route
      // diagnostic, and the route check is still returned alongside the
      // named evidence error.
      let feeEvidence: Record<string, unknown> = {};
      let feeEvidenceError: string | null = null;
      try {
        feeEvidence = (await makeTransferFeeEvidenceClient({
          transfers: { retrieve: async () => transfer },
          balanceTransactions: { retrieve: (id) => client.balanceTransactions.retrieve(id) },
        }).getTransferFeeEvidence(String(row.stripe_transfer_id), row.expected_livemode)) as Record<string, unknown>;
      } catch (e) {
        feeEvidenceError = e instanceof BillingError ? e.code : "fee_evidence_unavailable";
      }

      return {
        scope: "platform_transfer_only",
        sendingFeeReady: false,
        bankPayoutFees: "not_evidenced",
        ...feeEvidence,
        feeEvidenceError,
        routeCheck,
        routeCheckPersisted,
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/admin/payouts/commit", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const payoutId = String(req.body?.payoutId ?? "");
      const amountMinor = Number(req.body?.destination?.amountMinor);
      const currency = String(req.body?.destination?.currency ?? "").toUpperCase();
      if (!payoutId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z]{3}$/.test(currency)) {
        throw new BillingError("invalid_request", "payoutId と送金先金額が必要です。", 400);
      }

      return await commitCreatorPayout(
        payoutId,
        user.id,
        { currency, amountMinor },
        {
          transferClient: deps.payoutTransferClient,
          expectedLivemode: await routeExpectedLivemode(deps),
          accountGate: deps.payoutAccountGate,
          sendingFeeGate: deps.payoutSendingFeeGate,
          requireEffects: requireEffectsEnabled,
          rejectSuspended: (creatorId) => rejectSuspended(deps, creatorId),
        },
      );
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/admin/payouts/cancel", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      const payoutId = String(req.body?.payoutId ?? "");
      if (!payoutId) throw new BillingError("invalid_request", "payoutId が必要です。", 400);
      return await cancelCreatorPayout(payoutId);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.post("/api/studio/billing/admin/payouts/recover", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      requireEffectsEnabled();
      const payoutId = String(req.body?.payoutId ?? "");
      if (!payoutId) throw new BillingError("invalid_request", "payoutId が必要です。", 400);
      return await recoverCreatorPayout(payoutId, {
        transferClient: deps.payoutTransferClient,
        expectedLivemode: await routeExpectedLivemode(deps),
        accountGate: deps.payoutAccountGate,
        requireEffects: requireEffectsEnabled,
        rejectSuspended: (creatorId) => rejectSuspended(deps, creatorId),
      });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  // BIL #10: refund-obligation reconciliation, owner-triggered. The automatic
  // settle-failure drain was dropped with the recovery-lane removal; this is the
  // explicit reconcile pass (durable diagnostics, idempotent, never a debt).
  app.post("/api/studio/billing/admin/payouts/refund-reconcile", async (req: any, reply) => {
    const user = await requireAdminUser(req, reply);
    if (!user) return;
    try {
      const creatorId = String(req.body?.creatorId ?? "");
      if (!creatorId) throw new BillingError("invalid_request", "creatorId が必要です。", 400);
      return await reconcileCreatorRefundObligations(creatorId);
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // Month-end automatic payouts (owner-approved 2026-11-15, module header of
  // creator-payout-month-end.ts). Env-gated OFF by default: with
  // STUDIO_PAYOUT_MONTH_END_AUTO or STUDIO_BACKGROUND_ENABLED unset this
  // timer never registers and no money moves. Same timer pattern as the
  // plan-credit issuer in node-studio-app.ts.
  if (
    process.env.STUDIO_PAYOUT_MONTH_END_AUTO === "1" &&
    process.env.STUDIO_BACKGROUND_ENABLED === "1" &&
    deps.payoutAccountGate &&
    deps.payoutTransferClient &&
    deps.payoutSendingFeeGate
  ) {
    const accountGate = deps.payoutAccountGate,
      transferClient = deps.payoutTransferClient,
      sendingFeeGate = deps.payoutSendingFeeGate;
    let pending: Promise<unknown> | null = null;
    const tick = () => {
      if (!pending)
        pending = (async () => {
          const expectedLivemode = await routeExpectedLivemode(deps);
          return runDueMonthEndPayouts({
            accountGate,
            transferClient,
            sendingFeeGate,
            expectedLivemode,
            requireEffects: requireEffectsEnabled,
            rejectSuspended: (creatorId) => rejectSuspended(deps, creatorId),
          });
        })()
          .catch((e) => app.log.error(e, "month-end payout run failed"))
          .finally(() => {
            pending = null;
          });
    };
    const monthEndTimer = setInterval(tick, 60000);
    monthEndTimer.unref();
    app.addHook("onClose", async () => {
      clearInterval(monthEndTimer);
      await pending;
    });
    tick();
  }
}

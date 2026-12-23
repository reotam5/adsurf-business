import { creatorCountry } from "../../node-billing/connect-country.js";
import { subscriptionAllowsAppUse } from "../subscription-access.js";
import { getCurrentBillingCatalog, createCurrentCheckout } from "../../node-billing/current-checkout.js";
// Shared billing application functions - the SAME logic both interfaces call.
// Bodies MOVED verbatim from the CURRENT regular node-billing/routes.ts
// (SHA c9a7f42e, 1558 tree) and node-billing/history.ts. Mechanical
// substitutions only: requireUser/requireAdminUser (session+401/403 send) ->
// BillingUser param + requireBillingAdmin throw (BillingError 403, same wire
// body); req.body -> body param; req.params.orderId -> orderId param;
// req.query?.cursor -> cursorRaw param; the inline invalid_cursor 400 send ->
// BillingError("invalid_cursor", ..., 400) (billingErrorBody shape is
// identical); req.log -> optional AppLogger. NodeBillingDeps/WorkflowLookup
// MOVE here (one policy source; node-billing/routes.ts re-imports them).
// The Stripe webhook and payouts routes stay HTTP-only (not MCP tools).
import { and, desc, eq, lt, ne, or, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  studioBillingCustomers,
  studioBillingCheckoutIntents,
  studioCreatorBalances,
  studioMoneyOrders,
  studioWorkflowPurchases,
  studioBillingLedger,
} from "../../db/node-billing-schema.js";
import { studioNodeRuns, studioWorkflows, studioWorkflowViews } from "../../db/node-studio-schema.js";
import { BillingError } from "../../node-billing/errors.js";
import {
  createConnectRecipientAccountV2,
  expectedStripeLivemode,
  getTestStripe,
  getTestWebhookSecret,
  getStripe,
  getPublishableKey,
} from "../../node-billing/stripe.js";
import { resolveCheckoutSession } from "../../node-billing/webhook.js";
import { reconcileCheckoutSession, recoverPendingPackCheckouts } from "../../node-billing/reconcile.js";
import { isMoneySchemaReady } from "../../node-billing/money-stripe.js";
import {
  getBalanceSummary,
  getCreatorEarnings,
  getPlanState,
  hasWorkflowPurchase,
  listPurchases,
} from "../../node-billing/helpers.js";
import { listRefundAttempts, processAdminRefund } from "../../node-billing/refund.js";
import {
  RAW_PAGE,
  groupKey,
  GEN_GROUP_KEY,
  resolveGenerationModels,
  encodeCursor,
  decodeCursor,
  type RawRow,
  type CreditHistoryEvent,
} from "../../node-billing/history.js";
import { studioModel } from "../catalog.js";
import type { AppLogger } from "./context.js";

// Authenticated billing principal (subset of SessionUser the money paths use).
export type BillingUser = { id: string; email?: string | null };

// MOVED verbatim from node-billing/routes.ts (type definitions + policy):
type WorkflowLookup = (workflowId: string) => Promise<{
  id: string;
  ownerId: string;
  priceCredits: number;
  visibility: string;
  status: "active" | "suspended";
  sellerSuspended?: boolean;
  name?: string | null;
  version?: number | null;
  listingId?: string | null;
  publishedVersion?: number | null;
  publishedFingerprint?: string | null;
} | null>;

export type NodeBillingDeps = {
  createConnectRecipient?: typeof createConnectRecipientAccountV2;
  getExpectedLivemode?: () => Promise<boolean>;
  lookupWorkflow?: WorkflowLookup;
  isUserSuspended: (userId: string) => Promise<boolean>;
  getStripeClient?: typeof getTestStripe;
  getWebhookSecret?: typeof getTestWebhookSecret;
  revokeBuyerCopies?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>;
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

function requireEffectsEnabled() {
  if (!effectsEnabled()) {
    throw new BillingError("stripe_effects_not_enabled", "決済機能はまだ有効化されていません。", 503);
  }
}

// Operator policy mirrors node-studio/access.ts (ADMIN_EMAILS env, owner
// default). requireAdminUser's 403 send becomes this throw; the adapters map
// BillingError to the same wire body.
const adminEmails = new Set(
  (process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);

function requireBillingAdmin(user: BillingUser) {
  if (
    !adminEmails.has(
      String(user.email ?? "")
        .trim()
        .toLowerCase(),
    )
  ) {
    throw new BillingError("forbidden", "管理者権限がありません。", 403);
  }
}

// GET /api/studio/billing/balance
export async function getBalance(user: BillingUser, _deps: NodeBillingDeps) {
  const summary = await getBalanceSummary(user.id);
  const plan = await getPlanState(user.id);
  return { balance: summary, plan };
}

// GET /api/studio/billing/catalog
export async function getBillingCatalog(user: BillingUser, _deps: NodeBillingDeps) {
  return getCurrentBillingCatalog(user);
}

export async function createCheckout(user: BillingUser, deps: NodeBillingDeps, body: any) {
  return createCurrentCheckout(user, deps, body);
}

// POST /api/studio/billing/checkout/reconcile
export async function reconcileCheckout(user: BillingUser, deps: NodeBillingDeps, body: any) {
  requireEffectsEnabled();
  const client = await (deps.getStripeClient ?? getTestStripe)();
  const expectedLivemode = deps.getStripeClient ? false : await expectedStripeLivemode(); // injected fake provider (tests) is always test-mode
  const result = await reconcileCheckoutSession(client, {
    userId: user.id,
    sessionId: String(body?.sessionId ?? ""),
    expectedLivemode,
  });
  return { reconcile: result };
}

// POST /api/studio/billing/checkout/reconcile-pending
export async function reconcilePendingCheckouts(user: BillingUser, deps: NodeBillingDeps) {
  requireEffectsEnabled();
  const client = await (deps.getStripeClient ?? getTestStripe)();
  const expectedLivemode = deps.getStripeClient ? false : await expectedStripeLivemode();
  return { recover: await recoverPendingPackCheckouts(client, { userId: user.id, expectedLivemode }) };
}

// POST /api/studio/billing/card-setup
export async function createCardSetup(user: BillingUser, deps: NodeBillingDeps, body: any) {
  await rejectSuspended(deps, user.id);
  const [prior] = await db
    .select({ id: studioBillingCheckoutIntents.id })
    .from(studioBillingCheckoutIntents)
    .where(and(eq(studioBillingCheckoutIntents.userId, user.id), eq(studioBillingCheckoutIntents.status, "completed")))
    .limit(1);
  if (!prior && !subscriptionAllowsAppUse(await getPlanState(user.id)))
    throw new BillingError("purchase_required", "カードの登録には有効なプランまたは購入履歴が必要です。", 402);
  const returnTo = typeof body?.returnTo === "string" ? body.returnTo : null;
  if (returnTo !== null && !/^\/(billing|account|explore|studio)(\/[A-Za-z0-9_-]+)?$/.test(returnTo))
    throw new BillingError("invalid_return_to", "戻り先が不正です。", 400);
  const client = await (deps.getStripeClient ?? getStripe)();
  const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
  const [cust] = await db
    .select()
    .from(studioBillingCustomers)
    .where(eq(studioBillingCustomers.userId, user.id))
    .limit(1);
  let customerId = cust?.stripeTestCustomerId ?? null;
  if (!customerId) {
    const email = (user as { email?: string }).email ?? null;
    const created = await client.customers.create(
      { ...(email ? { email } : {}), metadata: { userId: user.id } },
      { idempotencyKey: `studio-cust:${user.id}` },
    );
    customerId = created.id;
    await db
      .insert(studioBillingCustomers)
      .values({ userId: user.id, stripeTestCustomerId: customerId })
      .onConflictDoUpdate({
        target: studioBillingCustomers.userId,
        set: { stripeTestCustomerId: customerId, updatedAt: new Date() },
      });
  }

  const session = await client.checkout.sessions.create({
    mode: "setup",
    ui_mode: "embedded",
    currency: "usd",
    locale: "ja",
    customer: customerId,
    return_url: `${webUrl}${returnTo ?? "/billing"}?card=ready`,
    metadata: { userId: user.id, source: "card-setup" },
    // Managed Payments is account-default on this Stripe account and rejects setup mode;
    // disable per-session, matching the legacy billing endpoint's setup sessions.
    managed_payments: { enabled: false },
    // No fixed idempotency key: setup sessions are free and re-runnable (registering a
    // new card later must not collide with an earlier key). Matches the legacy endpoint.
  } as never);
  if (!session.client_secret)
    throw new BillingError("setup_unavailable", "カード登録ページを開始できませんでした。", 502);
  return {
    checkout: {
      id: session.id,
      url: session.url ?? null,
      clientSecret: session.client_secret,
      publishableKey: await getPublishableKey(),
    },
  };
}

// GET /api/studio/billing/subscription
export async function getSubscription(user: BillingUser, _deps: NodeBillingDeps) {
  return { subscription: await getPlanState(user.id) };
}

// POST /api/studio/billing/subscription/cancel
export async function cancelSubscription(user: BillingUser, deps: NodeBillingDeps) {
  requireEffectsEnabled();
  const [customer] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, user.id));
  if (!customer?.stripeSubscriptionId) throw new BillingError("no_subscription", "有効なプランがありません。", 404);
  const client = await (deps.getStripeClient ?? getTestStripe)();
  await client.subscriptions.update(customer.stripeSubscriptionId, { cancel_at_period_end: true });
  await db
    .update(studioBillingCustomers)
    .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
    .where(eq(studioBillingCustomers.userId, user.id));
  return {
    subscription: { planKey: customer.planKey, cancelAtPeriodEnd: true, activeUntil: customer.planCurrentPeriodEnd },
  };
}

// POST /api/studio/billing/workflow-checkout
// Workflow cash sales ended with the owner-approved yen/money-lane removal
// (2026-11-14). Thin 410 stub; historical order/receipt READS (getOrder,
// listWorkflowPurchases) stay live for processor record keeping.
export async function createWorkflowCheckout(_user: BillingUser, _deps: NodeBillingDeps, _body: any): Promise<never> {
  throw new BillingError("workflow_sales_removed", "Workflow sales have ended.", 410);
}

// GET /api/studio/billing/orders/:orderId
export async function getOrder(user: BillingUser, _deps: NodeBillingDeps, orderId: string) {
  if (!(await isMoneySchemaReady())) {
    throw new BillingError("money_schema_not_ready", "購入機能はまだ準備中です。", 409);
  }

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
}

// POST /api/studio/billing/purchases
// Credit-priced workflow purchases ended with the same owner-approved removal.
export async function purchaseWorkflowWithCredits(
  _user: BillingUser,
  _deps: NodeBillingDeps,
  _body: any,
): Promise<never> {
  throw new BillingError("workflow_sales_removed", "Workflow sales have ended.", 410);
}

// GET /api/studio/billing/purchases
export async function listWorkflowPurchases(user: BillingUser, _deps: NodeBillingDeps) {
  return { purchases: await listPurchases(user.id) };
}

// GET /api/studio/billing/creator/earnings
export async function getCreatorEarningsSummary(user: BillingUser, deps: NodeBillingDeps, log?: AppLogger) {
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
    } catch (e) {
      log?.warn({ err: e }, "creator connect status unavailable; using stored flags");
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
}

// GET /api/studio/billing/creator/impact
export async function getCreatorImpact(user: BillingUser, _deps: NodeBillingDeps) {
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
}

// POST /api/studio/billing/creator/connect
export async function createCreatorConnect(
  user: BillingUser,
  deps: NodeBillingDeps,
  log?: AppLogger,
  body?: { country?: unknown },
) {
  requireEffectsEnabled();
  await rejectSuspended(deps, user.id);
  const client = await (deps.getStripeClient ?? getStripe)();
  const expected = deps.getExpectedLivemode
    ? await deps.getExpectedLivemode()
    : deps.getStripeClient
      ? false
      : await expectedStripeLivemode();
  // Commit the intent BEFORE provider I/O. A DB rollback after provider success must
  // never erase the original attempt clock or its frozen creation parameters.
  await db.transaction(async (tx) => {
    await tx.insert(studioCreatorBalances).values({ creatorId: user.id }).onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(studioCreatorBalances)
      .where(eq(studioCreatorBalances.creatorId, user.id))
      .for("update");
    if (row?.stripeConnectAccountId) return;
    const prior: any = await tx.execute(
      sql`SELECT * FROM studio_creator_connect_intents WHERE creator_id=${user.id} AND livemode=${expected}`,
    );
    if (prior.length) return;
    const country = creatorCountry(body?.country);
    await tx.execute(
      sql`INSERT INTO studio_creator_connect_intents(creator_id,livemode,country,contact_email) VALUES(${user.id},${expected},${country},${user.email ?? ""}) ON CONFLICT DO NOTHING`,
    );
  });
  const existing = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(studioCreatorBalances)
      .where(eq(studioCreatorBalances.creatorId, user.id))
      .for("update");
    if (!row) throw new BillingError("creator_account_unavailable", "Recipient state unavailable", 503);
    if (row.stripeConnectAccountId) return row;
    const intents: any = await tx.execute(
      sql`SELECT * FROM studio_creator_connect_intents WHERE creator_id=${user.id} AND livemode=${expected} FOR UPDATE`,
    );
    const intent = intents[0];
    if (intent?.account_id) {
      await tx
        .update(studioCreatorBalances)
        .set({ stripeConnectAccountId: String(intent.account_id), updatedAt: new Date() })
        .where(eq(studioCreatorBalances.creatorId, user.id));
      return { ...row, stripeConnectAccountId: String(intent.account_id) };
    }

    if (!intent || Date.now() - new Date(intent.first_attempt_at).getTime() >= 23 * 60 * 60 * 1000)
      throw new BillingError(
        "connect_creation_unknown",
        "Account creation requires provider reconciliation; no new account was requested.",
        409,
      );
    const id = await (deps.createConnectRecipient ?? createConnectRecipientAccountV2)(
      user.id,
      intent.contact_email,
      creatorCountry(intent.country),
    );
    await tx
      .update(studioCreatorBalances)
      .set({ stripeConnectAccountId: id, updatedAt: new Date() })
      .where(eq(studioCreatorBalances.creatorId, user.id));
    await tx.execute(
      sql`UPDATE studio_creator_connect_intents SET account_id=${id} WHERE creator_id=${user.id} AND livemode=${expected}`,
    );
    return { ...row, stripeConnectAccountId: id };
  });
  const accountId = existing.stripeConnectAccountId!;
  const account = await client.accounts.retrieve(accountId);

  if (
    account.id !== accountId ||
    (typeof (account as any).livemode === "boolean" && (account as any).livemode !== expected) ||
    typeof account.details_submitted !== "boolean"
  )
    throw new BillingError("connect_account_mismatch", "Recipient state mismatch", 503);
  const detailsSubmitted = account.details_submitted;

  const webUrl = process.env.WEB_URL ?? "http://localhost:5173";
  // Fully onboarded accounts get Stripe-hosted account management (account_update);
  // everyone else resumes onboarding. Both land back on /account.
  const link = await client.accountLinks.create({
    account: accountId,
    type: detailsSubmitted ? "account_update" : "account_onboarding",
    refresh_url: `${webUrl}/account?connect=refresh`,
    return_url: `${webUrl}/account?connect=return`,
    ...(detailsSubmitted
      ? {}
      : { collection_options: { fields: "eventually_due" as const, future_requirements: "include" as const } }),
  });
  // EMB: embedded onboarding (Account Sessions + connect-js). The hosted AccountLink
  // stays as the fallback whenever an AccountSession cannot be created.
  let clientSecret: string | null = null;
  const embeddedMode = detailsSubmitted ? "management" : "onboarding";
  try {
    const accountSession = await client.accountSessions.create({
      account: accountId,
      components:
        embeddedMode === "management"
          ? {
              account_management: {
                enabled: true,
                features: { external_account_collection: true, disable_stripe_user_authentication: false },
              },
              notification_banner: {
                enabled: true,
                features: { external_account_collection: true, disable_stripe_user_authentication: false },
              },
              payouts: {
                enabled: true,
                features: {
                  instant_payouts: false,
                  standard_payouts: false,
                  edit_payout_schedule: false,
                  external_account_collection: true,
                  disable_stripe_user_authentication: false,
                },
              },
            }
          : {
              account_onboarding: {
                enabled: true,
                features: { external_account_collection: true, disable_stripe_user_authentication: false },
              },
            },
    });
    clientSecret = accountSession.client_secret ?? null;
  } catch (e) {
    log?.warn({ err: String(e) }, "connect account session unavailable; hosted link fallback");
  }

  return {
    connect: {
      accountId,
      onboardingUrl: link.url,
      clientSecret,
      embeddedMode,
      publishableKey: await getPublishableKey(),
    },
  };
}

// POST /api/studio/billing/admin/refunds
export async function processAdminRefundForUser(user: BillingUser, deps: NodeBillingDeps, body: any) {
  requireBillingAdmin(user);
  requireEffectsEnabled();
  const orderId = String(body?.orderId ?? "");
  if (!orderId) throw new BillingError("invalid_request", "orderId が必要です。", 400);
  const client = await (deps.getStripeClient ?? getTestStripe)();
  const r = await processAdminRefund(client, { orderId, adminUserId: user.id }, deps.revokeBuyerCopies);
  return r;
}

// GET /api/studio/billing/admin/refunds
export async function listRefundAttemptsAdmin(user: BillingUser, _deps: NodeBillingDeps) {
  requireBillingAdmin(user);
  return { refunds: await listRefundAttempts() };
}

// GET /api/studio/billing/history
export async function listCreditHistory(user: BillingUser, _deps: NodeBillingDeps | undefined, cursorRaw: unknown) {
  const rawCursor = cursorRaw;
  const cursor = decodeCursor(rawCursor);
  if (rawCursor && !cursor) {
    throw new BillingError("invalid_cursor", "ページ位置が不正です。", 400);
  }

  const rows = (await db
    .select({
      id: studioBillingLedger.id,
      idempotencyKey: studioBillingLedger.idempotencyKey,
      entryType: studioBillingLedger.entryType,
      amount: studioBillingLedger.amount,
      lot: studioBillingLedger.lot,
      createdAt: studioBillingLedger.createdAt,
    })
    .from(studioBillingLedger)
    .where(
      and(
        eq(studioBillingLedger.userId, user.id),
        // Zero-amount conversion claim markers are internal idempotency records, never
        // credit movement - same exclusion as the HTTP history endpoint.
        ne(studioBillingLedger.entryType, "conversion_reported"),
        cursor
          ? or(
              lt(studioBillingLedger.createdAt, cursor.t),
              and(eq(studioBillingLedger.createdAt, cursor.t), lt(studioBillingLedger.id, cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(studioBillingLedger.createdAt), desc(studioBillingLedger.id))
    .limit(RAW_PAGE)) as RawRow[];

  // Group adjacent rows sharing one idempotency base, newest first.
  const groups: { key: string; rows: RawRow[] }[] = [];
  for (const row of rows) {
    const key = groupKey(row);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, rows: [row] });
  }

  // A full page means more rows may follow, and the last group's remaining lot rows
  // could fall beyond the window; drop it so it arrives whole on the next page.
  let hasMore = rows.length === RAW_PAGE;
  if (hasMore && groups.length > 1) groups.pop();
  else if (hasMore) hasMore = false;
  const tailRows = groups.length ? groups[groups.length - 1].rows : [];
  const lastRow = tailRows[tailRows.length - 1];

  const events: CreditHistoryEvent[] = groups.map((g) => {
    const lots: Record<string, number> = {};
    let credits = 0;
    for (const r of g.rows) {
      credits += Number(r.amount);
      if (Number(r.amount) !== 0) lots[r.lot] = (lots[r.lot] ?? 0) + Number(r.amount);
    }

    return { id: g.key, occurredAt: g.rows[0].createdAt.toISOString(), type: g.rows[0].entryType, credits, lots };
  });
  // Attach the model label to generation events (debits and refunds) when the
  // underlying run is resolvable; other entry types never carry one.
  const genModels = await resolveGenerationModels(
    user.id,
    events.map((e) => e.id),
  );
  for (const e of events) {
    const genId = GEN_GROUP_KEY.exec(e.id)?.[1];
    const modelId = genId ? genModels.get(genId) : undefined;
    if (modelId) e.model = studioModel(modelId)?.label ?? modelId;
  }

  return { events, nextCursor: hasMore && lastRow ? encodeCursor(lastRow) : null };
}

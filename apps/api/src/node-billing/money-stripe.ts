// Real-money workflow checkout: Stripe adapter over the money-marketplace.ts core.
// User requirement 2026-11-04 18:30 (verified user message): workflow purchases use REAL
// MONEY, separate from generation credits. Effects stay OFF by default
// (STUDIO_BILLING_EFFECTS_ENABLED, shared with pack/plan checkout) and the route fails
// closed until cash pricing policy is confirmed (BILLING_POLICY.workflowCash*Confirmed).
// Staging = Stripe TEST mode only (hard guard in ./stripe.ts). The grant path stays CLOSED
// until purchased-version policy is confirmed.
// v7.1 (security review 2026-11-04): session lifetime tied to order lifetime; complete/paid
// sessions reconcile in place and never overwrite the binding; strict canonical
// metadata/mode/payment crosscheck BEFORE any write; negative payment state precedes grant;
// grant rechecks the durable reconcile reason + live moderation/suspension; one DTO for
// core (snake_case) and drizzle (camelCase) rows; pre-migration schema probe keeps DEV reads
// (blur gate, pack/plan webhooks) working while studio_money_* tables are absent.
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { and, eq, gt, inArray, isNull, sql as dsql } from "drizzle-orm";
import { db, sql } from "../db/index.js";
import { studioCreatorCashLedger, studioMoneyEntitlements, studioMoneyOrders, studioMoneyPaymentEvents, studioMoneyRefundAttempts } from "../db/node-billing-schema.js";
import { BILLING_POLICY } from "./catalog.js";
import { BillingError, WebhookPermanent, WebhookTransient } from "./errors.js";
import { applyMoneyEvent, createMoneyIntent } from "./money-marketplace.js";
import { MONEY_TABLES, evaluateMoneySchema, type MoneySchemaStatus } from "./money-schema-contract.js";
import type { WebhookOutcome } from "./webhook.js";

export const MONEY_SESSION_KIND = "workflow_cash";
// Order TTL and Stripe session expires_at are aligned. Stripe Checkout's minimum expiry is
// 30 minutes from creation; 45 keeps us safely above that floor (review finding 4).
const INTENT_TTL_MS = 45 * 60 * 1000;
type Log = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) => void;

// Facts the route needs from the backend-owned workflow row. priceJpy/name/version are
// OPTIONAL on the lookup contract: while the backend has no cash price column the route
// fails closed (workflow_price_unavailable), never inventing a price from priceCredits.
export type WorkflowCashFacts = {
  id: string; ownerId: string; visibility: string; status: string; sellerSuspended?: boolean;
  priceJpy?: number | null; name?: string | null; version?: number | null;
  // Publication seam (lead's immutable snapshot): set when facts came through
  // getMarketplaceListing; the money order records exactly what was purchased.
  listingId?: string | null; publishedVersion?: number | null; publishedFingerprint?: string | null;
};

// One DTO for both row shapes: drizzle selects are camelCase, money-marketplace.ts core
// returns raw postgres.js snake_case rows (review: DTO mismatch; the provider idempotency
// key still prevented a proven double charge, but the resume path was skipped on raw rows).
export type MoneyOrder = {
  id: string; buyerId: string; workflowId: string; sellerId: string;
  workflowVersion: number; priceMinor: number; currency: string; currencyExponent: number;
  priceBasisVersion: string; status: string; providerPaymentId: string | null;
  providerCheckoutSessionId: string | null; expiresAt: Date; createdAt: Date;
  listingId: string | null; publishedVersion: number | null; publishedFingerprint: string | null;
};
export function normalizeMoneyOrder(r: any): MoneyOrder {
  return {
    id: String(r.id), buyerId: String(r.buyerId ?? r.buyer_id), workflowId: String(r.workflowId ?? r.workflow_id),
    sellerId: String(r.sellerId ?? r.seller_id),
    workflowVersion: Number(r.workflowVersion ?? r.workflow_version),
    priceMinor: Number(r.priceMinor ?? r.price_minor),
    currency: String(r.currency), currencyExponent: Number(r.currencyExponent ?? r.currency_exponent),
    priceBasisVersion: String(r.priceBasisVersion ?? r.price_basis_version),
    status: String(r.status),
    providerPaymentId: (r.providerPaymentId ?? r.provider_payment_id) ?? null,
    providerCheckoutSessionId: (r.providerCheckoutSessionId ?? r.provider_checkout_session_id) ?? null,
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt : new Date(r.expiresAt ?? r.expires_at),
    createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt ?? r.created_at),
    listingId: (r.listingId ?? r.listing_id) ?? null,
    publishedVersion: (r.publishedVersion ?? r.published_version) ?? null,
    publishedFingerprint: (r.publishedFingerprint ?? r.published_fingerprint) ?? null,
  };
}

// ---- Pre-migration schema probe (lead finding 1) ----
// studio_money_* is applied by a REVIEWED additive migration, never automatically. Until
// then every read path (blur gate helper, webhook arms, catalog) must behave as "no cash
// data", never 42P01. Positive results cache forever (tables are never dropped); negative
// results cache 60s so applying the migration does not need a restart.
let schemaCache: { status: MoneySchemaStatus; checkedAt: number } | null = null;
// Tri-state FULL-contract probe (security v7.3): existence is not enough - every required
// column with its exact type AND every uniqueness/PK invariant from money-schema-contract.ts
// must hold. "ready" caches for the process lifetime (bound: any observed PG schema error
// 42P01/42703 in a money path invalidates immediately via invalidateMoneySchemaCache, so a
// post-ready regression fails closed on the next probe instead of repeating 500s);
// "absent"/"incompatible" cache 60s so a reviewed apply needs no restart.
export async function moneySchemaStatus(): Promise<MoneySchemaStatus> {
  if (schemaCache && (schemaCache.status === "ready" || Date.now() - schemaCache.checkedAt < 60_000)) {
    return schemaCache.status;
  }
  const tables = MONEY_TABLES;
  const [cols, cons] = await Promise.all([
    sql`select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = any(${tables as unknown as string[]})`,
    sql`select rel.relname as table_name, array_agg(att.attname) as cols
        from pg_constraint con
        join pg_class rel on rel.oid = con.conrelid
        join pg_namespace ns on ns.oid = rel.relnamespace
        join pg_attribute att on att.attrelid = rel.oid and att.attnum = any(con.conkey)
        where ns.nspname = 'public' and rel.relname = any(${tables as unknown as string[]}) and con.contype in ('p','u')
        group by rel.relname, con.conname`,
  ]);
  const status = evaluateMoneySchema(cols as any, cons as any);
  schemaCache = { status, checkedAt: Date.now() };
  return status;
}
export async function isMoneySchemaReady(): Promise<boolean> {
  return (await moneySchemaStatus()) === "ready";
}
export function invalidateMoneySchemaCache() { schemaCache = null; }
export function resetMoneySchemaProbeForTests() { invalidateMoneySchemaCache(); }

// Bounds the positive-cache lifetime: a dropped/altered money table AFTER a ready verdict
// fails once (truthful 500), invalidates, and every later call fail-closes on the probe.
// Walks the cause chain: drizzle wraps PG errors (code lives on .cause).
export function pgSchemaErrorCode(e: any): string | undefined {
  let cur: any = e;
  while (cur) { if (typeof cur.code === "string" && /^[0-9A-Z]{5}$/.test(cur.code)) return cur.code; cur = cur.cause; }
  return undefined;
}
export function noteMoneySchemaError(e: unknown): void {
  const code = pgSchemaErrorCode(e);
  if (code === "42P01" || code === "42703") invalidateMoneySchemaCache();
}

export function workflowCashPolicyConfirmed(): boolean {
  return BILLING_POLICY.workflowCashPriceUnitConfirmed && BILLING_POLICY.workflowCashCurrencyConfirmed;
}

// A checkout may open ONLY when the full purchase promise can be kept: price facts
// confirmed, the grant (purchased-version) policy confirmed, AND the applicable
// refund/revocation policy grounded (main 2026-11-05: readiness is not price+version
// alone). While any of these is closed a checkout could accept real money whose terms
// are unsettled - that must fail CLOSED at both the capability DTO and the route,
// independent of the effects flag.
export function workflowPurchaseReady(): boolean {
  return workflowCashPolicyConfirmed()
    && BILLING_POLICY.moneyPurchasedVersionPolicyConfirmed
    && BILLING_POLICY.moneyRefundRevocationPolicyConfirmed;
}

// Catalog capability DTO (server truth; UI renders disabled when false).
export function workflowCheckoutCapability() {
  const enabled = process.env.STUDIO_BILLING_EFFECTS_ENABLED === "true" && workflowPurchaseReady();
  return {
    workflowPurchasesEnabled: enabled,
    ...(enabled ? {} : { workflowPurchaseNote: "ワークフローの現金購入は、現在この環境では利用できません。" }),
  };
}

function priceBasisOf(f: WorkflowCashFacts, price: number): string {
  return `jpy_unit:v1@v${f.version}:${price}`;
}

const CORE_FAIL_TO_BILLING: Record<string, { code: string; message: string; status: number }> = {
  idempotency_binding_mismatch: { code: "checkout_binding_changed", message: "価格が変更されました。画面を更新して再度お試しください。", status: 409 },
  existing_purchase_or_intent: { code: "existing_purchase_or_intent", message: "このワークフローは購入済み、または購入手続きが進行中です。", status: 409 },
  invalid_money_intent: { code: "invalid_money_intent", message: "購入情報が不正です。", status: 500 },
  intent_not_reusable: { code: "intent_not_reusable", message: "購入手続きの有効期限が切れました。もう一度お試しください。", status: 409 },
};

async function createIntentStrict(userId: string, wf: WorkflowCashFacts, price: number, version: number, title: string, currency: string, basis: string): Promise<MoneyOrder> {
  // Strict key: the attempt ordinal makes an expired same-basis intent reusable-proof
  // (core refuses same-key reuse of non-pending rows) without weakening binding checks.
  const prior = await db.select({ id: studioMoneyOrders.id }).from(studioMoneyOrders)
    .where(and(eq(studioMoneyOrders.buyerId, userId), eq(studioMoneyOrders.workflowId, wf.id), eq(studioMoneyOrders.priceBasisVersion, basis)));
  const key = `wf_cash:${userId}:${wf.id}:${basis}:${prior.length}`;
  try {
    const row = await createMoneyIntent(sql, {
      buyer: userId, workflow: wf.id, seller: wf.ownerId, version, title,
      priceBasis: basis, amount: price, currency, exponent: 0,
      key, expiresAt: new Date(Date.now() + INTENT_TTL_MS),
      listingId: wf.listingId ?? null, publishedVersion: wf.publishedVersion ?? null,
      publishedFingerprint: wf.publishedFingerprint ?? null,
    });
    return normalizeMoneyOrder(row);
  } catch (e: any) {
    const mapped = CORE_FAIL_TO_BILLING[String(e?.message ?? "")];
    if (mapped) throw new BillingError(mapped.code, mapped.message, mapped.status);
    throw e;
  }
}

// Best-effort sync reconcile when a bound session is already paid but the webhook has not
// landed. Never overwrites the session binding; the webhook remains authoritative. The
// event id is deterministic (sync:<sessionId>) so repeat resumes do not double-apply.
async function reconcilePaidSessionOnce(sess: any, order: MoneyOrder): Promise<void> {
  const meta = sess.metadata ?? {};
  if (String(sess.mode) !== "payment" || meta.kind !== MONEY_SESSION_KIND || String(meta.orderId) !== order.id
      || String(meta.userId) !== order.buyerId || String(meta.workflowId) !== order.workflowId) return;
  const payment = sess.payment_intent ? String(sess.payment_intent) : null;
  if (!payment) return;
  const eventId = `sync:${sess.id}`;
  const [seen] = await db.select({ id: studioMoneyPaymentEvents.providerEventId }).from(studioMoneyPaymentEvents)
    .where(eq(studioMoneyPaymentEvents.providerEventId, eventId));
  if (seen) return;
  const digest = createHash("sha256").update(JSON.stringify(sess)).digest("hex");
  try {
    await applyMoneyEvent(sql, {
      id: eventId, order: order.id, payment, kind: "paid",
      amount: Number(sess.amount_total), currency: String(sess.currency ?? "").toUpperCase(),
      exponent: order.currencyExponent, digest, signatureVerified: true,
    });
  } catch { /* webhook delivery remains the authoritative path */ }
}

export async function beginWorkflowCheckout(
  client: Stripe,
  input: { userId: string; workflow: WorkflowCashFacts; webUrl: string },
): Promise<{ orderId: string; sessionId: string; url: string | null }> {
  const { userId, workflow: wf, webUrl } = input;
  // Policy gate BEFORE any external call or price derivation (fail closed, never invent).
  // Requires the FULL purchase promise (price facts + grant policy): a checkout that can
  // never grant must not accept payment (review 2026-11-05).
  if (!workflowPurchaseReady()) {
    throw new BillingError("workflow_cash_policy_unconfirmed", "ワークフローの現金購入は条件が未確定のため、購入はまだ有効化されていません。", 409);
  }
  if (!(await isMoneySchemaReady())) {
    throw new BillingError("money_schema_not_ready", "決済スキーマがまだ適用されていません。", 503);
  }
  try {
  // Finding 8: a fractional price is REFUSED, never silently floored.
  const price = Number(wf.priceJpy);
  if (!Number.isSafeInteger(price) || price <= 0) {
    throw new BillingError("workflow_price_unavailable", "このワークフローの現金価格が未設定です。", 409);
  }
  const version = Number(wf.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new BillingError("workflow_facts_unavailable", "ワークフローの版情報を確認できません。", 409);
  }
  const title = (wf.name ?? "").trim() || wf.id;
  const currency = BILLING_POLICY.workflowCashCurrency; // "JPY"; confirmed flag gates above
  const basis = priceBasisOf(wf, price);

  // Reuse a live pending order (timeout-safe retry). A changed price/version never silently
  // reuses the old order; a complete/expired/missing session is reconciled, never rebound.
  const [existingRaw] = await db.select().from(studioMoneyOrders).where(and(
    eq(studioMoneyOrders.buyerId, userId), eq(studioMoneyOrders.workflowId, wf.id),
    eq(studioMoneyOrders.status, "pending"), gt(studioMoneyOrders.expiresAt, new Date()),
  ));
  let order: MoneyOrder | null = existingRaw ? normalizeMoneyOrder(existingRaw) : null;
  if (order && (order.priceMinor !== price || order.workflowVersion !== version || order.priceBasisVersion !== basis || order.currency !== currency
    || (order.listingId ?? null) !== (wf.listingId ?? null)
    || (order.publishedFingerprint ?? null) !== (wf.publishedFingerprint ?? null)
    || (order.publishedVersion ?? null) !== (wf.publishedVersion ?? null))) {
    throw new BillingError("checkout_in_progress", "このワークフローの購入手続きが進行中です。数分待ってから再度お試しください。", 409);
  }

  if (order?.providerCheckoutSessionId) {
    let sess: any = null;
    try { sess = await client.checkout.sessions.retrieve(order.providerCheckoutSessionId); } catch { sess = null; }
    if (sess && sess.status === "open" && sess.url) {
      return { orderId: order.id, sessionId: sess.id, url: sess.url };
    }
    if (sess && sess.status === "complete" && sess.payment_status === "paid") {
      // Finding 3: paid but webhook not yet processed - reconcile in place, NEVER create a
      // second session or overwrite the binding.
      await reconcilePaidSessionOnce(sess, order);
      throw new BillingError("checkout_already_completed", "購入手続きは完了しています。反映まで少しお待ちください。", 409);
    }
    // Expired/missing/unpayable session: close the local order and take a strict new intent
    // (new attempt-ordinal key; the old order's binding stays untouched for audit).
    await db.update(studioMoneyOrders).set({ status: "expired", updatedAt: new Date() })
      .where(and(eq(studioMoneyOrders.id, order.id), eq(studioMoneyOrders.status, "pending")));
    order = await createIntentStrict(userId, wf, price, version, title, currency, basis);
  }

  if (!order) order = await createIntentStrict(userId, wf, price, version, title, currency, basis);

  // One session per order attempt, deterministic idempotency key (timeout retry dedupes at
  // Stripe). Session expiry is aligned to the order TTL (finding 4). Order/user/workflow
  // metadata is also set on the payment intent so charge.refunded / dispute events bind
  // canonically even before any paid event lands (finding 2).
  try {
    const sess = await client.checkout.sessions.create({
      mode: "payment",
      // This module is TEST-only by construction (getTestStripe refuses outside
      // NODE_ENV=development and never reads live secrets). The staging TEST account
      // has Managed Payments enabled by default; the documented per-session opt-out
      // keeps the staging purchase flow on ordinary test-mode checkout semantics.
      // https://docs.stripe.com/payments/managed-payments/update-checkout
      managed_payments: { enabled: false },
      line_items: [{
        price_data: { currency: currency.toLowerCase(), unit_amount: price, product_data: { name: title } },
        quantity: 1,
      }],
      expires_at: Math.floor(order.expiresAt.getTime() / 1000),
      // Return state: the buyer lands back on the shared workflow page, which reads the
      // order via GET /api/studio/billing/orders/:id and refreshes access. Never a blank
      // billing page with no purchase context.
      success_url: `${webUrl}/w/${wf.id}?workflow_checkout=success&order=${order.id}`,
      cancel_url: `${webUrl}/w/${wf.id}?workflow_checkout=cancel&order=${order.id}`,
      metadata: { kind: MONEY_SESSION_KIND, orderId: order.id, userId, workflowId: wf.id },
      payment_intent_data: { metadata: { kind: MONEY_SESSION_KIND, orderId: order.id, userId, workflowId: wf.id } },
    } as any, { idempotencyKey: `studio-money:${order.id}` });
    await db.update(studioMoneyOrders)
      .set({ providerCheckoutSessionId: sess.id, updatedAt: new Date() })
      .where(eq(studioMoneyOrders.id, order.id));
    return { orderId: order.id, sessionId: sess.id, url: sess.url ?? null };
  } catch (e: any) {
    // Deterministic rejection (invalid request can never succeed): expire the order so the
    // buyer is not blocked by a dead pending row. Timeout/5xx: keep pending for safe retry.
    if (e?.type === "StripeInvalidRequestError") {
      await db.update(studioMoneyOrders).set({ status: "expired", updatedAt: new Date() })
        .where(eq(studioMoneyOrders.id, order.id));
    }
    throw e;
  }
  } catch (e) { noteMoneySchemaError(e); throw e; }
}

// ---- Webhook arms (called from ./webhook.ts with the raw-body digest) ----

function requireDigest(digest: string | undefined): string {
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new WebhookPermanent("missing_event_digest", "イベントの digest を確認できません。");
  }
  return digest;
}

function mapCoreError(e: unknown): never {
  const msg = String((e as any)?.message ?? "");
  if (msg === "event_replay_mismatch" || msg === "unverified_or_invalid_event") {
    throw new WebhookPermanent(msg, "イベントの検証に失敗しました。");
  }
  throw e; // transient: 500 -> Stripe retries; exactly-once is the event row
}

const coreOutcome = (r: any): WebhookOutcome =>
  r?.result === "reconcile" ? { outcome: "processed", detail: `reconcile:${r.reason}` } : { outcome: "processed" };

// Returns null when the session is NOT money-owned (caller falls through to pack/plan path).
export async function tryMoneyCheckoutCompleted(
  client: Stripe, event: Stripe.Event, payloadSha256: string | undefined, log: Log,
  recheck?: GrantRecheck,
): Promise<WebhookOutcome | null> {
  const s = event.data.object as any;
  // Security v7.3: a money-CLAIMED session (metadata.kind) on a not-ready schema means the
  // schema regressed after checkouts existed. That is a TRANSIENT failure (500 -> Stripe
  // retries), never a fall-through into the pack/plan path (which would permanently skip a
  // money completion as unknown_checkout_session) and never a silent ACK.
  if (s?.metadata?.kind === MONEY_SESSION_KIND && !(await isMoneySchemaReady())) {
    throw new WebhookTransient("money_schema_not_ready", "決済スキーマがまだ適用されていません。");
  }
  // Pre-migration: money can never own a session (none can have been created). Fall through.
  if (!(await isMoneySchemaReady())) return null;
  let orderRaw: any = null;
  if (s?.metadata?.kind === MONEY_SESSION_KIND) {
    const orderId = String(s.metadata?.orderId ?? "");
    [orderRaw] = await db.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId));
    if (!orderRaw) throw new WebhookPermanent("unknown_money_order", "不明なワークフロー注文です。");
  } else {
    [orderRaw] = await db.select().from(studioMoneyOrders)
      .where(eq(studioMoneyOrders.providerCheckoutSessionId, String(s?.id ?? "")));
    if (!orderRaw) return null; // pack/plan session
  }
  const order = normalizeMoneyOrder(orderRaw);
  // Canonical server-retrieved state over payload (finding: payload is never trusted).
  const sess = await client.checkout.sessions.retrieve(String(s.id));
  if (sess.payment_status !== "paid") throw new WebhookPermanent("checkout_not_paid", "支払いが完了していません。");
  // STRICT canonical crosscheck BEFORE any write, including the null-binding heal
  // (finding 10-sharpened): kind/order/user/workflow/mode/payment all verified first.
  const meta = (sess as any).metadata ?? {};
  if (String((sess as any).mode) !== "payment" || meta.kind !== MONEY_SESSION_KIND
      || String(meta.orderId) !== order.id || String(meta.userId) !== order.buyerId
      || String(meta.workflowId) !== order.workflowId) {
    throw new WebhookPermanent("session_binding_mismatch", "セッションの紐付けが一致しません。");
  }
  if (order.providerCheckoutSessionId && order.providerCheckoutSessionId !== sess.id) {
    throw new WebhookPermanent("session_binding_mismatch", "セッションの紐付けが一致しません。");
  }
  const payment = (sess as any).payment_intent ? String((sess as any).payment_intent) : null;
  if (!payment) throw new WebhookPermanent("missing_payment_intent", "支払いIDを確認できません。");
  if (!order.providerCheckoutSessionId) {
    await db.update(studioMoneyOrders).set({ providerCheckoutSessionId: sess.id, updatedAt: new Date() })
      .where(and(eq(studioMoneyOrders.id, order.id), isNull(studioMoneyOrders.providerCheckoutSessionId)));
  }
  try {
    const res = await applyMoneyEvent(sql, {
      id: event.id, order: order.id, payment, kind: "paid",
      amount: Number(sess.amount_total), currency: String(sess.currency ?? "").toUpperCase(),
      exponent: order.currencyExponent, digest: requireDigest(payloadSha256), signatureVerified: true,
    });
    // Fulfillment wiring: when the ONLY hold on this paid order was the purchased-version
    // policy hold AND that policy is now confirmed, grant immediately in the same webhook
    // handling. grantMoneyEntitlement re-verifies every fact inside its own transaction
    // (paid event reason, negative payment states, live moderation/suspension) and accrues
    // the creator's exact 80% cash share in the same transaction - paid money can never
    // sit granted-less once the policy is on. A grant hold (workflow state changed etc.)
    // leaves the order in paid_reconcile for review, never a silent entitlement.
    if (res?.result === "reconcile" && res.reason === "purchased_version_policy_unresolved"
        && BILLING_POLICY.moneyPurchasedVersionPolicyConfirmed && recheck) {
      try {
        await grantMoneyEntitlement(order.id, recheck);
        return { outcome: "processed", detail: "granted" };
      } catch (e: any) {
        log("warn", { err: String(e), orderId: order.id }, "money grant held after paid event");
        return { outcome: "processed", detail: `grant_held:${e?.code ?? "unknown"}` };
      }
    }
    return coreOutcome(res);
  } catch (e) { noteMoneySchemaError(e); mapCoreError(e); }
}

// charge.refunded / charge.dispute.created for money orders (finding 2): binds via the
// CANONICAL payment intent's metadata (set at session creation), so a refund/dispute that
// arrives BEFORE the paid event still lands on the right order and the core records the
// negative payment state first - a later paid event then reconciles terminally, never grants.
// Management-view visibility for webhook-applied refunds: a fully-grounded full refund
// from any door (Stripe dashboard included) upserts the durable attempt row, so the
// admin list is never blind and a crash-stale merchant_succeeded row is re-driven by the
// next admin/webhook pass. createdBy is the literal marker "webhook:stripe".
export async function recordWebhookRefundAttempt(orderId: string, providerRefundId: string | null, status: "completed" | "merchant_succeeded"): Promise<void> {
  const [ins] = await db.insert(studioMoneyRefundAttempts).values({
    orderId, providerRefundId, idempotencyKey: `webhook:${orderId}`, status, createdBy: "webhook:stripe",
  }).onConflictDoNothing({ target: studioMoneyRefundAttempts.orderId }).returning();
  if (!ins) {
    // Advance only: never downgrade a completed row back to merchant_succeeded.
    await db.update(studioMoneyRefundAttempts).set({
      status, providerRefundId: providerRefundId ?? undefined, updatedAt: new Date(),
    }).where(and(eq(studioMoneyRefundAttempts.orderId, orderId), status === "merchant_succeeded" ? eq(studioMoneyRefundAttempts.status, "pending_unknown") : eq(studioMoneyRefundAttempts.orderId, orderId)));
  }
}

export async function onMoneyRefundOrDispute(
  client: Stripe, event: Stripe.Event, payloadSha256: string | undefined, log: Log,
  copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>,
): Promise<WebhookOutcome> {
  const obj = event.data.object as any;
  const kind = event.type === "charge.refunded" ? "refunded" : "disputed";
  const paymentId = String(obj?.payment_intent ?? "");
  if (!paymentId) return { outcome: "processed" };
  // Canonical PI retrieve needs no local schema, so ownership is decidable even pre-migration.
  const pi: any = await (client.paymentIntents as any).retrieve(paymentId);
  const meta = pi?.metadata ?? {};
  // Money-CLAIMED + not-ready schema: transient 500 (Stripe retries) - a money-owned
  // refund/dispute must never be ACKed and lost (security v7.3).
  if (meta.kind === MONEY_SESSION_KIND && meta.orderId && !(await isMoneySchemaReady())) {
    throw new WebhookTransient("money_schema_not_ready", "決済スキーマがまだ適用されていません。");
  }
  if (!(await isMoneySchemaReady())) return { outcome: "processed" };
  let orderRaw: any = null;
  if (meta.kind === MONEY_SESSION_KIND && meta.orderId) {
    [orderRaw] = await db.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, String(meta.orderId)));
    if (!orderRaw) throw new WebhookPermanent("unknown_money_order", "不明なワークフロー注文です。");
  } else {
    [orderRaw] = await db.select().from(studioMoneyOrders)
      .where(eq(studioMoneyOrders.providerPaymentId, paymentId));
    if (!orderRaw) return { outcome: "processed" }; // not a money order (pack/plan etc.)
  }
  const order = normalizeMoneyOrder(orderRaw);
  // Strict crosscheck BEFORE any write.
  if (meta.kind === MONEY_SESSION_KIND
      && (String(meta.userId) !== order.buyerId || String(meta.workflowId) !== order.workflowId)) {
    throw new WebhookPermanent("payment_binding_mismatch", "支払いの紐付けが一致しません。");
  }
  if (order.providerPaymentId && order.providerPaymentId !== paymentId) {
    throw new WebhookPermanent("payment_binding_mismatch", "支払いの紐付けが一致しません。");
  }
  const amount = Number(kind === "refunded" ? (obj.amount_refunded ?? obj.amount) : obj.amount);
  try {
    const res = await applyMoneyEvent(sql, {
      id: event.id, order: order.id, payment: paymentId, kind,
      amount, currency: String(obj.currency ?? order.currency).toUpperCase(),
      exponent: order.currencyExponent, digest: requireDigest(payloadSha256), signatureVerified: true,
    });
    // Owner refund policy (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G): a refund
    // debits the seller and revokes buyer access. Applied here ONLY for a FULLY-grounded
    // FULL refund: signed event, canonical payment identity already crosschecked above,
    // refunded total == order price (a PARTIAL refund fails the core money_mismatch check
    // and never reaches here), order was paid. The applier is idempotent and races the
    // admin route safely (same advisory locks; first writer wins). Disputes stay
    // review-only: their access/balance semantics are NOT owner-settled.
    if (kind === "refunded" && res?.result === "reconcile" && res.reason === "access_policy_unresolved"
        && amount === order.priceMinor) {
      try {
        const fx = await applyRefundLocalEffects(order.id, null, copyRevoker);
        await recordWebhookRefundAttempt(order.id, null, "completed");
        return { outcome: "processed", detail: `refund_applied:debit_${fx.sellerDebitedTenths}t:revoked_${fx.accessRevoked}:copies_${fx.copiesRevoked ?? "unwired"}` };
      } catch (e: any) {
        // Merchant refunded but local effects failed: record merchant_succeeded so the
        // management view is NOT blind and the admin route replay re-drives effects.
        try { await recordWebhookRefundAttempt(order.id, null, "merchant_succeeded"); } catch { /* best effort */ }
        log("warn", { err: String(e), orderId: order.id }, "money refund effects held after refund event");
        return { outcome: "processed", detail: `refund_effects_held:${e?.code ?? "unknown"}` };
      }
    }
    return coreOutcome(res);
  } catch (e) { noteMoneySchemaError(e); mapCoreError(e); }
}

// Idempotent local effects of a merchant-SUCCEEDED full refund. Safe to re-run: order
// flip is conditional, entitlement delete is a delete, cash-ledger refund mark is
// conditional. Never double-debits: the debit is the row mark, not an appended delta.
// Must be called inside a transaction that already locks the order FOR UPDATE.
async function applyRefundLocalEffectsTx(tx: any, o: MoneyOrder, providerRefundId: string | null): Promise<{ sellerDebitedTenths: number; accessRevoked: boolean }> {
  if (o.status !== "paid" && o.status !== "paid_reconcile" && o.status !== "refunded") {
    throw new BillingError("refund_not_refundable", "この注文は返金できる状態ではありません。", 409);
  }
  // Status may ALREADY be refunded (the signed webhook's negative-state marker flips it
  // first). Every effect below is independently idempotent, so the applier still runs:
  // Buyer loses access (owner policy). Delete is naturally idempotent.
  const revoked = await tx.delete(studioMoneyEntitlements).where(eq(studioMoneyEntitlements.orderId, o.id)).returning({ id: studioMoneyEntitlements.id });
  // Seller balance debit: mark the exact accrual row refunded (held/withdrawable/total
  // sums all exclude refunded rows). Exact creator share in tenths of a yen, no rounding.
  const marked = await tx.update(studioCreatorCashLedger).set({ refundedAt: new Date() })
    .where(and(eq(studioCreatorCashLedger.orderId, o.id), isNull(studioCreatorCashLedger.refundedAt)))
    .returning({ creatorTenths: studioCreatorCashLedger.creatorTenths });
  if (o.status !== "refunded") {
    await tx.update(studioMoneyOrders).set({ status: "refunded", updatedAt: new Date() })
      .where(eq(studioMoneyOrders.id, o.id));
  }
  return { sellerDebitedTenths: marked.length ? Number(marked[0].creatorTenths) : 0, accessRevoked: revoked.length > 0 };
}

// Shared by the admin route (after merchant success) and the signed webhook's
// fully-grounded full-refund path. Locks in the established order: advisory(buyer:
// workflow) -> order FOR UPDATE (matches applyMoneyEvent / grantMoneyEntitlement).
// copyRevoker (optional, lead-lane seam, lead v3 contract): (tx, buyerId, workflowId)
// suspends copies the buyer already imported from this workflow. It runs INSIDE this
// transaction (tx threaded) so revocation is atomic with the debit/flip - never a
// separate connection (non-atomic, lock-order hazard). Lead helper contract: tx-only
// UPDATEs on the buyer's entitlement workflow copies (suspend; no byte deletes), plus
// staling copiedViaWorkflowId asset rows; it must never take order or payment advisory
// locks (deadlock risk against the ordering above). Unwired => copiesRevoked null
// (unknown), never claimed.
export async function applyRefundLocalEffects(orderId: string, providerRefundId: string | null, copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>): Promise<{ sellerDebitedTenths: number; accessRevoked: boolean; copiesRevoked: number | null; already: boolean }> {
  return db.transaction(async (tx) => {
    try {
      const [pre] = await tx.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId));
      if (!pre) throw new BillingError("order_not_found", "注文が見つかりません。", 404);
      await tx.execute(dsql`select pg_advisory_xact_lock(hashtextextended(${pre.buyerId + ":" + pre.workflowId}, 0))`);
      const [row] = await tx.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId)).for("update");
      const o = normalizeMoneyOrder(row);
      const r = await applyRefundLocalEffectsTx(tx, o, providerRefundId);
      const copiesRevoked = copyRevoker ? await copyRevoker(tx, o.buyerId, o.workflowId) : null;
      return { ...r, copiesRevoked, already: false };
    } catch (e) { noteMoneySchemaError(e); throw e; }
  });
}

// ---- Grant path (CLOSED until purchased-version policy is confirmed) ----
// Finding 1: status alone is not grantable. The durable reconcile reason must be exactly
// the policy hold (never late_payment / workflow_unavailable / negative state), no
// refund/dispute event may exist for the bound payment, and live moderation + suspension
// are rechecked inside the grant transaction. The entitlement insert is
// unique-per-(buyer, workflow) so it can never double.
export type GrantRecheck = {
  lookupWorkflow: (workflowId: string) => Promise<WorkflowCashFacts | null>;
  isUserSuspended: (userId: string) => Promise<boolean>;
};
export async function grantMoneyEntitlement(orderId: string, recheck: GrantRecheck): Promise<{ granted: boolean; alreadyGranted?: boolean }> {
  if (!BILLING_POLICY.moneyPurchasedVersionPolicyConfirmed) {
    throw new BillingError("purchased_version_policy_unconfirmed", "購入版ポリシーが未確定のため付与できません。", 409);
  }
  if (typeof recheck?.lookupWorkflow !== "function" || typeof recheck?.isUserSuspended !== "function") {
    throw new BillingError("grant_recheck_unwired", "付与前の再確認が未接続です。", 500);
  }
  return db.transaction(async (tx) => {
    try {
    // Unlocked read ONLY to learn the lock keys; the authoritative row is the FOR UPDATE
    // re-read after the advisory locks.
    const [pre] = await tx.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId));
    if (!pre) throw new BillingError("order_not_found", "注文が見つかりません。", 404);
    // Shared lock ordering with applyMoneyEvent (v7.1 review): advisory(buyer:workflow) ->
    // FOR UPDATE -> advisory(payment). A refund/dispute that serialized BEFORE this grant is
    // always visible to the negative-state check below; one that serializes after lands as
    // the explicit refund-after-grant policy gap (access retained, owner decision pending).
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtextextended(${pre.buyerId + ":" + pre.workflowId}, 0))`);
    const [o] = await tx.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId)).for("update");
    if (!o) throw new BillingError("order_not_found", "注文が見つかりません。", 404);
    if (o.status === "paid") return { granted: false, alreadyGranted: true };
    if (o.status !== "paid_reconcile") throw new BillingError("order_not_paid", "支払いが確定していない注文です。", 409);
    const [paidEvt] = await tx.select({ reason: studioMoneyPaymentEvents.reconciliationReason })
      .from(studioMoneyPaymentEvents)
      .where(and(eq(studioMoneyPaymentEvents.orderId, o.id), eq(studioMoneyPaymentEvents.eventType, "paid")))
      .orderBy(studioMoneyPaymentEvents.createdAt).limit(1);
    if (paidEvt?.reason !== "purchased_version_policy_unresolved") {
      throw new BillingError("order_not_grantable", "この注文は付与の対象ではありません（決済時の状態が確認必要です）。", 409);
    }
    if (o.providerPaymentId) {
      // Serialize against in-flight negative events for this payment before reading them.
      await tx.execute(dsql`select pg_advisory_xact_lock(hashtextextended(${o.providerPaymentId}, 1))`);
      // No negative payment state may exist for the bound payment (refund/dispute events,
      // including ones that arrived before the paid event - finding 2).
      const negStates = await tx.select({ id: studioMoneyPaymentEvents.providerEventId })
        .from(studioMoneyPaymentEvents)
        .where(and(eq(studioMoneyPaymentEvents.providerPaymentId, o.providerPaymentId),
                   inArray(studioMoneyPaymentEvents.eventType, ["refunded", "disputed"])));
      if (negStates.length) {
        throw new BillingError("order_not_grantable", "返金・異議のある注文は付与できません。", 409);
      }
    }
    // Live moderation + suspension recheck (same facts the checkout gate used).
    const wf = await recheck.lookupWorkflow(o.workflowId);
    if (!wf || wf.ownerId !== o.sellerId || wf.visibility !== "public" || wf.status !== "active" || wf.sellerSuspended) {
      throw new BillingError("order_not_grantable", "ワークフローの状態が変わったため付与できません。", 409);
    }
    if (await recheck.isUserSuspended(o.buyerId) || await recheck.isUserSuspended(o.sellerId)) {
      throw new BillingError("order_not_grantable", "アカウント停止中のため付与できません。", 409);
    }
    await tx.insert(studioMoneyEntitlements).values({
      buyerId: o.buyerId, workflowId: o.workflowId, orderId: o.id, workflowVersion: o.workflowVersion,
    }).onConflictDoNothing({ target: [studioMoneyEntitlements.buyerId, studioMoneyEntitlements.workflowId] });
    // Creator cash accrual (owner-settled 80/20, separate from credit balances), exact
    // tenths of a yen: gross*8 creator / gross*2 operator. No rounding decision is made
    // here (payout rounding/minimum unset; payouts stay disabled on staging). UNIQUE
    // order_id makes the accrual exactly-once per order, inside the grant transaction.
    await tx.insert(studioCreatorCashLedger).values({
      creatorId: o.sellerId, orderId: o.id, workflowId: o.workflowId,
      grossMinor: o.priceMinor, creatorTenths: o.priceMinor * 8, operatorTenths: o.priceMinor * 2,
      currency: o.currency,
    }).onConflictDoNothing({ target: studioCreatorCashLedger.orderId });
    await tx.update(studioMoneyOrders).set({ status: "paid", updatedAt: new Date() })
      .where(eq(studioMoneyOrders.id, o.id));
    return { granted: true };
    } catch (e) { noteMoneySchemaError(e); throw e; }
  });
}

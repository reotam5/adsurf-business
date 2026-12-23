// Money-lane Stripe adapter over the money-marketplace.ts core. The workflow cash SALE
// lane was removed 2026-11-14 (owner-approved yen/money cleanup); what remains is the
// schema probe, refund/dispute application for historical orders, and refund-attempt
// recording (processor record keeping).
// User requirement 2026-11-04 18:30 (verified user message): workflow purchases use REAL
// MONEY, separate from generation credits. Effects stay OFF by default
// (STUDIO_BILLING_EFFECTS_ENABLED, shared with pack/plan checkout) and the route fails
// ended 2026-11-14 (owner: no real customers; sales 410). Refund/dispute recording and
// the admin refund execution for historical orders remain.
// v7.1 (security review 2026-11-04): session lifetime tied to order lifetime; complete/paid
// sessions reconcile in place and never overwrite the binding; strict canonical
// metadata/mode/payment crosscheck BEFORE any write; negative payment state precedes grant;
// grant rechecks the durable reconcile reason + live moderation/suspension; one DTO for
// core (snake_case) and drizzle (camelCase) rows; pre-migration schema probe keeps DEV reads
// (blur gate, pack/plan webhooks) working while studio_money_* tables are absent.
import type Stripe from "stripe";
import { and, eq, isNull, sql as dsql } from "drizzle-orm";
import { db, sql } from "../db/index.js";
import {
  studioCreatorCashLedger,
  studioMoneyEntitlements,
  studioMoneyOrders,
  studioMoneyRefundAttempts,
} from "../db/node-billing-schema.js";
import { BillingError, WebhookPermanent, WebhookTransient } from "./errors.js";
import { applyMoneyEvent } from "./money-marketplace.js";
import { MONEY_TABLES, evaluateMoneySchema, type MoneySchemaStatus } from "./money-schema-contract.js";
import type { WebhookOutcome } from "./webhook.js";

export const MONEY_SESSION_KIND = "workflow_cash";

type Log = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) => void;

// One DTO for both row shapes: drizzle selects are camelCase, money-marketplace.ts core
// returns raw postgres.js snake_case rows (review: DTO mismatch; the provider idempotency
// key still prevented a proven double charge, but the resume path was skipped on raw rows).
export type MoneyOrder = {
  id: string;
  buyerId: string;
  workflowId: string;
  sellerId: string;
  workflowVersion: number;
  priceMinor: number;
  currency: string;
  currencyExponent: number;
  priceBasisVersion: string;
  status: string;
  providerPaymentId: string | null;
  providerCheckoutSessionId: string | null;
  expiresAt: Date;
  createdAt: Date;
  listingId: string | null;
  publishedVersion: number | null;
  publishedFingerprint: string | null;
};

export function normalizeMoneyOrder(r: any): MoneyOrder {
  return {
    id: String(r.id),
    buyerId: String(r.buyerId ?? r.buyer_id),
    workflowId: String(r.workflowId ?? r.workflow_id),
    sellerId: String(r.sellerId ?? r.seller_id),
    workflowVersion: Number(r.workflowVersion ?? r.workflow_version),
    priceMinor: Number(r.priceMinor ?? r.price_minor),
    currency: String(r.currency),
    currencyExponent: Number(r.currencyExponent ?? r.currency_exponent),
    priceBasisVersion: String(r.priceBasisVersion ?? r.price_basis_version),
    status: String(r.status),
    providerPaymentId: r.providerPaymentId ?? r.provider_payment_id ?? null,
    providerCheckoutSessionId: r.providerCheckoutSessionId ?? r.provider_checkout_session_id ?? null,
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt : new Date(r.expiresAt ?? r.expires_at),
    createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt ?? r.created_at),
    listingId: r.listingId ?? r.listing_id ?? null,
    publishedVersion: r.publishedVersion ?? r.published_version ?? null,
    publishedFingerprint: r.publishedFingerprint ?? r.published_fingerprint ?? null,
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

export function invalidateMoneySchemaCache() {
  schemaCache = null;
}

export function resetMoneySchemaProbeForTests() {
  invalidateMoneySchemaCache();
}

// Bounds the positive-cache lifetime: a dropped/altered money table AFTER a ready verdict
// fails once (truthful 500), invalidates, and every later call fail-closes on the probe.
// Walks the cause chain: drizzle wraps PG errors (code lives on .cause).
export function pgSchemaErrorCode(e: any): string | undefined {
  let cur: any = e;
  while (cur) {
    if (typeof cur.code === "string" && /^[0-9A-Z]{5}$/.test(cur.code)) return cur.code;
    cur = cur.cause;
  }

  return undefined;
}

export function noteMoneySchemaError(e: unknown): void {
  const code = pgSchemaErrorCode(e);
  if (code === "42P01" || code === "42703") invalidateMoneySchemaCache();
}

// Catalog capability DTO (server truth; UI renders disabled when false).
export function workflowCheckoutCapability() {
  return {
    workflowPurchasesEnabled: false,
    workflowPurchaseNote: "ワークフローの販売は終了しました。",
  };
}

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

// next admin/webhook pass. createdBy is the literal marker "webhook:stripe".
export async function recordWebhookRefundAttempt(
  orderId: string,
  providerRefundId: string | null,
  status: "completed" | "merchant_succeeded",
): Promise<void> {
  const [ins] = await db
    .insert(studioMoneyRefundAttempts)
    .values({
      orderId,
      providerRefundId,
      idempotencyKey: `webhook:${orderId}`,
      status,
      createdBy: "webhook:stripe",
    })
    .onConflictDoNothing({ target: studioMoneyRefundAttempts.orderId })
    .returning();
  if (!ins) {
    // Advance only: never downgrade a completed row back to merchant_succeeded.
    await db
      .update(studioMoneyRefundAttempts)
      .set({
        status,
        providerRefundId: providerRefundId ?? undefined,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(studioMoneyRefundAttempts.orderId, orderId),
          status === "merchant_succeeded"
            ? eq(studioMoneyRefundAttempts.status, "pending_unknown")
            : eq(studioMoneyRefundAttempts.orderId, orderId),
        ),
      );
  }
}

export async function onMoneyRefundOrDispute(
  client: Stripe,
  event: Stripe.Event,
  payloadSha256: string | undefined,
  log: Log,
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
    [orderRaw] = await db
      .select()
      .from(studioMoneyOrders)
      .where(eq(studioMoneyOrders.id, String(meta.orderId)));
    if (!orderRaw) throw new WebhookPermanent("unknown_money_order", "不明なワークフロー注文です。");
  } else {
    [orderRaw] = await db.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.providerPaymentId, paymentId));
    if (!orderRaw) return { outcome: "processed" }; // not a money order (pack/plan etc.)
  }

  const order = normalizeMoneyOrder(orderRaw);
  // Strict crosscheck BEFORE any write.
  if (
    meta.kind === MONEY_SESSION_KIND &&
    (String(meta.userId) !== order.buyerId || String(meta.workflowId) !== order.workflowId)
  ) {
    throw new WebhookPermanent("payment_binding_mismatch", "支払いの紐付けが一致しません。");
  }

  if (order.providerPaymentId && order.providerPaymentId !== paymentId) {
    throw new WebhookPermanent("payment_binding_mismatch", "支払いの紐付けが一致しません。");
  }

  const amount = Number(kind === "refunded" ? (obj.amount_refunded ?? obj.amount) : obj.amount);
  try {
    const res = await applyMoneyEvent(sql, {
      id: event.id,
      order: order.id,
      payment: paymentId,
      kind,
      amount,
      currency: String(obj.currency ?? order.currency).toUpperCase(),
      exponent: order.currencyExponent,
      digest: requireDigest(payloadSha256),
      signatureVerified: true,
    });
    // Owner refund policy (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G): a refund
    // debits the seller and revokes buyer access. Applied here ONLY for a FULLY-grounded
    // FULL refund: signed event, canonical payment identity already crosschecked above,
    // refunded total == order price (a PARTIAL refund fails the core money_mismatch check
    // and never reaches here), order was paid. The applier is idempotent and races the
    // admin route safely (same advisory locks; first writer wins). Disputes stay
    // review-only: their access/balance semantics are NOT owner-settled.
    if (
      kind === "refunded" &&
      res?.result === "reconcile" &&
      res.reason === "access_policy_unresolved" &&
      amount === order.priceMinor
    ) {
      try {
        const fx = await applyRefundLocalEffects(order.id, null, copyRevoker);
        await recordWebhookRefundAttempt(order.id, null, "completed");
        return {
          outcome: "processed",
          detail: `refund_applied:debit_${fx.sellerDebitedTenths}t:revoked_${fx.accessRevoked}:copies_${fx.copiesRevoked ?? "unwired"}`,
        };
      } catch (e: any) {
        // Merchant refunded but local effects failed: record merchant_succeeded so the
        // management view is NOT blind and the admin route replay re-drives effects.
        try {
          await recordWebhookRefundAttempt(order.id, null, "merchant_succeeded");
        } catch {
          /* best effort */
        }

        log("warn", { err: String(e), orderId: order.id }, "money refund effects held after refund event");
        return { outcome: "processed", detail: `refund_effects_held:${e?.code ?? "unknown"}` };
      }
    }

    return res?.result === "reconcile"
      ? { outcome: "processed", detail: `reconcile:${res.reason}` }
      : { outcome: "processed" };
  } catch (e) {
    noteMoneySchemaError(e);
    mapCoreError(e);
  }
}

// Idempotent local effects of a merchant-SUCCEEDED full refund. Safe to re-run: order
// flip is conditional, entitlement delete is a delete, cash-ledger refund mark is
// conditional. Never double-debits: the debit is the row mark, not an appended delta.
// Must be called inside a transaction that already locks the order FOR UPDATE.
async function applyRefundLocalEffectsTx(
  tx: any,
  o: MoneyOrder,
  providerRefundId: string | null,
): Promise<{ sellerDebitedTenths: number; accessRevoked: boolean }> {
  if (o.status !== "paid" && o.status !== "paid_reconcile" && o.status !== "refunded") {
    throw new BillingError("refund_not_refundable", "この注文は返金できる状態ではありません。", 409);
  }

  // Status may ALREADY be refunded (the signed webhook's negative-state marker flips it
  // first). Every effect below is independently idempotent, so the applier still runs:
  // Buyer loses access (owner policy). Delete is naturally idempotent.
  const revoked = await tx
    .delete(studioMoneyEntitlements)
    .where(eq(studioMoneyEntitlements.orderId, o.id))
    .returning({ id: studioMoneyEntitlements.id });
  // Seller balance debit: mark the exact accrual row refunded (held/withdrawable/total
  // sums all exclude refunded rows). Exact creator share in tenths of a yen, no rounding.
  const marked = await tx
    .update(studioCreatorCashLedger)
    .set({ refundedAt: new Date() })
    .where(and(eq(studioCreatorCashLedger.orderId, o.id), isNull(studioCreatorCashLedger.refundedAt)))
    .returning({ creatorTenths: studioCreatorCashLedger.creatorTenths });
  if (o.status !== "refunded") {
    await tx
      .update(studioMoneyOrders)
      .set({ status: "refunded", updatedAt: new Date() })
      .where(eq(studioMoneyOrders.id, o.id));
  }

  return {
    sellerDebitedTenths: marked.length ? Number(marked[0].creatorTenths) : 0,
    accessRevoked: revoked.length > 0,
  };
}

// Shared by the admin route (after merchant success) and the signed webhook's
// fully-grounded full-refund path. Locks in the established order: advisory(buyer:
// workflow) -> order FOR UPDATE (matches applyMoneyEvent).
// copyRevoker (optional, lead-lane seam, lead v3 contract): (tx, buyerId, workflowId)
// suspends copies the buyer already imported from this workflow. It runs INSIDE this
// transaction (tx threaded) so revocation is atomic with the debit/flip - never a
// separate connection (non-atomic, lock-order hazard). Lead helper contract: tx-only
// UPDATEs on the buyer's entitlement workflow copies (suspend; no byte deletes), plus
// staling copiedViaWorkflowId asset rows; it must never take order or payment advisory
// locks (deadlock risk against the ordering above). Unwired => copiesRevoked null
// (unknown), never claimed.
export async function applyRefundLocalEffects(
  orderId: string,
  providerRefundId: string | null,
  copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>,
): Promise<{ sellerDebitedTenths: number; accessRevoked: boolean; copiesRevoked: number | null; already: boolean }> {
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
    } catch (e) {
      noteMoneySchemaError(e);
      throw e;
    }
  });
}

// ---- Grant path (CLOSED until purchased-version policy is confirmed) ----
// Finding 1: status alone is not grantable. The durable reconcile reason must be exactly
// the policy hold (never late_payment / workflow_unavailable / negative state), no
// refund/dispute event may exist for the bound payment, and live moderation + suspension
// are rechecked inside the grant transaction. The entitlement insert is
// unique-per-(buyer, workflow) so it can never double.

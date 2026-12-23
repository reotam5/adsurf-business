// Owner-processed FULL refunds for cash workflow purchases (management view).
// Policy grounding (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G, 2026-11-05,
// verbatim): "I decide the refund in management view. Don't let sellers cash out until
// 2 weeks and 1 week is the refund window. If I process the refund, it takes money from
// the seller's balance and buyer loses access."
//   - Owner decides: admin-only route. No automatic refund policy.
//   - 1-week refund window: orders older than 7 days are not refundable.
//   - Full refunds only: this module never applies partial-refund semantics (main
//     2026-11-05). Partial merchant evidence is recorded for review, never auto-applied.
//   - Execution: debit the seller's exact creator share + revoke the buyer's entitlement,
//     ONLY after a merchant refund is grounded as OUR FULL refund (status succeeded AND
//     amount == exact order price AND currency match AND payment identity match; for
//     reconcile paths, succeeded refunds must sum to exactly the order total).
// Crash/race safety (main 2026-11-05): durable intent row FIRST; the Stripe idempotency
// key is STORED on the attempt row - an unknown-outcome retry reuses it verbatim
// (collapses at Stripe, never double-refunds); only a DEFINITIVE merchant failure
// (failed/canceled) advances the ordinal key, which is safe because a definitively
// failed refund moved no money. Merchant status contract per current Stripe docs
// (2026-11-05,
// https://docs.stripe.com/api/refunds/object): status is pending | requires_action |
// succeeded | failed | canceled. Object existence is NOT success: only 'succeeded'
// advances local state. pending/requires_action => pending_unknown, reconciled by
// retrieval (never a blind re-create); failed/canceled => failed, explicit, retryable as
// a new attempt ordinal. Local effects are independently idempotent; a process death
// after merchant success leaves merchant_succeeded, re-applied on the next call.
import { and, eq } from "drizzle-orm";
import { db, sql } from "../db/index.js";
import { studioMoneyOrders, studioMoneyPaymentEvents, studioMoneyRefundAttempts } from "../db/node-billing-schema.js";
import { BillingError } from "./errors.js";
import {
  applyRefundLocalEffects,
  isMoneySchemaReady,
  noteMoneySchemaError,
  normalizeMoneyOrder,
  type MoneyOrder,
} from "./money-stripe.js";
import type Stripe from "stripe";

export const REFUND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 1-week refund window (settled owner policy)
export const SELLER_HOLD_MS = 14 * 24 * 60 * 60 * 1000; // 2-week cashout hold (settled owner policy)

// Refund surface has its own probe, separate from the money "ready" contract, so landing
// this code BEFORE its additive migration never breaks existing paid/order read paths:
// only the refund route and the cash-hold DTO fields fail closed (42703/42P01 caught).
async function isRefundSchemaReady(): Promise<boolean> {
  if (!(await isMoneySchemaReady())) return false;
  try {
    await sql`select id, order_id, attempt_count, idempotency_key, status, provider_refund_id, failure_reason, created_by, created_at, updated_at from studio_money_refund_attempts limit 0`;
    await sql`select refunded_at from studio_creator_cash_ledger limit 0`;
    return true;
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code === "42P01" || code === "42703") return false;
    throw e;
  }
}

export type RefundAttemptDto = {
  id: string;
  orderId: string;
  status: string;
  providerRefundId: string | null;
  failureReason: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

const toDto = (r: any): RefundAttemptDto => ({
  id: String(r.id),
  orderId: String(r.orderId),
  status: String(r.status),
  providerRefundId: r.providerRefundId ?? null,
  failureReason: r.failureReason ?? null,
  createdBy: String(r.createdBy),
  createdAt: r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt),
  updatedAt: r.updatedAt instanceof Date ? r.updatedAt : new Date(r.updatedAt),
});

// POST /api/studio/billing/admin/refunds handler core. Every path is replay-safe:
// a repeated call with the same orderId continues the SAME durable attempt.
export async function processAdminRefund(
  client: Stripe,
  input: { orderId: string; adminUserId: string },
  // Lead-lane seam (optional): revoke copies the buyer already imported. Without it,
  // copiesRevoked is null (unknown) and the honest claim is entitlement revocation only.
  copyRevoker?: (tx: unknown, buyerId: string, workflowId: string) => Promise<number>,
): Promise<{
  attempt: RefundAttemptDto;
  order: { id: string; status: string };
  sellerDebitedTenths?: number;
  accessRevoked?: boolean;
  copiesRevoked?: number | null;
  pending?: boolean;
}> {
  if (!(await isRefundSchemaReady())) {
    throw new BillingError("refund_schema_not_ready", "返金スキーマがまだ適用されていません。", 503);
  }

  const orderId = input.orderId;
  // Load + validate the order (authoritative row locked inside the effects tx below).
  const [pre] = await db.select().from(studioMoneyOrders).where(eq(studioMoneyOrders.id, orderId));
  if (!pre) throw new BillingError("order_not_found", "注文が見つかりません。", 404);
  const order = normalizeMoneyOrder(pre);
  if (order.status === "refunded") {
    // Early path still reconciles local effects (incl. copies): a webhook may have flipped
    // the status before a copyRevoker was wired. All effects are idempotent.
    const [done] = await db
      .select()
      .from(studioMoneyRefundAttempts)
      .where(eq(studioMoneyRefundAttempts.orderId, orderId));
    const fx = await applyRefundLocalEffects(orderId, done?.providerRefundId ?? null, copyRevoker);
    return {
      attempt: done
        ? toDto(done)
        : {
            id: "",
            orderId,
            status: "completed",
            providerRefundId: null,
            failureReason: null,
            createdBy: input.adminUserId,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          },
      order: { id: orderId, status: "refunded" },
      sellerDebitedTenths: fx.sellerDebitedTenths,
      accessRevoked: fx.accessRevoked,
      copiesRevoked: fx.copiesRevoked,
    };
  }

  if (order.status !== "paid" && order.status !== "paid_reconcile") {
    throw new BillingError("refund_not_refundable", "この注文は返金できる状態ではありません。", 409);
  }

  // 1-week window from the grounded PAID time when available (payment event row), falling
  // back to order creation - never silently shortening the owner-settled 7-day window.
  const [paidEvt] = await db
    .select({ createdAt: studioMoneyPaymentEvents.createdAt })
    .from(studioMoneyPaymentEvents)
    .where(and(eq(studioMoneyPaymentEvents.orderId, orderId), eq(studioMoneyPaymentEvents.eventType, "paid")))
    .orderBy(studioMoneyPaymentEvents.createdAt)
    .limit(1);
  const paidAt = paidEvt?.createdAt
    ? paidEvt.createdAt instanceof Date
      ? paidEvt.createdAt
      : new Date(paidEvt.createdAt)
    : order.createdAt;
  if (Date.now() - paidAt.getTime() > REFUND_WINDOW_MS) {
    throw new BillingError("refund_window_closed", "返金期間（1週間）を過ぎています。", 409);
  }

  if (!order.providerPaymentId) {
    throw new BillingError("refund_payment_unknown", "この注文の支払いを特定できません。", 409);
  }

  // Durable intent FIRST (one refund per order, ever). Replay continues the same row.
  let [attempt] = await db
    .insert(studioMoneyRefundAttempts)
    .values({ orderId, createdBy: input.adminUserId })
    .onConflictDoNothing({ target: studioMoneyRefundAttempts.orderId })
    .returning();
  if (!attempt) {
    [attempt] = await db.select().from(studioMoneyRefundAttempts).where(eq(studioMoneyRefundAttempts.orderId, orderId));
  }

  if (attempt.status === "completed") {
    // Effects reconcile anyway: copies may have been imported (or the revoker wired) since.
    const fx = await applyRefundLocalEffects(orderId, attempt.providerRefundId ?? null, copyRevoker);
    return {
      attempt: toDto(attempt),
      order: { id: orderId, status: "refunded" },
      sellerDebitedTenths: fx.sellerDebitedTenths,
      accessRevoked: fx.accessRevoked,
      copiesRevoked: fx.copiesRevoked,
    };
  }

  // Merchant step. Grounding contract (current Stripe docs, 2026-11-05): only status
  // 'succeeded' with amount == order price AND currency match AND payment-identity match
  // counts as OUR full refund. A FAILED attempt is retryable: definitive merchant failure
  // (failed/canceled) moved no money, so a NEW ordinal idempotency key is safe; an
  // UNKNOWN outcome reuses the STORED key verbatim (collapses at Stripe, never double).
  let providerRefundId: string | null = attempt.providerRefundId ?? null;
  if (attempt.status === "failed") {
    // Reconcile first: a full refund may exist merchant-side (out-of-band or the failed
    // attempt's true outcome). Cumulative grounding: succeeded refunds for this payment
    // (currency/identity matched) must sum to EXACTLY the order price.
    const full = await findGroundedFullRefund(client, order);
    if (full) {
      providerRefundId = full;
      await db
        .update(studioMoneyRefundAttempts)
        .set({ status: "merchant_succeeded", providerRefundId, failureReason: null, updatedAt: new Date() })
        .where(eq(studioMoneyRefundAttempts.id, attempt.id));
      attempt = { ...attempt, status: "merchant_succeeded", providerRefundId };
    }
  }

  if (attempt.status === "initiated" || attempt.status === "failed") {
    const n = Number(attempt.attemptCount) + 1;
    const key =
      attempt.status === "initiated" ? (attempt.idempotencyKey ?? `refund:${orderId}:${n}`) : `refund:${orderId}:${n}`; // definitive failure -> new ordinal key (old attempt moved no money)
    let refund: any = null;
    try {
      refund = await (client.refunds as any).create(
        { payment_intent: order.providerPaymentId }, // no amount = FULL refund (owner policy)
        { idempotencyKey: key },
      );
    } catch (e: any) {
      const msg = String(e?.message ?? "");
      if (/already been refunded/i.test(msg)) {
        // Out-of-band full refund exists (Stripe dashboard). Reconcile from the payment's
        // refund list with cumulative grounding instead of erroring.
        const full = await findGroundedFullRefund(client, order);
        if (!full) {
          await db
            .update(studioMoneyRefundAttempts)
            .set({
              status: "failed",
              failureReason: "already_refunded_unresolved",
              idempotencyKey: key,
              attemptCount: n,
              updatedAt: new Date(),
            })
            .where(eq(studioMoneyRefundAttempts.id, attempt.id));
          throw new BillingError("refund_merchant_error", "返金処理に失敗しました（返金状態を確認できません）。", 502);
        }

        refund = {
          id: full,
          status: "succeeded",
          amount: order.priceMinor,
          currency: order.currency,
          payment_intent: order.providerPaymentId,
        };
      } else if (e?.type === "StripeInvalidRequestError" || e?.type === "StripeInvalidRequest") {
        await db
          .update(studioMoneyRefundAttempts)
          .set({
            status: "failed",
            failureReason: msg.slice(0, 500),
            idempotencyKey: key,
            attemptCount: n,
            updatedAt: new Date(),
          })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError("refund_merchant_error", "返金処理に失敗しました。", 502);
      } else {
        // Timeout/network/5xx: outcome UNKNOWN. The STORED key is reused verbatim on the
        // next retry, so Stripe collapses the retry onto the same refund object.
        await db
          .update(studioMoneyRefundAttempts)
          .set({
            status: "pending_unknown",
            idempotencyKey: key,
            attemptCount: n,
            failureReason: "merchant_outcome_unknown",
            updatedAt: new Date(),
          })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError("refund_outcome_unknown", "返金の結果を確認中です。再読み込みしてください。", 409);
      }
    }

    providerRefundId = String(refund?.id ?? "") || null;
    if (!providerRefundId) {
      await db
        .update(studioMoneyRefundAttempts)
        .set({
          status: "failed",
          failureReason: "merchant_no_refund_id",
          idempotencyKey: key,
          attemptCount: n,
          updatedAt: new Date(),
        })
        .where(eq(studioMoneyRefundAttempts.id, attempt.id));
      throw new BillingError("refund_merchant_error", "返金処理に失敗しました。", 502);
    }

    const st = String(refund?.status ?? "");
    if (st === "failed" || st === "canceled") {
      await db
        .update(studioMoneyRefundAttempts)
        .set({
          status: "failed",
          providerRefundId,
          idempotencyKey: key,
          attemptCount: n,
          failureReason: `merchant_${st}`,
          updatedAt: new Date(),
        })
        .where(eq(studioMoneyRefundAttempts.id, attempt.id));
      throw new BillingError("refund_merchant_error", "返金処理に失敗しました。", 502);
    }

    if (st !== "succeeded") {
      // pending / requires_action / unknown: object existence is NOT success (Stripe
      // contract 2026-11-05). Wait for the charge.refunded webhook or a route replay.
      await db
        .update(studioMoneyRefundAttempts)
        .set({
          status: "pending_unknown",
          providerRefundId,
          idempotencyKey: key,
          attemptCount: n,
          updatedAt: new Date(),
        })
        .where(eq(studioMoneyRefundAttempts.id, attempt.id));
      return {
        attempt: toDto({ ...attempt, status: "pending_unknown", providerRefundId }),
        order: { id: orderId, status: order.status },
        pending: true,
      };
    }

    // Ground the merchant object BEFORE advancing: amount, currency, payment identity.
    if (!groundsFullRefund(refund, order)) {
      await db
        .update(studioMoneyRefundAttempts)
        .set({
          status: "failed",
          providerRefundId,
          idempotencyKey: key,
          attemptCount: n,
          failureReason: "merchant_grounding_mismatch",
          updatedAt: new Date(),
        })
        .where(eq(studioMoneyRefundAttempts.id, attempt.id));
      throw new BillingError("refund_merchant_error", "返金処理に失敗しました（返金内容が注文と一致しません）。", 502);
    }

    await db
      .update(studioMoneyRefundAttempts)
      .set({
        status: "merchant_succeeded",
        providerRefundId,
        idempotencyKey: key,
        attemptCount: n,
        updatedAt: new Date(),
      })
      .where(eq(studioMoneyRefundAttempts.id, attempt.id));
  } else if (attempt.status === "pending_unknown") {
    if (providerRefundId) {
      // Reconcile by retrieval, never a blind re-create. Ground the retrieved object too.
      const refund: any = await (client.refunds as any).retrieve(providerRefundId);
      const st = String(refund?.status ?? "");
      if (st === "failed" || st === "canceled") {
        await db
          .update(studioMoneyRefundAttempts)
          .set({ status: "failed", failureReason: `merchant_${st}`, updatedAt: new Date() })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError("refund_merchant_error", "返金処理に失敗しました。", 502);
      }

      if (st !== "succeeded") {
        return { attempt: toDto(attempt), order: { id: orderId, status: order.status }, pending: true };
      }

      if (!groundsFullRefund(refund, order)) {
        await db
          .update(studioMoneyRefundAttempts)
          .set({ status: "failed", failureReason: "merchant_grounding_mismatch", updatedAt: new Date() })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError(
          "refund_merchant_error",
          "返金処理に失敗しました（返金内容が注文と一致しません）。",
          502,
        );
      }
    } else {
      // Unknown outcome, no refund id: re-create with the STORED key (idempotent collapse).
      const key = attempt.idempotencyKey ?? `refund:${orderId}:${Number(attempt.attemptCount) || 1}`;
      const refund: any = await (client.refunds as any).create(
        { payment_intent: order.providerPaymentId },
        { idempotencyKey: key },
      );
      providerRefundId = String(refund?.id ?? "") || null;
      const st = String(refund?.status ?? "");
      if (!providerRefundId || st === "failed" || st === "canceled") {
        await db
          .update(studioMoneyRefundAttempts)
          .set({ status: "failed", failureReason: `merchant_${st || "no_refund_id"}`, updatedAt: new Date() })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError("refund_merchant_error", "返金処理に失敗しました。", 502);
      }

      if (st !== "succeeded") {
        await db
          .update(studioMoneyRefundAttempts)
          .set({ providerRefundId, updatedAt: new Date() })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        return {
          attempt: toDto({ ...attempt, providerRefundId }),
          order: { id: orderId, status: order.status },
          pending: true,
        };
      }

      if (!groundsFullRefund(refund, order)) {
        await db
          .update(studioMoneyRefundAttempts)
          .set({
            status: "failed",
            providerRefundId,
            failureReason: "merchant_grounding_mismatch",
            updatedAt: new Date(),
          })
          .where(eq(studioMoneyRefundAttempts.id, attempt.id));
        throw new BillingError(
          "refund_merchant_error",
          "返金処理に失敗しました（返金内容が注文と一致しません）。",
          502,
        );
      }
    }

    await db
      .update(studioMoneyRefundAttempts)
      .set({ status: "merchant_succeeded", providerRefundId, updatedAt: new Date() })
      .where(eq(studioMoneyRefundAttempts.id, attempt.id));
  }

  // Local effects (idempotent; a death here leaves merchant_succeeded for the next call).
  const fx = await applyRefundLocalEffects(orderId, providerRefundId, copyRevoker);
  await db
    .update(studioMoneyRefundAttempts)
    .set({ status: "completed", updatedAt: new Date() })
    .where(eq(studioMoneyRefundAttempts.id, attempt.id));
  return {
    attempt: toDto({ ...attempt, status: "completed", providerRefundId }),
    order: { id: orderId, status: "refunded" },
    sellerDebitedTenths: fx.sellerDebitedTenths,
    accessRevoked: fx.accessRevoked,
    copiesRevoked: fx.copiesRevoked,
  };
}

// Merchant grounding: a refund object counts as OUR full refund only when the amount
// equals the exact order price, the currency matches, and the payment identity matches
// (when the object carries it). Partial refunds NEVER pass this.
function groundsFullRefund(refund: any, order: MoneyOrder): boolean {
  if (!refund) return false;
  if (Number(refund.amount) !== order.priceMinor) return false;
  if (String(refund.currency ?? "").toUpperCase() !== order.currency.toUpperCase()) return false;
  if (
    !refund.payment_intent ||
    String(typeof refund.payment_intent === "object" ? refund.payment_intent.id : refund.payment_intent) !==
      order.providerPaymentId
  )
    return false;
  return true;
}

// Cumulative grounding for reconcile paths: all succeeded refunds bound to this payment
// (currency/identity matched) must sum to EXACTLY the order price. Returns a
// representative refund id for traceability, or null when the total does not ground.
async function findGroundedFullRefund(client: Stripe, order: MoneyOrder): Promise<string | null> {
  const refunds = await (client.refunds as any).list({ payment_intent: order.providerPaymentId, limit: 100 });
  const ok = (refunds?.data ?? []).filter(
    (r: any) =>
      groundsFullRefund({ ...r, amount: r.amount }, order) ||
      (r.status === "succeeded" &&
        String(r.currency ?? "").toUpperCase() === order.currency.toUpperCase() &&
        !!r.payment_intent &&
        String(typeof r.payment_intent === "object" ? r.payment_intent.id : r.payment_intent) ===
          order.providerPaymentId),
  );
  const succeeded = ok.filter((r: any) => r.status === "succeeded");
  const total = succeeded.reduce((t: number, r: any) => t + Number(r.amount ?? 0), 0);
  if (!succeeded.length || total !== order.priceMinor) return null;
  return String(succeeded[succeeded.length - 1].id);
}

export async function listRefundAttempts(): Promise<RefundAttemptDto[]> {
  if (!(await isRefundSchemaReady())) return [];
  const rows = await db
    .select()
    .from(studioMoneyRefundAttempts)
    .orderBy(studioMoneyRefundAttempts.createdAt)
    .limit(200);
  return rows.map(toDto);
}

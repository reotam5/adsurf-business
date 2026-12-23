import { expectedStripeLivemode } from "./stripe.js";
// Owner-processed FULL refunds for extra-credit PACK purchases (BIL #10).
// Policy grounding (user original phonemsg-01M7E54DQY0GHE6XXPF1AXXK4Q, 2026-11-14,
// approving the verbatim proposal "Full refund within 7 days if none of that pack's
// credits have been used. Once any are used, no refund, except where legally
// required... manually reviewed for now... credit packs only, not subscriptions"):
//   - Owner decides: admin-only route, manual review. No automatic refund policy.
//   - 7-day window: the approved policy says "within 7 days" of the purchase.
//     The owning contract for "when the purchase was paid" is the SUCCEEDED
//     charge: its `created` is checked at execution time (a payment intent's
//     own `created` is intent creation, NOT payment, and is never used). A
//     delayed webhook must NOT extend the window, so the local ledger grant
//     time is never the basis. If the succeeded charge or its timestamp cannot
//     be read, execution fails closed (paid_at_unverifiable) to manual review. The GET review list evaluates against the local grant time only as
//     an approximation (windowExact=false); the POST execution re-checks against
//     pi.created and refuses out-of-window purchases (window_expired). The
//     except-where-legally-required carve-out stays MANUAL: this module refuses
//     out-of-window purchases; an owner refund in the Stripe dashboard is still
//     recorded by the webhook safety net for manual credit adjustment.
//   - Per-pack usage: the existing ledger records lot-aggregate entries with NO
//     per-entry grant provenance (a debit does not name the grant it consumed),
//     and no settled intra-pack allocation policy exists (the settled
//     GENERATION_LOT_ORDER only orders LOTS, not packs within the pack lot).
//     Therefore this module can only PROVE a pack is unused when the user's net
//     pack-lot consumption is ZERO - in that case every unconsumed grant is
//     provably intact. Any nonzero pack consumption makes per-pack attribution
//     unprovable from existing records, so the purchase FAILS CLOSED to manual
//     review (credits_used_unproven); eligibility is never invented. Any state
//     that cannot be reconciled to the actual lot balance likewise fails closed
//     (ledger_inconsistent). Never a partial refund.
//   - Prior refunds/adjustments: an in-flight or completed refund RESERVES its
//     pack's credits (refund_pack_clawback debit placed under user lock BEFORE
//     the provider call; refund_pack_clawback_release reverses it only on a
//     definitive merchant failure). Effective grant = grant - net clawback.
//     Generation spending cannot consume reserved credits, closing the
//     spend/refund race. Plan-overflow debits on the pack lot count as
//     consumption.
// Crash/race safety mirrors refund.ts: durable attempt row + credit reservation
// in ONE user-locked transaction BEFORE the merchant call; the Stripe
// idempotency key is STORED and reused verbatim on unknown-outcome retries;
// only a DEFINITIVE merchant failure advances the ordinal (and releases the
// reservation). Only refund status 'succeeded' advances local state
// (pending/requires_action => merchant_pending, reconciled by retrieval, never
// a blind re-create). Local effects commit in one transaction; a process death
// after merchant success leaves merchant_succeeded, re-applied on the next call.
import { eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { studioBillingCheckoutIntents } from "../db/node-billing-schema.js";
import { BillingError } from "./errors.js";
import { REFUND_WINDOW_MS } from "./refund.js";
import { USD_PACKS } from "./catalog.js";
import { applyEntry } from "./ledger.js";
import type Stripe from "stripe";

// Additive table probe (same landing-before-migration contract as refund.ts).
async function isPackRefundSchemaReady(): Promise<boolean> {
  try {
    await db.execute(sql`select id from studio_billing_pack_refund_attempts limit 0`);
    return true;
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code === "42P01" || code === "42703") return false;
    throw e;
  }
}

export type PackRefundEligibility = {
  sessionId: string;
  itemKey: string;
  credits: number;
  purchasedAt: Date | null;
  // windowExact=false: purchasedAt is the LOCAL GRANT time (approximation for the
  // review list); execution re-checks the window against the succeeded charge.
  windowExact: boolean;
  // Advisory pre-screen ONLY. True means "execution may ATTEMPT the audit", not
  // that a refund is approved or will succeed: execution re-audits everything
  // under the user lock against provider facts.
  autoRefundable: boolean;
  reason: string;
};

// Read-only eligibility review (runs under the caller's executor; pass the locked
// tx when auditing before execution). Reasons: provably_unused | not_completed |
// grant_not_found | grant_mismatch | window_expired | credits_used_unproven |
// already_processing | already_refunded | ledger_inconsistent (unattributable
// manual adjustment; never auto-refunded). Only provably_unused proceeds.
async function evaluatePackRefund(intent: any, ex: any = db): Promise<PackRefundEligibility> {
  const base = {
    sessionId: String(intent.sessionId),
    itemKey: String(intent.itemKey),
    credits: 0,
    purchasedAt: null as Date | null,
    windowExact: false,
  };
  if (intent.kind !== "pack" || intent.status !== "completed")
    return { ...base, autoRefundable: false, reason: "not_completed" };
  const grantKey = `stripe:${String(intent.sessionId)}`;
  const grants = (await ex.execute(sql`
    SELECT id, amount, created_at AS "createdAt", idempotency_key AS "idempotencyKey"
    FROM studio_billing_ledger
    WHERE user_id = ${intent.userId} AND lot = 'pack' AND entry_type = 'purchase_pack' AND amount > 0
    ORDER BY created_at ASC, id ASC`)) as any[];
  const idx = grants.findIndex((g) => String(g.idempotencyKey) === grantKey);
  if (idx < 0) return { ...base, autoRefundable: false, reason: "grant_not_found" };
  const grant = grants[idx];
  const credits = Number(grant.amount);
  const purchasedAt = grant.createdAt instanceof Date ? grant.createdAt : new Date(grant.createdAt);
  const pack = (USD_PACKS as Record<string, any>)[String(intent.itemKey)];
  if (!pack || Number(pack.credits) !== credits)
    return { ...base, credits, purchasedAt, autoRefundable: false, reason: "grant_mismatch" };
  if (Date.now() - purchasedAt.getTime() > REFUND_WINDOW_MS)
    return { ...base, credits, purchasedAt, autoRefundable: false, reason: "window_expired" };
  const existing = (await ex.execute(sql`
    SELECT status FROM studio_billing_pack_refund_attempts WHERE session_id = ${String(intent.sessionId)} LIMIT 1`)) as any[];
  const st = existing[0] ? String(existing[0].status) : null;
  if (st === "applied") return { ...base, credits, purchasedAt, autoRefundable: false, reason: "already_refunded" };
  if (st && st !== "failed")
    return { ...base, credits, purchasedAt, autoRefundable: false, reason: "already_processing" };

  // Net clawback per pack session (reservations minus their releases), keyed
  // `pack-refund-clawback:<sessionId>:<ordinal>` / `...-release:...`.
  const clawRows = (await ex.execute(sql`
    SELECT idempotency_key AS "idempotencyKey", amount
    FROM studio_billing_ledger
    WHERE user_id = ${intent.userId} AND lot = 'pack'
      AND entry_type IN ('refund_pack_clawback', 'refund_pack_clawback_release')`)) as any[];
  const netClawbackBySession = new Map<string, number>();
  for (const c of clawRows) {
    const sid = String(c.idempotencyKey)
      .replace(/^pack-refund-clawback(-release)?:/, "")
      .replace(/:\d+$/, "");
    netClawbackBySession.set(sid, (netClawbackBySession.get(sid) ?? 0) - Number(c.amount));
  }

  const effective = grants.map(
    (g) => Number(g.amount) - (netClawbackBySession.get(String(g.idempotencyKey).replace(/^stripe:/, "")) ?? 0),
  );
  // Net consumption: every pack-lot debit that is not a clawback/reservation,
  // minus every non-grant restore (e.g. generation-refund credits-back).
  const agg = (
    (await ex.execute(sql`
    SELECT
      COALESCE(SUM(CASE WHEN amount < 0 AND entry_type NOT IN ('refund_pack_clawback') THEN -amount ELSE 0 END), 0) AS debits,
      COALESCE(SUM(CASE WHEN amount > 0 AND entry_type NOT IN ('purchase_pack', 'refund_pack_clawback_release') THEN amount ELSE 0 END), 0) AS restores
    FROM studio_billing_ledger WHERE user_id = ${intent.userId} AND lot = 'pack'`)) as any[]
  )[0] ?? { debits: 0, restores: 0 };
  const netConsumed = Math.max(Number(agg.debits) - Number(agg.restores), 0);
  // Cross-check derived state against the actual lot balance: any manual
  // adjustment the code cannot attribute makes the whole history untrusted.
  const packBalance = Number(
    (
      (await ex.execute(sql`
    SELECT balance FROM studio_billing_lots WHERE user_id = ${intent.userId} AND lot = 'pack' LIMIT 1`)) as any[]
    )[0]?.balance ?? 0,
  );
  const totalEffective = effective.reduce((s, v) => s + v, 0);
  if (totalEffective - netConsumed !== packBalance) {
    return { ...base, credits, purchasedAt, autoRefundable: false, reason: "ledger_inconsistent" };
  }

  // Provable-unused case ONLY: zero net pack consumption means every effective
  // grant is intact, this pack's included. Any consumption requires intra-pack
  // attribution the existing ledger cannot prove -> manual review.
  if (netConsumed > 0) return { ...base, credits, purchasedAt, autoRefundable: false, reason: "credits_used_unproven" };
  if (effective[idx] !== credits)
    return { ...base, credits, purchasedAt, autoRefundable: false, reason: "already_processing" };
  return { ...base, credits, purchasedAt, autoRefundable: true, reason: "provably_unused" };
}

// Management review list: recent completed pack purchases with live eligibility
// (window basis is the local grant time - approximate, see module header).
export async function listPackRefundEligibility(): Promise<PackRefundEligibility[]> {
  const intents = await db
    .select()
    .from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.kind, "pack"));
  const completed = intents
    .filter((i: any) => i.status === "completed" && i.sessionId)
    .sort((a: any, b: any) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 100);
  const out: PackRefundEligibility[] = [];
  for (const intent of completed) out.push(await evaluatePackRefund(intent));
  return out;
}

const getAttempt = async (sessionId: string, ex: any = db) =>
  (
    (await ex.execute(sql`
    SELECT id, status, attempt_count AS "attemptCount", idempotency_key AS "idempotencyKey",
           provider_refund_id AS "providerRefundId", payment_intent_id AS "paymentIntentId",
           amount_minor AS "amountMinor", currency, credits, created_at AS "createdAt", failure_reason AS "failureReason"
    FROM studio_billing_pack_refund_attempts WHERE session_id = ${sessionId} LIMIT 1`)) as any[]
  )[0] ?? null;

// Release the reservation for a definitively failed attempt (idempotent per ordinal).
async function releasePackRefundHold(tx: any, intent: any, attempt: any) {
  await applyEntry(tx, {
    userId: intent.userId,
    lot: "pack",
    amount: Number(attempt.credits),
    entryType: "refund_pack_clawback_release",
    idempotencyKey: `pack-refund-clawback-release:${String(intent.sessionId)}:${Number(attempt.attemptCount)}`,
    refType: "pack_refund",
    refId: String(attempt.providerRefundId ?? ""),
  });
}

// POST /api/studio/billing/admin/pack-refunds handler core. A repeated call with the
// same sessionId continues the SAME durable attempt (replay-safe).
export async function processAdminPackRefund(client: Stripe, input: { sessionId: string; adminUserId: string }) {
  if (!(await isPackRefundSchemaReady())) {
    throw new BillingError("pack_refund_schema_not_ready", "パック返金テーブルが未適用です。", 503);
  }

  const sessionId = String(input.sessionId ?? "");
  if (!sessionId) throw new BillingError("invalid_request", "sessionId が必要です。", 400);
  const [intent] = await db
    .select()
    .from(studioBillingCheckoutIntents)
    .where(eq(studioBillingCheckoutIntents.sessionId, sessionId));
  if (!intent || intent.kind !== "pack")
    throw new BillingError("pack_purchase_not_found", "対象のパック購入が見つかりません。", 404);

  let attempt = await getAttempt(sessionId);
  if (attempt && String(attempt.status) === "applied") {
    return {
      attempt: {
        sessionId,
        status: "applied",
        providerRefundId: attempt.providerRefundId,
        attemptCount: Number(attempt.attemptCount),
      },
    };
  }

  // Continue an in-flight attempt: reconcile the stored provider refund instead
  // of creating anything new.
  if (
    attempt &&
    (String(attempt.status) === "merchant_pending" || String(attempt.status) === "merchant_succeeded") &&
    attempt.providerRefundId
  ) {
    if (String(attempt.status) === "merchant_pending") {
      const refund = await client.refunds.retrieve(String(attempt.providerRefundId));
      if (
        refund.payment_intent !== attempt.paymentIntentId ||
        refund.amount !== Number(attempt.amountMinor) ||
        refund.currency.toUpperCase() !== String(attempt.currency).toUpperCase()
      )
        throw new BillingError("pack_refund_binding_mismatch", "返金情報が購入記録と一致しません。", 409);
      if (refund.status === "failed" || refund.status === "canceled") {
        await db.transaction(async (tx) => {
          await lockUserRow(tx, intent.userId);
          await releasePackRefundHold(tx, intent, attempt);
          await tx.execute(
            sql`UPDATE studio_billing_pack_refund_attempts SET status = 'failed', failure_reason = ${String(refund.status)}, updated_at = now() WHERE session_id = ${sessionId}`,
          );
        });
        attempt = { ...attempt, status: "failed" };
      } else if (refund.status !== "succeeded") {
        return {
          attempt: {
            sessionId,
            status: "merchant_pending",
            providerRefundId: attempt.providerRefundId,
            attemptCount: Number(attempt.attemptCount),
          },
        };
      } else {
        await db.execute(
          sql`UPDATE studio_billing_pack_refund_attempts SET status = 'merchant_succeeded', updated_at = now() WHERE session_id = ${sessionId}`,
        );
        attempt = { ...attempt, status: "merchant_succeeded" };
      }
    }

    if (String(attempt.status) === "merchant_succeeded") {
      return await applyPackRefundLocalEffects(intent, attempt);
    }
  }

  // A 'created' attempt is a RETRY of an already-made refund decision whose
  // provider outcome is unknown: skip eligibility re-evaluation (spending after
  // the first attempt must not strand a possibly-completed refund) and reuse
  // the stored merchant facts + key verbatim. The reservation is already held.
  // Only NEW attempts and retries of definitively FAILED attempts re-check
  // eligibility and re-read the provider.
  let paymentIntentId = String(attempt?.paymentIntentId ?? "");
  let amountMinor = Number(attempt?.amountMinor ?? 0);
  let currency = String(attempt?.currency ?? "");
  let eligibility: PackRefundEligibility | null = null;
  if (!attempt || String(attempt.status) === "failed") {
    eligibility = await evaluatePackRefund(intent);
    if (!eligibility.autoRefundable) {
      throw new BillingError("pack_refund_not_eligible", `このパックは返金できません (${eligibility.reason})。`, 409);
    }

    // Merchant facts from the provider (authoritative paid amount, authoritative
    // purchase timestamp, already-refunded guard for refunds made outside this lane).
    const session = await client.checkout.sessions.retrieve(sessionId);
    paymentIntentId =
      typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent as any)?.id;
    if (!paymentIntentId) throw new BillingError("pack_refund_unverifiable", "支払い情報を確認できません。", 502);
    const pi = await client.paymentIntents.retrieve(String(paymentIntentId));
    const expectedMode = await expectedStripeLivemode();
    const objectId = (v: any) => (typeof v === "string" ? v : v?.id);
    if (
      session.id !== sessionId ||
      session.mode !== "payment" ||
      session.payment_status !== "paid" ||
      session.livemode !== expectedMode ||
      pi.livemode !== expectedMode ||
      pi.status !== "succeeded" ||
      pi.currency !== "usd" ||
      objectId(pi.customer) !== intent.stripeCustomerId ||
      objectId(session.customer) !== intent.stripeCustomerId ||
      pi.id !== String(paymentIntentId)
    )
      throw new BillingError("pack_refund_binding_mismatch", "支払い情報が購入記録と一致しません。", 409);

    amountMinor = Number((pi as any).amount_received ?? (pi as any).amount ?? 0);
    currency = String((pi as any).currency ?? "").toUpperCase();
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z]{3}$/.test(currency)) {
      throw new BillingError("pack_refund_unverifiable", "支払い金額を確認できません。", 502);
    }

    // AUTHORITATIVE 7-day window: the SUCCEEDED charge's creation time is the
    // owning contract for when the purchase was paid (a payment intent's own
    // `created` is intent creation, not payment). Unreadable => fail closed.
    const charge =
      (pi as any).latest_charge && typeof (pi as any).latest_charge === "object"
        ? (pi as any).latest_charge
        : (pi as any).latest_charge
          ? await client.charges.retrieve(String((pi as any).latest_charge))
          : null;
    if (
      !charge ||
      charge.livemode !== expectedMode ||
      objectId(charge.payment_intent) !== pi.id ||
      objectId(charge.customer) !== intent.stripeCustomerId ||
      charge.currency !== "usd" ||
      charge.paid !== true ||
      charge.captured !== true ||
      charge.amount !== pi.amount_received ||
      charge.amount_captured !== pi.amount_received ||
      Number(charge.amount_refunded ?? 0) !== 0
    )
      throw new BillingError("pack_refund_manual_review_required", "この購入は個別の返金確認が必要です。", 409);
    // Charge creation is only an earlier bound, never a claimed payment-success timestamp.
    const paidAtMs = Number(charge.created ?? 0) * 1000;
    if (!Number.isFinite(paidAtMs) || paidAtMs <= 0) {
      throw new BillingError(
        "pack_refund_unverifiable",
        "支払い完了時刻を確認できません (paid_at_unverifiable)。",
        502,
      );
    }

    if (Date.now() - paidAtMs > REFUND_WINDOW_MS) {
      throw new BillingError(
        "pack_refund_not_eligible",
        "返金期間を自動確認できません。個別の返金確認が必要です (window_manual_review)。",
        409,
      );
    }

    const existingRefunds = await client.refunds.list({ payment_intent: String(paymentIntentId), limit: 100 });
    if (existingRefunds.has_more || existingRefunds.data.some((r) => r.status !== "failed" && r.status !== "canceled"))
      throw new BillingError("pack_refund_manual_review_required", "既存の返金状況を個別に確認してください。", 409);
    if (Number((charge as any).amount_refunded ?? 0) >= amountMinor) {
      await db.execute(sql`
        INSERT INTO studio_billing_pack_refunds (event_id, kind, user_id, session_id, payment_intent_id, amount_minor, currency, status)
        VALUES (${`admin-detect:${paymentIntentId}`}, 'refunded', ${intent.userId}, ${sessionId}, ${String(paymentIntentId)}, ${amountMinor}, ${currency}, 'recorded')
        ON CONFLICT (event_id) DO NOTHING`);
      throw new BillingError("pack_refund_not_eligible", "このパックは返金できません (already_refunded)。", 409);
    }
  }

  if (!attempt || String(attempt.status) === "failed") {
    // Audit eligibility + create the attempt + RESERVE the credits in ONE
    // user-locked transaction, before any money-moving provider call.
    const ordinal = attempt ? Number(attempt.attemptCount) + 1 : 1;
    const idempotencyKey = `pack-refund:${sessionId}:${ordinal}`;
    const credits = eligibility!.credits;
    {
      await db.transaction(async (tx) => {
        await lockUserRow(tx, intent.userId);
        const fresh = await getAttempt(sessionId, tx);
        if (fresh && String(fresh.status) !== "failed") {
          throw new BillingError("pack_refund_not_eligible", "このパックは返金できません (already_processing)。", 409);
        }

        const audited = await evaluatePackRefund(intent, tx);
        if (!audited.autoRefundable) {
          throw new BillingError("pack_refund_not_eligible", `このパックは返金できません (${audited.reason})。`, 409);
        }

        if (attempt) {
          // Definitively failed attempt: advance the ordinal (safe - a failed refund
          // moved no money), refresh merchant facts, reuse the SAME durable row.
          await tx.execute(sql`
            UPDATE studio_billing_pack_refund_attempts
            SET attempt_count = ${ordinal}, idempotency_key = ${idempotencyKey}, status = 'created',
                payment_intent_id = ${String(paymentIntentId)}, amount_minor = ${amountMinor}, currency = ${currency},
                credits = ${credits}, failure_reason = NULL, updated_at = now()
            WHERE session_id = ${sessionId}`);
        } else {
          await tx.execute(sql`
            INSERT INTO studio_billing_pack_refund_attempts (session_id, user_id, payment_intent_id, amount_minor, currency, credits, attempt_count, idempotency_key, status, created_by)
            VALUES (${sessionId}, ${intent.userId}, ${String(paymentIntentId)}, ${amountMinor}, ${currency}, ${credits}, 1, ${idempotencyKey}, 'created', ${input.adminUserId})`);
        }

        // The reservation IS the clawback entry; released only on definitive failure.
        await applyEntry(tx, {
          userId: intent.userId,
          lot: "pack",
          amount: -credits,
          entryType: "refund_pack_clawback",
          idempotencyKey: `pack-refund-clawback:${sessionId}:${ordinal}`,
          refType: "pack_refund",
          refId: sessionId,
        });
      });
    }
    attempt = {
      createdAt: new Date(),
      status: "created",
      attemptCount: ordinal,
      idempotencyKey,
      providerRefundId: null,
      paymentIntentId,
      amountMinor,
      currency,
      credits,
    };
  }

  let refund: Stripe.Refund;
  // Never rely on a provider idempotency key after its retention window. An old
  // unknown outcome requires exact refund metadata recovery or manual reconciliation.
  const attemptAge = Date.now() - new Date(attempt.createdAt).getTime();
  if (!Number.isFinite(attemptAge) || attemptAge > 23 * 60 * 60 * 1000)
    throw new BillingError(
      "pack_refund_manual_review_required",
      "以前の返金結果を個別に確認してください。新しい返金は送信していません。",
      409,
    );
  try {
    refund = await client.refunds.create(
      {
        payment_intent: String(paymentIntentId),
        amount: amountMinor,
        reason: "requested_by_customer",
        metadata: { adsurfPackRefundKey: String(attempt.idempotencyKey), adsurfUserId: String(intent.userId) },
      },
      { idempotencyKey: String(attempt.idempotencyKey) },
    );
  } catch (e) {
    // Unknown outcome: the stored key is reused verbatim on the next call and
    // collapses at Stripe. Never advance the ordinal, never release the hold.
    await db.execute(
      sql`UPDATE studio_billing_pack_refund_attempts SET failure_reason = ${`outcome_unknown:${(e as any)?.code ?? "error"}`}, updated_at = now() WHERE session_id = ${sessionId}`,
    );
    throw new BillingError(
      "pack_refund_outcome_unknown",
      "返金結果を確認できません。もう一度実行すると同じ結果に収束します。",
      502,
    );
  }

  if (refund.status === "failed" || refund.status === "canceled") {
    await db.transaction(async (tx) => {
      await lockUserRow(tx, intent.userId);
      await releasePackRefundHold(tx, intent, attempt);
      await tx.execute(
        sql`UPDATE studio_billing_pack_refund_attempts SET status = 'failed', provider_refund_id = ${refund.id}, failure_reason = ${String(refund.status)}, updated_at = now() WHERE session_id = ${sessionId}`,
      );
    });
    return {
      attempt: { sessionId, status: "failed", providerRefundId: refund.id, attemptCount: Number(attempt.attemptCount) },
    };
  }

  if (refund.status !== "succeeded") {
    await db.execute(
      sql`UPDATE studio_billing_pack_refund_attempts SET status = 'merchant_pending', provider_refund_id = ${refund.id}, updated_at = now() WHERE session_id = ${sessionId}`,
    );
    return {
      attempt: {
        sessionId,
        status: "merchant_pending",
        providerRefundId: refund.id,
        attemptCount: Number(attempt.attemptCount),
      },
    };
  }

  await db.execute(
    sql`UPDATE studio_billing_pack_refund_attempts SET status = 'merchant_succeeded', provider_refund_id = ${refund.id}, updated_at = now() WHERE session_id = ${sessionId}`,
  );
  return await applyPackRefundLocalEffects(intent, { ...attempt, providerRefundId: refund.id });
}

async function lockUserRow(tx: any, userId: string) {
  const [row] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!row) throw new BillingError("user_not_found", "ユーザーが見つかりません。", 404);
}

// Idempotent local effects after a merchant-succeeded refund: the durable record +
// attempt flip. The credit clawback ALREADY happened as the reservation placed
// before the provider call; this transaction only records the outcome.
async function applyPackRefundLocalEffects(intent: any, attempt: any) {
  const sessionId = String(intent.sessionId);
  const refundId = String(attempt.providerRefundId ?? "");
  await db.transaction(async (tx) => {
    await lockUserRow(tx, intent.userId);
    await tx.execute(sql`
      INSERT INTO studio_billing_pack_refunds (event_id, kind, user_id, session_id, payment_intent_id, amount_minor, currency, status)
      VALUES (${`admin:${refundId}`}, 'refunded', ${intent.userId}, ${sessionId}, ${String(attempt.paymentIntentId ?? "")}, ${Number(attempt.amountMinor ?? 0)}, ${String(attempt.currency ?? "")}, 'processed')
      ON CONFLICT (event_id) DO NOTHING`);
    await tx.execute(
      sql`UPDATE studio_billing_pack_refund_attempts SET status = 'applied', failure_reason = NULL, updated_at = now() WHERE session_id = ${sessionId}`,
    );
  });
  return {
    attempt: { sessionId, status: "applied", providerRefundId: refundId, attemptCount: Number(attempt.attemptCount) },
  };
}

// BillingService: typed helper contract consumed by the backend execution adapter via DI.
// Final naming (lead/main 2026-11-04): quoteGeneration -> authorizeGeneration -> settleGeneration.
// authorizeGeneration performs NO deduction or hold (Reo 2026-11-02: no reservations).
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  studioBillingCustomers, studioBillingQuotes, studioBillingTickets, studioCreatorUsageRewards,
  studioCreatorBalances, studioCreatorEarningsLedger, studioMoneyEntitlements, studioWorkflowPurchases, studioCreatorCashLedger } from "../db/node-billing-schema.js";
import { users } from "../db/schema.js";
import {
  BILLING_POLICY, CREDIT_YEN, CREATOR_SHARE_TENTHS_PER_CREDIT, PLATFORM_SHARE_TENTHS_PER_CREDIT,
  PLANS, QUOTE_TTL_MS, SIGNUP_BONUS_CREDITS, kieToAppCredits, recoveryRatePerCredit,
} from "./catalog.js";
import {
  GENERATION_LOT_ORDER, PURCHASE_LOT_ORDER, applyEntry, debitCredits,
  getLotBalances, refundByBaseKey, totalBalance, type Lot,
} from "./ledger.js";
import { requireMarketplacePurchasesEnabled } from "./marketplace-gate.js";
import { invalidateMoneySchemaCache, isMoneySchemaReady, pgSchemaErrorCode } from "./money-stripe.js";
import { BillingError } from "./errors.js";
import { accrueUsageReward } from "./creator-rewards.js";
import { planRecoveryAttempt, executeRecoveryAttempt } from "./recovery.js";

// Binding fields are REQUIRED (security/backend 2026-11-04): the backend /quote derives
// providerCredits from its own server catalog for this exact workflow/node/model/params
// context, and /run must authorize with the same four values or every run fails closed.
export type QuoteInput = {
  userId: string; workflowId: string; nodeId: string; modelId: string;
  providerCredits: number; parametersHash: string;

  // True only for declared unknown-cost models (estimate.exact === false): a zero estimate is a valid quote.
  allowZeroEstimate?: boolean;
};
export type QuoteResult = { quote: { id: string; credits: number; kieCredits: number; expiresAt: Date; modelId?: string } };

// Backend /run MUST pass workflowId, nodeId, modelId, parametersHash from its own
// server-side run context (all four required). authorizeGeneration enforces strict
// symmetric equality with the stored quote: any mismatch, including a quote that lacks
// a value the run carries, -> 409 quote_mismatch. There is no omission bypass.
export type AuthorizeInput = {
  userId: string; quoteId: string; idempotencyKey: string;
  workflowId: string; nodeId: string; modelId: string; parametersHash: string;
};
export type TicketStatus = "open" | "settled" | "refunded" | "pending_usage" | "cancelled";
export type AuthorizeResult = { ticket: { id: string; quoteId: string; status: TicketStatus } };

export type SettleInput = {
  ticketId: string; outcome: "succeeded" | "failed";
  actualKieCredits?: number; providerRunId?: string;
};
export type SettleResult = { settlement: { ticketId: string; status: TicketStatus; creditsCharged: number; balance: number } };

async function lockUser(tx: any, userId: string) {
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!u) throw new BillingError("user_not_found", "ユーザーが見つかりません。", 404);
}

export async function quoteGeneration(input: QuoteInput): Promise<QuoteResult> {
  const kie = Math.ceil(Number(input.providerCredits));
  // Unknown-cost quotes (settled rule: verified formula but billable quantity unknown
  // pre-run) may carry a ZERO estimate; settle charges the actual server-verified usage.
  // Any other non-positive estimate still fails closed.
  if (!Number.isFinite(kie) || kie < 0 || (kie === 0 && !input.allowZeroEstimate)) throw new BillingError("invalid_quote", "見積もりのKIEクレジットが不正です。");
  const credits = kie === 0 ? 0 : kieToAppCredits(kie);
  const [quote] = await db.insert(studioBillingQuotes).values({
    userId: input.userId,
    workflowId: input.workflowId,
    nodeId: input.nodeId,
    modelId: input.modelId,
    kieCredits: kie,
    credits,
    parametersHash: input.parametersHash,
    expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
  }).returning();
  return { quote: { id: quote.id, credits: quote.credits, kieCredits: quote.kieCredits, expiresAt: quote.expiresAt, modelId: quote.modelId ?? undefined } };
}

// Pre-flight only, holds zero credits. Idempotent REPLAY returns the existing ticket first
// (safe retry, not a new execution) and verifies the key belongs to this user+quote.
// New authorizations require a valid unexpired quote and a non-negative balance.
// NOTE: does not bound concurrent-run exposure; user question 2026-11-02 15:47 unanswered.
export async function authorizeGeneration(input: AuthorizeInput): Promise<AuthorizeResult> {
  await ensureSignupBonus(input.userId); // lazy one-time grant for verified users, before first execution
  return db.transaction(async (tx) => {
    await lockUser(tx, input.userId);
    const [existing] = await tx.select().from(studioBillingTickets)
      .where(eq(studioBillingTickets.idempotencyKey, input.idempotencyKey));
    if (existing) {
      if (existing.userId !== input.userId || existing.quoteId !== input.quoteId) {
        throw new BillingError("idempotency_key_conflict", "この冪等キーは別の実行で使用されています。", 409);
      }
      return { ticket: { id: existing.id, quoteId: existing.quoteId, status: existing.status as TicketStatus } };
    }
    const lots = await getLotBalances(tx, input.userId);
    if (totalBalance(lots) < 0) throw new BillingError("balance_blocked", "クレジット残高がマイナスのため、新しい生成を開始できません。クレジットを購入してください。", 402);
    const [quote] = await tx.select().from(studioBillingQuotes)
      .where(and(eq(studioBillingQuotes.id, input.quoteId), eq(studioBillingQuotes.userId, input.userId)));
    if (!quote) throw new BillingError("quote_not_found", "見積もりが見つかりません。", 404);
    if (quote.expiresAt < new Date()) throw new BillingError("quote_expired", "見積もりの有効期限が切れています。再度見積もりしてください。", 409);
    // Quote binding: execution must match the quoted workflow/node/model/params exactly,
    // symmetric and fail-closed (a stored null never matches a provided value).
    const bindingMismatch =
      (quote.workflowId ?? null) !== input.workflowId ||
      (quote.nodeId ?? null) !== input.nodeId ||
      (quote.modelId ?? null) !== input.modelId ||
      (quote.parametersHash ?? null) !== input.parametersHash;
    if (bindingMismatch) throw new BillingError("quote_mismatch", "実行内容が見積もりと一致しません。再度見積もりしてください。", 409);
    const [ticket] = await tx.insert(studioBillingTickets).values({
      quoteId: quote.id, userId: input.userId, idempotencyKey: input.idempotencyKey,
    }).returning();
    return { ticket: { id: ticket.id, quoteId: ticket.quoteId, status: ticket.status as TicketStatus } };
  });
}

// Charge actual server-verified KIE usage on success (may take balance negative);
// full refund exactly once on failure. Unknown usage -> pending_usage, never a guessed bill.
// Transitions: open -> settled | refunded | pending_usage; pending_usage -> settled | refunded;
// settled -> refunded (once, when a late failure arrives); refunded is terminal.
// providerRunId binds on first settle that carries it; a later mismatch is rejected.
export async function settleGeneration(input: SettleInput): Promise<SettleResult> {
  let recoveryPlan: { attemptId: string } | null = null;
  const result: SettleResult = await db.transaction(async (tx) => {
    const [ticket] = await tx.select().from(studioBillingTickets).where(eq(studioBillingTickets.id, input.ticketId)).for("no key update");
    if (!ticket) throw new BillingError("ticket_not_found", "実行チケットが見つかりません。", 404);
    await lockUser(tx, ticket.userId); // serialize per account before any lot mutation
    if (ticket.providerRunId && input.providerRunId && ticket.providerRunId !== input.providerRunId) {
      throw new BillingError("provider_run_mismatch", "プロバイダ実行IDが一致しません。", 409);
    }
    // Cross-ticket uniqueness checked BEFORE binding, so a reused run id is a clean 409,
    // not a unique-constraint 500 (the DB unique index remains as backstop).
    const incomingRunId = input.providerRunId ?? ticket.providerRunId;
    if (incomingRunId) {
      const [other] = await tx.select({ id: studioBillingTickets.id })
        .from(studioBillingTickets).where(eq(studioBillingTickets.providerRunId, incomingRunId));
      if (other && other.id !== ticket.id) {
        throw new BillingError("provider_run_already_charged", "このプロバイダ実行は別のチケットで処理済みです。", 409);
      }
    }
    if (input.providerRunId && !ticket.providerRunId) {
      try {
        await tx.update(studioBillingTickets).set({ providerRunId: input.providerRunId }).where(eq(studioBillingTickets.id, ticket.id));
      } catch (e: any) {
        if (e?.code === "23505" || e?.cause?.code === "23505") throw new BillingError("provider_run_already_charged", "このプロバイダ実行は別のチケットで処理済みです。", 409);
        throw e;
      }
      ticket.providerRunId = input.providerRunId;
    }
    const currentCharged = ticket.creditsCharged ?? 0;

    if (input.outcome === "failed") {
      if (ticket.status === "refunded") {
        const lots = await getLotBalances(tx, ticket.userId);
        return { settlement: { ticketId: ticket.id, status: "refunded", creditsCharged: 0, balance: totalBalance(lots) } };
      }
      // Refund under both candidate base keys (providerRunId may have arrived after charging).
      let refunded = await refundByBaseKey(tx, ticket.userId, `gen:${ticket.id}`);
      if (ticket.providerRunId) refunded += await refundByBaseKey(tx, ticket.userId, `gen:${ticket.providerRunId}`);
      await tx.update(studioBillingTickets).set({ status: "refunded", creditsCharged: 0, settledAt: new Date() }).where(eq(studioBillingTickets.id, ticket.id));
      const lots = await getLotBalances(tx, ticket.userId);
      return { settlement: { ticketId: ticket.id, status: "refunded", creditsCharged: 0, balance: totalBalance(lots) } };
    }

    // outcome === "succeeded"
    if (ticket.status === "settled") {
      const lots = await getLotBalances(tx, ticket.userId);
      return { settlement: { ticketId: ticket.id, status: "settled", creditsCharged: currentCharged, balance: totalBalance(lots) } };
    }
    if (ticket.status === "refunded") {
      throw new BillingError("ticket_already_refunded", "この実行は既に返金済みです。", 409);
    }
    // providerRunId is REQUIRED on a success settle and unique across tickets: without it
    // the same provider run could be charged under two tickets (gen:<ticketId> fallback).
    const providerRunId = ticket.providerRunId ?? input.providerRunId;
    if (!providerRunId) {
      throw new BillingError("missing_provider_run_id", "プロバイダ実行IDが必要です。", 400);
    }
    // Fractional actual usage is ACCEPTED (API v8 LLM token rates produce e.g. 0.012 KIE
    // credits). Conversion is the single documented generation rule (PRD 6.1, governs ALL
    // generation billing): ceil(kie/5), min 1 app credit. The min-1 floor therefore applies
    // to actuals too - micro-usage and zero-usage successes charge 1 credit, by the written
    // rule (security/main 2026-11-04: not a policy edge). ceil(ceil(x)/5) == ceil(x/5), so
    // no double-rounding drift. Unknown usage stays pending_usage (never a zero charge).
    // The exact fractional provider number is preserved in the ledger entry metadata for audit.
    const rawKie = input.actualKieCredits == null ? NaN : Number(input.actualKieCredits);
    if (!Number.isFinite(rawKie) || rawKie < 0) {
      await tx.update(studioBillingTickets).set({ status: "pending_usage" }).where(eq(studioBillingTickets.id, ticket.id));
      const lots = await getLotBalances(tx, ticket.userId);
      return { settlement: { ticketId: ticket.id, status: "pending_usage", creditsCharged: 0, balance: totalBalance(lots) } };
    }
    const credits = kieToAppCredits(rawKie);
    const baseKey = `gen:${providerRunId}`;
    const { charged } = await debitCredits(tx, ticket.userId, {
      amount: credits, entryType: "debit_generation", idempotencyKey: baseKey,
      lotOrder: GENERATION_LOT_ORDER, allowNegative: true, refType: "generation", refId: baseKey,
      // Immutable rate snapshot on the charge (EST user-settled rule): the exact rational
      // recovery rate in effect at charge time travels with the ledger entry, so a later
      // catalog change never reprices debt this charge created.
      metadata: { actualKieCredits: rawKie, recoveryRatePerCredit: recoveryRatePerCredit() },
    });
    await tx.update(studioBillingTickets).set({ status: "settled", creditsCharged: charged, settledAt: new Date() }).where(eq(studioBillingTickets.id, ticket.id));
    // Creator usage reward accrues atomically with the charge (policy: creator-rewards.ts).
    if (charged > 0) {
      const [quote] = await tx.select({ workflowId: studioBillingQuotes.workflowId }).from(studioBillingQuotes).where(eq(studioBillingQuotes.id, ticket.quoteId));
      await accrueUsageReward(tx, { ticketId: ticket.id, payerId: ticket.userId, workflowId: quote?.workflowId ?? null, creditsCharged: charged });
    }
    const lots = await getLotBalances(tx, ticket.userId);
    if (totalBalance(lots) < 0) recoveryPlan = await planRecoveryAttempt(tx, ticket.userId);
    return { settlement: { ticketId: ticket.id, status: "settled", creditsCharged: charged, balance: totalBalance(lots) } };
  });
  // Automatic recovery runs AFTER commit (Stripe outside any tx) and never fails the settle.
  const plan = recoveryPlan as { attemptId: string } | null;
  if (plan) {
    try { await executeRecoveryAttempt(plan.attemptId); }
    catch (e) { console.error("[recovery] execution error", e); }
  }
  return result;
}

// Lazy one-time signup bonus: granted on first balance read / authorization once the user's
// email is verified. Idempotent via key signup_bonus:<userId>. No HTTP endpoint exists.
export async function ensureSignupBonus(userId: string) {
  const [user] = await db.select({ id: users.id, emailVerified: users.emailVerified }).from(users).where(eq(users.id, userId));
  if (!user?.emailVerified) return { applied: false };
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const applied = await applyEntry(tx, {
      userId, lot: "signup_bonus", amount: SIGNUP_BONUS_CREDITS, entryType: "grant_signup_bonus",
      idempotencyKey: `signup_bonus:${userId}`, refType: "signup",
      metadata: { note: "PRD 6.1: 30円分(約4クレジット)", lazy: true },
    });
    return { applied };
  });
}

export async function getBalanceSummary(userId: string) {
  await ensureSignupBonus(userId);
  const lots = await getLotBalances(db, userId);
  const balance = totalBalance(lots);
  return {
    balance,
    lots: { pack: lots.pack, plan: lots.plan, signupBonus: lots.signup_bonus },
    canGenerate: balance >= 0,
    purchasableBalance: lots.pack + lots.plan,
    creditYen: CREDIT_YEN,
  };
}

export async function getPlanState(userId: string) {
  const [row] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, userId));
  const active = row?.planKey && row.planCurrentPeriodEnd && row.planCurrentPeriodEnd > new Date();
  return {
    planKey: active ? row!.planKey : null,
    storageQuotaBytes: active ? PLANS[row!.planKey as keyof typeof PLANS]?.storageQuotaBytes ?? 0 : 0,
    activeUntil: active ? row!.planCurrentPeriodEnd : null,
    cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
    planGrantPending: row?.planGrantPending ?? false,
  };
}

export async function hasWorkflowPurchase(userId: string, workflowId: string): Promise<boolean> {
  // Credit-era purchases AND real-money entitlements both grant access, so the blur gate
  // (node-studio/access.ts) needs no change when cash checkout starts granting.
  const [row] = await db.select({ id: studioWorkflowPurchases.id }).from(studioWorkflowPurchases)
    .where(and(eq(studioWorkflowPurchases.buyerId, userId), eq(studioWorkflowPurchases.workflowId, workflowId)));
  if (row) return true;
  // Pre-migration compatibility (lead finding): studio_money_* may not exist on this
  // environment yet; skip the cash entitlement check instead of breaking the blur gate.
  if (!(await isMoneySchemaReady())) return false;
  try {
    const [ent] = await db.select({ id: studioMoneyEntitlements.id }).from(studioMoneyEntitlements)
      .where(and(eq(studioMoneyEntitlements.buyerId, userId), eq(studioMoneyEntitlements.workflowId, workflowId)));
    return Boolean(ent);
  } catch (e: any) {
    // Post-ready schema regression (dropped/altered table): invalidate the probe cache so
    // later calls fail closed on the probe, and deny the CASH entitlement answer (never
    // leaks paid content on a broken schema).
    if (pgSchemaErrorCode(e) === "42P01" || pgSchemaErrorCode(e) === "42703") { invalidateMoneySchemaCache(); return false; }
    throw e;
  }
}

export async function purchaseWorkflow(input: { workflowId: string; buyerId: string; sellerId: string; priceCredits: number }) {
  requireMarketplacePurchasesEnabled(); // before self/price/replay/DB access
  if (input.buyerId === input.sellerId) throw new BillingError("self_purchase", "自分のワークフローは購入できません。");
  const price = Math.floor(Number(input.priceCredits));
  if (!Number.isFinite(price) || price <= 0) throw new BillingError("invalid_price", "価格が不正です。");
  const key = `wf:${input.buyerId}:${input.workflowId}`;
  return db.transaction(async (tx) => {
    requireMarketplacePurchasesEnabled(); // fail closed before transaction effects
    await lockUser(tx, input.buyerId);
    requireMarketplacePurchasesEnabled(); // recheck after awaited buyer lock
    // Replay first: an existing entitlement returns before any balance check.
    const [existing] = await tx.select().from(studioWorkflowPurchases).where(eq(studioWorkflowPurchases.idempotencyKey, key));
    if (existing) {
      const lots = await getLotBalances(tx, input.buyerId);
      return { purchase: existing, alreadyOwned: true, balance: totalBalance(lots) };
    }
    const lots = await getLotBalances(tx, input.buyerId);
    if (totalBalance(lots) < 0) {
      throw new BillingError("balance_blocked", "クレジット残高がマイナスのため、購入できません。", 402);
    }
    const purchasable = lots.pack + lots.plan;
    if (purchasable < price) {
      // Bonus lot would cover it: the eligibility policy is UNRESOLVED - fail closed with an
      // explicit policy_unresolved signal, not a silently fixed exclusion rule.
      if (purchasable + lots.signup_bonus >= price && !BILLING_POLICY.marketplaceBonusEligible) {
        throw new BillingError("policy_unresolved", "無料クレジットを有料ワークフローの購入に使えるかは未決定です。クレジットを購入してください。", 402);
      }
      throw new BillingError("insufficient_credits", "購入に必要なクレジットが不足しています。", 402);
    }
    const [purchase] = await tx.insert(studioWorkflowPurchases).values({
      workflowId: input.workflowId, buyerId: input.buyerId, sellerId: input.sellerId,
      priceCredits: price,
      earningTenthsJpy: price * CREATOR_SHARE_TENTHS_PER_CREDIT,
      platformTenthsJpy: price * PLATFORM_SHARE_TENTHS_PER_CREDIT,
      idempotencyKey: key,
    }).returning();
    await debitCredits(tx, input.buyerId, {
      amount: price, entryType: "debit_workflow_purchase", idempotencyKey: key,
      lotOrder: PURCHASE_LOT_ORDER, allowNegative: false, refType: "workflow_purchase", refId: purchase.id,
      metadata: { workflowId: input.workflowId, sellerId: input.sellerId },
    });
    await tx.insert(studioCreatorEarningsLedger).values({
      creatorId: input.sellerId, entryType: "sale", amountTenthsJpy: purchase.earningTenthsJpy,
      purchaseId: purchase.id, idempotencyKey: `earn:${key}`,
    }).onConflictDoNothing({ target: studioCreatorEarningsLedger.idempotencyKey });
    await tx.insert(studioCreatorBalances).values({ creatorId: input.sellerId, balanceTenthsJpy: purchase.earningTenthsJpy })
      .onConflictDoUpdate({
        target: studioCreatorBalances.creatorId,
        set: { balanceTenthsJpy: sql`${studioCreatorBalances.balanceTenthsJpy} + ${purchase.earningTenthsJpy}`, updatedAt: new Date() },
      });
    const after = await getLotBalances(tx, input.buyerId);
    return { purchase, alreadyOwned: false, balance: totalBalance(after) };
  });
}

export async function listPurchases(userId: string) {
  return db.select().from(studioWorkflowPurchases)
    .where(eq(studioWorkflowPurchases.buyerId, userId)).orderBy(desc(studioWorkflowPurchases.createdAt)).limit(100);
}

export async function getCreatorEarnings(userId: string) {
  const [balance] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, userId));
  const entries = await db.select().from(studioCreatorEarningsLedger)
    .where(eq(studioCreatorEarningsLedger.creatorId, userId)).orderBy(desc(studioCreatorEarningsLedger.createdAt)).limit(50);
  // DCA cash accrual (80/20 cash, separate from the credit-era balance above). Exact
  // tenths of a yen; never merged with credit earnings. Pre-migration (42P01) the cash
  // totals report as absent (null), never zero-claimed.
  let cash: { cashTenthsJpy: number | null; cashHeldTenthsJpy?: number; cashWithdrawableTenthsJpy?: number; cashNextReleaseAt?: Date | string | null; cashEntries: unknown[] | null } = { cashTenthsJpy: null, cashEntries: null };
  try {
    const cashEntries = await db.select().from(studioCreatorCashLedger)
      .where(eq(studioCreatorCashLedger.creatorId, userId)).orderBy(desc(studioCreatorCashLedger.createdAt)).limit(50);
    // All-time total is a separate SQL SUM over EVERY owned ledger row: never derived
    // from the capped history window (lead integration finding 2026-11-05). PG SUM(int4)
    // returns int8, exact. Reject values outside the JSON number safe-integer range;
    // never silently round a creator cash balance. No float money math.
    // Owner policy (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G): sellers cannot
    // cash out until 2 weeks after the sale; a refund debits the seller (refunded rows
    // excluded from every bucket). Buckets computed in SQL over ALL owned rows, same
    // exactness rule as the all-time total. refunded_at is added by the additive refund
    // migration; pre-migration this whole cash block reports absent via the 42703 catch.
    const [tot] = await db.select({
      total: sql<string>`coalesce(sum(${studioCreatorCashLedger.creatorTenths}), 0)::bigint`,
      held: sql<string>`coalesce(sum(case when ${studioCreatorCashLedger.refundedAt} is null and ${studioCreatorCashLedger.createdAt} > now() - interval '14 days' then ${studioCreatorCashLedger.creatorTenths} else 0 end), 0)::bigint`,
      withdrawable: sql<string>`coalesce(sum(case when ${studioCreatorCashLedger.refundedAt} is null and ${studioCreatorCashLedger.createdAt} <= now() - interval '14 days' then ${studioCreatorCashLedger.creatorTenths} else 0 end), 0)::bigint`,
      nextRelease: sql<string>`min(case when ${studioCreatorCashLedger.refundedAt} is null and ${studioCreatorCashLedger.createdAt} > now() - interval '14 days' then ${studioCreatorCashLedger.createdAt} + interval '14 days' end)`,
    }).from(studioCreatorCashLedger).where(eq(studioCreatorCashLedger.creatorId, userId));
    const exactTotal = BigInt(tot?.total ?? 0);
    const exactHeld = BigInt(tot?.held ?? 0);
    const exactWithdrawable = BigInt(tot?.withdrawable ?? 0);
    for (const v of [exactTotal, exactHeld, exactWithdrawable]) {
      if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) throw new BillingError("creator_cash_total_out_of_range", "売上残高を正確に表示できません。", 503);
    }
    // All-time total excludes refunded rows: a refunded sale is no longer earnings.
    const exactNet = exactTotal - (await (async () => {
      const [r] = await db.select({ t: sql<string>`coalesce(sum(case when ${studioCreatorCashLedger.refundedAt} is not null then ${studioCreatorCashLedger.creatorTenths} else 0 end), 0)::bigint` })
        .from(studioCreatorCashLedger).where(eq(studioCreatorCashLedger.creatorId, userId));
      return BigInt(r?.t ?? 0);
    })());
    cash = {
      cashTenthsJpy: Number(exactNet),
      cashHeldTenthsJpy: Number(exactHeld),
      cashWithdrawableTenthsJpy: Number(exactWithdrawable),
      cashNextReleaseAt: tot?.nextRelease ?? null,
      cashEntries,
    };
  } catch (e: any) {
    if (pgSchemaErrorCode(e) !== "42P01" && pgSchemaErrorCode(e) !== "42703") throw e;
  }
  // Creator usage rewards (policy: creator-rewards.ts). Refunded tickets are excluded
  // via the ticket join, so reversals need no extra rows. Same 14-day hold convention
  // as cash sales; null (not zero) when the table predates the migration.
  let usageReward: { usageRewardTenthsJpy: number | null; usageRewardHeldTenthsJpy: number | null } = { usageRewardTenthsJpy: null, usageRewardHeldTenthsJpy: null };
  try {
    const [ur] = await db.select({
      total: sql<string>`coalesce(sum(${studioCreatorUsageRewards.amountTenthsJpy}), 0)::bigint`,
      held: sql<string>`coalesce(sum(case when ${studioCreatorUsageRewards.createdAt} > now() - interval '14 days' then ${studioCreatorUsageRewards.amountTenthsJpy} else 0 end), 0)::bigint`,
    }).from(studioCreatorUsageRewards)
      .innerJoin(studioBillingTickets, eq(studioCreatorUsageRewards.ticketId, studioBillingTickets.id))
      .where(and(eq(studioCreatorUsageRewards.creatorId, userId), ne(studioBillingTickets.status, "refunded")));
    const urTotal = BigInt(ur?.total ?? 0), urHeld = BigInt(ur?.held ?? 0);
    for (const v of [urTotal, urHeld]) {
      if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) throw new BillingError("usage_reward_total_out_of_range", "利用報酬を正確に表示できません。", 503);
    }
    usageReward = { usageRewardTenthsJpy: Number(urTotal), usageRewardHeldTenthsJpy: Number(urHeld) };
  } catch (e: any) {
    if (pgSchemaErrorCode(e) !== "42P01" && pgSchemaErrorCode(e) !== "42703") throw e;
  }
  return { balanceTenthsJpy: balance?.balanceTenthsJpy ?? 0, connectDetailsSubmitted: balance?.connectDetailsSubmitted ?? false, connectAccountExists: Boolean(balance?.stripeConnectAccountId), entries, ...cash, ...usageReward };
}

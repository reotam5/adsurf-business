import { limitGenerationQuote } from "./generation-limits.js";
import { planSalesEnabled } from "./plan-sale-catalog.js";
import { planValueEnabled, reserveImageAllowance, settleImageAllowance } from "./plan-value.js";
import { PLAN_VALUES, type ValuePlanKey } from "./plan-value-policy.js";
// BillingService: typed helper contract consumed by the backend execution adapter via DI.
// Final naming (lead/main 2026-11-04): quoteGeneration -> authorizeGeneration -> settleGeneration.
// authorizeGeneration performs NO deduction or hold (Reo 2026-11-02: no reservations).
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  studioBillingCustomers,
  studioBillingQuotes,
  studioBillingTickets,
  studioCreatorUsageRewards,
  studioCreatorBalances,
  studioMoneyEntitlements,
  studioWorkflowPurchases,
} from "../db/node-billing-schema.js";
import { users } from "../db/schema.js";
import { QUOTE_TTL_MS, kieToAppCredits } from "./catalog.js";
import {
  GENERATION_LOT_ORDER,
  PURCHASE_LOT_ORDER,
  applyEntry,
  debitCredits,
  getLotBalances,
  refundByBaseKey,
  totalBalance,
  type Lot,
} from "./ledger.js";
import { invalidateMoneySchemaCache, isMoneySchemaReady, pgSchemaErrorCode } from "./money-stripe.js";
import { BillingError } from "./errors.js";
import { snapshotRewardBasis } from "./reward-basis.js";
import { accrueUsageReward } from "./creator-rewards.js";

// Binding fields are REQUIRED (security/backend 2026-11-04): the backend /quote derives
// providerCredits from its own server catalog for this exact workflow/node/model/params
// context, and /run must authorize with the same four values or every run fails closed.
export type QuoteInput = {
  userId: string;
  workflowId: string;
  nodeId: string;
  modelId: string;
  providerCredits: number;
  parametersHash: string;

  // True only for declared unknown-cost models (estimate.exact === false): a zero estimate is a valid quote.
  allowZeroEstimate?: boolean;
};

export type QuoteResult = {
  quote: { id: string; credits: number; kieCredits: number; expiresAt: Date; modelId?: string };
};

// Backend /run MUST pass workflowId, nodeId, modelId, parametersHash from its own
// server-side run context (all four required). authorizeGeneration enforces strict
// symmetric equality with the stored quote: any mismatch, including a quote that lacks
// a value the run carries, -> 409 quote_mismatch. There is no omission bypass.
export type AuthorizeInput = {
  userId: string;
  quoteId: string;
  idempotencyKey: string;
  workflowId: string;
  nodeId: string;
  modelId: string;
  parametersHash: string;
  expectedImageCount?: number;
};

export type TicketStatus = "open" | "settled" | "refunded" | "pending_usage" | "cancelled";

export type AuthorizeResult = { ticket: { id: string; quoteId: string; status: TicketStatus } };

export type SettleInput = {
  ticketId: string;
  outcome: "succeeded" | "failed";
  actualKieCredits?: number;
  providerRunId?: string;
  successfulImages?: number;
};

export type SettleResult = {
  settlement: { ticketId: string; status: TicketStatus; creditsCharged: number; balance: number };
};

async function lockUser(tx: any, userId: string) {
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!u) throw new BillingError("user_not_found", "ユーザーが見つかりません。", 404);
}

export async function quoteGeneration(input: QuoteInput): Promise<QuoteResult> {
  const kie = Math.ceil(Number(input.providerCredits));
  // Unknown-cost quotes (settled rule: verified formula but billable quantity unknown
  // pre-run) may carry a ZERO estimate; settle charges the actual server-verified usage.
  // Any other non-positive estimate still fails closed.
  if (!Number.isFinite(kie) || kie < 0 || (kie === 0 && !input.allowZeroEstimate))
    throw new BillingError("invalid_quote", "見積もりのKIEクレジットが不正です。");
  const credits = kie === 0 ? 0 : kieToAppCredits(kie);
  await limitGenerationQuote(input.userId);
  const [quote] = await db
    .insert(studioBillingQuotes)
    .values({
      userId: input.userId,
      workflowId: input.workflowId,
      nodeId: input.nodeId,
      modelId: input.modelId,
      kieCredits: kie,
      credits,
      parametersHash: input.parametersHash,
      expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
    })
    .returning();
  return {
    quote: {
      id: quote.id,
      credits: quote.credits,
      kieCredits: quote.kieCredits,
      expiresAt: quote.expiresAt,
      modelId: quote.modelId ?? undefined,
    },
  };
}

// Pre-flight only, holds zero credits. Idempotent REPLAY returns the existing ticket first
// (safe retry, not a new execution) and verifies the key belongs to this user+quote.
// New authorizations require a valid unexpired quote and a non-negative balance.
// NOTE: does not bound concurrent-run exposure; user question 2026-11-02 15:47 unanswered.
export async function authorizeGeneration(input: AuthorizeInput): Promise<AuthorizeResult> {
  if (planSalesEnabled(input.userId)) {
    const { refreshPlanSaleCredits } = await import("./plan-sale-credits.js");
    await refreshPlanSaleCredits(input.userId);
  }

  await ensureSignupBonus(input.userId); // compatibility no-op; historical signup lots remain usable
  return db.transaction(async (tx) => {
    await lockUser(tx, input.userId);
    // DEL fence (authority): shared deletion advisory + durable tombstone
    // INSIDE the authorization transaction, after the user billing lock.
    // No new paid ticket may be admitted to an account being deleted or
    // already deleted; the deletion flow's locked blocker recheck serializes
    // against this check, so an admitted generation is always settled before
    // the user scrub can commit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${input.userId}))`);
    {
      const delRows = (await tx.execute(
        sql`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${input.userId}`,
      )) as any[];
      const del = Array.isArray(delRows) ? delRows[0] : (delRows as any)?.rows?.[0];
      if (del?.state === "deleting")
        throw new BillingError("account_deleting", "アカウント削除の処理中のため、新しい生成を開始できません。", 409);
      if (del?.state === "done")
        throw new BillingError("account_already_deleted", "このアカウントは既に削除されています。", 410);
    }
    const [existing] = await tx
      .select()
      .from(studioBillingTickets)
      .where(eq(studioBillingTickets.idempotencyKey, input.idempotencyKey));
    if (existing) {
      if (existing.userId !== input.userId || existing.quoteId !== input.quoteId) {
        throw new BillingError("idempotency_key_conflict", "この冪等キーは別の実行で使用されています。", 409);
      }

      return { ticket: { id: existing.id, quoteId: existing.quoteId, status: existing.status as TicketStatus } };
    }

    const lots = await getLotBalances(tx, input.userId);
    if (totalBalance(lots) < 0)
      throw new BillingError(
        "balance_blocked",
        "クレジット残高がマイナスのため、新しい生成を開始できません。クレジットを購入してください。",
        402,
      );
    const [quote] = await tx
      .select()
      .from(studioBillingQuotes)
      .where(and(eq(studioBillingQuotes.id, input.quoteId), eq(studioBillingQuotes.userId, input.userId)));
    if (!quote) throw new BillingError("quote_not_found", "見積もりが見つかりません。", 404);
    if (quote.expiresAt < new Date())
      throw new BillingError("quote_expired", "見積もりの有効期限が切れています。再度見積もりしてください。", 409);
    // Quote binding: execution must match the quoted workflow/node/model/params exactly,
    // symmetric and fail-closed (a stored null never matches a provided value).
    const bindingMismatch =
      (quote.workflowId ?? null) !== input.workflowId ||
      (quote.nodeId ?? null) !== input.nodeId ||
      (quote.modelId ?? null) !== input.modelId ||
      (quote.parametersHash ?? null) !== input.parametersHash;
    if (bindingMismatch)
      throw new BillingError("quote_mismatch", "実行内容が見積もりと一致しません。再度見積もりしてください。", 409);
    const [ticket] = await tx
      .insert(studioBillingTickets)
      .values({
        quoteId: quote.id,
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
      })
      .returning();
    await reserveImageAllowance(tx, {
      userId: input.userId,
      ticketId: ticket.id,
      modelId: input.modelId,
      requested: input.expectedImageCount ?? 0,
      balance: totalBalance(lots),
    });
    await snapshotRewardBasis(tx, ticket.id);
    return { ticket: { id: ticket.id, quoteId: ticket.quoteId, status: ticket.status as TicketStatus } };
  });
}

// Charge actual server-verified KIE usage on success (may take balance negative);
// full refund exactly once on failure. Unknown usage -> pending_usage, never a guessed bill.
// Transitions: open -> settled | refunded | pending_usage; pending_usage -> settled | refunded;
// settled -> refunded (once, when a late failure arrives); refunded is terminal.
// providerRunId binds on first settle that carries it; a later mismatch is rejected.
export async function settleGeneration(input: SettleInput): Promise<SettleResult> {
  const result: SettleResult = await db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(studioBillingTickets)
      .where(eq(studioBillingTickets.id, input.ticketId))
      .for("no key update");
    if (!ticket) throw new BillingError("ticket_not_found", "実行チケットが見つかりません。", 404);
    await lockUser(tx, ticket.userId); // serialize per account before any lot mutation
    if (ticket.providerRunId && input.providerRunId && ticket.providerRunId !== input.providerRunId) {
      throw new BillingError("provider_run_mismatch", "プロバイダ実行IDが一致しません。", 409);
    }

    // Cross-ticket uniqueness checked BEFORE binding, so a reused run id is a clean 409,
    // not a unique-constraint 500 (the DB unique index remains as backstop).
    const incomingRunId = input.providerRunId ?? ticket.providerRunId;
    if (incomingRunId) {
      const [other] = await tx
        .select({ id: studioBillingTickets.id })
        .from(studioBillingTickets)
        .where(eq(studioBillingTickets.providerRunId, incomingRunId));
      if (other && other.id !== ticket.id) {
        throw new BillingError("provider_run_already_charged", "このプロバイダ実行は別のチケットで処理済みです。", 409);
      }
    }

    if (input.providerRunId && !ticket.providerRunId) {
      try {
        await tx
          .update(studioBillingTickets)
          .set({ providerRunId: input.providerRunId })
          .where(eq(studioBillingTickets.id, ticket.id));
      } catch (e: any) {
        if (e?.code === "23505" || e?.cause?.code === "23505")
          throw new BillingError(
            "provider_run_already_charged",
            "このプロバイダ実行は別のチケットで処理済みです。",
            409,
          );
        throw e;
      }

      ticket.providerRunId = input.providerRunId;
    }

    const currentCharged = ticket.creditsCharged ?? 0;
    const allowance = await settleImageAllowance(tx, input);

    if (input.outcome === "failed") {
      if (ticket.status === "refunded") {
        const lots = await getLotBalances(tx, ticket.userId);
        return {
          settlement: { ticketId: ticket.id, status: "refunded", creditsCharged: 0, balance: totalBalance(lots) },
        };
      }

      // Refund under both candidate base keys (providerRunId may have arrived after charging).
      let refunded = await refundByBaseKey(tx, ticket.userId, `gen:${ticket.id}`);
      if (ticket.providerRunId) refunded += await refundByBaseKey(tx, ticket.userId, `gen:${ticket.providerRunId}`);
      await tx
        .update(studioBillingTickets)
        .set({ status: "refunded", creditsCharged: 0, settledAt: new Date() })
        .where(eq(studioBillingTickets.id, ticket.id));
      const lots = await getLotBalances(tx, ticket.userId);
      return {
        settlement: { ticketId: ticket.id, status: "refunded", creditsCharged: 0, balance: totalBalance(lots) },
      };
    }

    // outcome === "succeeded"
    if (ticket.status === "settled") {
      const lots = await getLotBalances(tx, ticket.userId);
      return {
        settlement: {
          ticketId: ticket.id,
          status: "settled",
          creditsCharged: currentCharged,
          balance: totalBalance(lots),
        },
      };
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
    if (allowance?.allFree) {
      await tx
        .update(studioBillingTickets)
        .set({ status: "settled", creditsCharged: 0, settledAt: new Date() })
        .where(eq(studioBillingTickets.id, ticket.id));
      const lots = await getLotBalances(tx, ticket.userId);
      return {
        settlement: {
          ticketId: ticket.id,
          status: "settled" as TicketStatus,
          creditsCharged: 0,
          balance: totalBalance(lots),
        },
      };
    }

    const usage = allowance ? allowance.paidKieCredits : input.actualKieCredits;
    const rawKie = allowance?.pending || usage == null ? NaN : Number(usage);
    if (!Number.isFinite(rawKie) || rawKie < 0) {
      await tx
        .update(studioBillingTickets)
        .set({ status: "pending_usage" })
        .where(eq(studioBillingTickets.id, ticket.id));
      const lots = await getLotBalances(tx, ticket.userId);
      return {
        settlement: { ticketId: ticket.id, status: "pending_usage", creditsCharged: 0, balance: totalBalance(lots) },
      };
    }

    const credits = kieToAppCredits(rawKie);
    const baseKey = `gen:${providerRunId}`;
    const { charged } = await debitCredits(tx, ticket.userId, {
      amount: credits,
      entryType: "debit_generation",
      idempotencyKey: baseKey,
      lotOrder: GENERATION_LOT_ORDER,
      allowNegative: true,
      refType: "generation",
      refId: baseKey,
      metadata: { actualKieCredits: rawKie },
    });
    await tx
      .update(studioBillingTickets)
      .set({ status: "settled", creditsCharged: charged, settledAt: new Date() })
      .where(eq(studioBillingTickets.id, ticket.id));
    // Creator usage reward accrues atomically with the charge (policy: creator-rewards.ts).
    if (charged > 0) {
      const [quote] = await tx
        .select({ workflowId: studioBillingQuotes.workflowId })
        .from(studioBillingQuotes)
        .where(eq(studioBillingQuotes.id, ticket.quoteId));
      await accrueUsageReward(tx, {
        ticketId: ticket.id,
        payerId: ticket.userId,
        workflowId: quote?.workflowId ?? null,
        creditsCharged: charged,
      });
    }

    const lots = await getLotBalances(tx, ticket.userId);
    return {
      settlement: { ticketId: ticket.id, status: "settled", creditsCharged: charged, balance: totalBalance(lots) },
    };
  });
  return result;
}

// Future onboarding giveaways removed. Keep compatibility entry point and historical lots.
export async function ensureSignupBonus(_userId: string) {
  return { applied: false };
}

export async function getBalanceSummary(userId: string) {
  if (planSalesEnabled(userId)) {
    const { refreshPlanSaleCredits } = await import("./plan-sale-credits.js");
    await refreshPlanSaleCredits(userId);
  }

  await ensureSignupBonus(userId);
  const lots = await getLotBalances(db, userId);
  const balance = totalBalance(lots);
  return {
    balance,
    lots: { pack: lots.pack, plan: lots.plan, signupBonus: lots.signup_bonus },
    canGenerate: balance >= 0,
    purchasableBalance: lots.pack + lots.plan,
  };
}

export async function getPlanState(userId: string) {
  const [row] = await db.select().from(studioBillingCustomers).where(eq(studioBillingCustomers.userId, userId));
  const active = row?.planKey && row.planCurrentPeriodEnd && row.planCurrentPeriodEnd > new Date();
  return {
    planKey: active ? row!.planKey : null,
    storageQuotaBytes: active
      ? planValueEnabled(userId)
        ? (PLAN_VALUES[row!.planKey as ValuePlanKey]?.storageBytes ?? 0)
        : ({ plan_intro: 10, plan_mid: 30, plan_pro: 100 }[row!.planKey as ValuePlanKey] ?? 0) * 1024 ** 3
      : 0,
    activeUntil: active ? row!.planCurrentPeriodEnd : null,
    cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
    planGrantPending: row?.planGrantPending ?? false,
  };
}

export async function hasWorkflowPurchase(userId: string, workflowId: string): Promise<boolean> {
  // Credit-era purchases AND real-money entitlements both grant access, so the blur gate
  // (node-studio/access.ts) needs no change when cash checkout starts granting.
  const [row] = await db
    .select({ id: studioWorkflowPurchases.id })
    .from(studioWorkflowPurchases)
    .where(and(eq(studioWorkflowPurchases.buyerId, userId), eq(studioWorkflowPurchases.workflowId, workflowId)));
  if (row) return true;
  // Pre-migration compatibility (lead finding): studio_money_* may not exist on this
  // environment yet; skip the cash entitlement check instead of breaking the blur gate.
  if (!(await isMoneySchemaReady())) return false;
  try {
    const [ent] = await db
      .select({ id: studioMoneyEntitlements.id })
      .from(studioMoneyEntitlements)
      .where(and(eq(studioMoneyEntitlements.buyerId, userId), eq(studioMoneyEntitlements.workflowId, workflowId)));
    return Boolean(ent);
  } catch (e: any) {
    // Post-ready schema regression (dropped/altered table): invalidate the probe cache so
    // later calls fail closed on the probe, and deny the CASH entitlement answer (never
    // leaks paid content on a broken schema).
    if (pgSchemaErrorCode(e) === "42P01" || pgSchemaErrorCode(e) === "42703") {
      invalidateMoneySchemaCache();
      return false;
    }

    throw e;
  }
}

export async function purchaseWorkflow(_input: {
  workflowId: string;
  buyerId: string;
  sellerId: string;
  priceCredits: number;
}): Promise<any> {
  throw new BillingError("workflow_sales_removed", "ワークフローの販売は終了しました。", 410);
}

export async function listPurchases(userId: string) {
  return db
    .select()
    .from(studioWorkflowPurchases)
    .where(eq(studioWorkflowPurchases.buyerId, userId))
    .orderBy(desc(studioWorkflowPurchases.createdAt))
    .limit(100);
}

export async function getCreatorEarnings(userId: string) {
  const [balance] = await db.select().from(studioCreatorBalances).where(eq(studioCreatorBalances.creatorId, userId));
  const { getCreatorUsdPayoutEarnings } = await import("./creator-payout-earnings.js");
  const usd = await getCreatorUsdPayoutEarnings(userId);
  return {
    ...usd,
    usageRewardGrossUsdMicros: usd.grossAccruedUsdMicros,
    usageRewardHeldGrossUsdMicros: usd.heldUsdMicros,
    connectDetailsSubmitted: balance?.connectDetailsSubmitted ?? false,
    connectAccountExists: Boolean(balance?.stripeConnectAccountId),
  };
}

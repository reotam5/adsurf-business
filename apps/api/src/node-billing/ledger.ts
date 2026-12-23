// Append-only credit ledger core. All mutations run inside one transaction with a
// FOR UPDATE lock on the user row (serialization convention from legacy credit-reservations.ts).
// Idempotency: studio_billing_ledger.idempotency_key is UNIQUE; every mutation inserts with
// onConflictDoNothing and treats a conflict as "already applied".
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { studioBillingLedger, studioBillingLots } from "../db/node-billing-schema.js";
import { BillingError } from "./errors.js";

export type Lot = "signup_bonus" | "pack" | "plan";

export const LOTS: Lot[] = ["signup_bonus", "pack", "plan"];
// Generation draws plan (refreshes monthly) -> bonus -> pack.
export const GENERATION_LOT_ORDER: Lot[] = ["plan", "signup_bonus", "pack"];
// Purchases draw plan -> pack only. signup_bonus excluded: marketplace eligibility of
// free/bonus credits is UNRESOLVED and fails closed (BILLING_POLICY.marketplaceBonusEligible).
export const PURCHASE_LOT_ORDER: Lot[] = ["plan", "pack"];

export type Executor = any;

async function lockUser(tx: Executor, userId: string) {
  const [row] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!row) throw new BillingError("user_not_found", "ユーザーが見つかりません。", 404);
}

export async function getLotBalances(executor: Executor, userId: string): Promise<Record<Lot, number>> {
  const rows = await executor
    .select({ lot: studioBillingLots.lot, balance: studioBillingLots.balance })
    .from(studioBillingLots)
    .where(eq(studioBillingLots.userId, userId));
  const out: Record<Lot, number> = { signup_bonus: 0, pack: 0, plan: 0 };
  for (const r of rows) if (r.lot in out) out[r.lot as Lot] = Number(r.balance);
  return out;
}

export const totalBalance = (lots: Record<Lot, number>) => lots.signup_bonus + lots.pack + lots.plan;

type EntryInput = {
  userId: string;
  lot: Lot;
  amount: number; // signed
  entryType: string;
  idempotencyKey: string;
  refType?: string;
  refId?: string;
  reversalOf?: string;
  metadata?: Record<string, unknown>;
};

// Returns true when the entry was applied, false when the idempotency key already existed.
export async function applyEntry(tx: Executor, input: EntryInput): Promise<boolean> {
  const inserted = await tx
    .insert(studioBillingLedger)
    .values({
      userId: input.userId,
      lot: input.lot,
      amount: input.amount,
      entryType: input.entryType,
      idempotencyKey: input.idempotencyKey,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      reversalOf: input.reversalOf ?? null,
      metadata: input.metadata ?? null,
    })
    .onConflictDoNothing({ target: studioBillingLedger.idempotencyKey })
    .returning({ id: studioBillingLedger.id });
  if (!inserted.length) return false;
  await tx
    .insert(studioBillingLots)
    .values({ userId: input.userId, lot: input.lot, balance: input.amount })
    .onConflictDoUpdate({
      target: [studioBillingLots.userId, studioBillingLots.lot],
      set: { balance: sql`${studioBillingLots.balance} + ${input.amount}`, updatedAt: new Date() },
    });
  return true;
}

export async function grantCredits(userId: string, opts: Omit<EntryInput, "userId"> & { amount: number }) {
  if (opts.amount <= 0) throw new BillingError("invalid_amount", "付与クレジットが不正です。");
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const applied = await applyEntry(tx, { ...opts, userId });
    return { applied, lots: await getLotBalances(tx, userId) };
  });
}

// Debit `amount` across lots in `order`. Allocation is computed ONCE (one combined entry per
// lot, negative overflow folded into the pack entry - never a second same-key insert), and a
// retry reads back the existing entries instead of redistributing across changed balances.
// Negative overflow lands on the pack lot only (actual-usage generation - Reo 2026-11-02).
// Caller must hold the user-row FOR UPDATE lock (serialize per account).
export async function debitCredits(
  tx: Executor,
  userId: string,
  opts: {
    amount: number;
    entryType: string;
    idempotencyKey: string;
    lotOrder: Lot[];
    allowNegative?: boolean;
    refType?: string;
    refId?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ applied: boolean; charged: number }> {
  // Stable retry: exact keys only (never LIKE - provider ids can contain _ or % wildcards).
  const existing = await tx
    .select({ amount: studioBillingLedger.amount })
    .from(studioBillingLedger)
    .where(
      and(
        eq(studioBillingLedger.userId, userId),
        inArray(
          studioBillingLedger.idempotencyKey,
          LOTS.map((l) => `${opts.idempotencyKey}:${l}`),
        ),
      ),
    );
  if (existing.length) {
    return {
      applied: false,
      charged: existing.reduce((sum: number, r: any) => sum + Math.abs(Math.min(Number(r.amount), 0)), 0),
    };
  }

  const lots = await getLotBalances(tx, userId);
  // One allocation pass: lot -> combined debit (overflow merged into pack).
  const allocation = new Map<Lot, number>();
  let remaining = opts.amount;
  for (const lot of opts.lotOrder) {
    if (remaining <= 0) break;
    const take = Math.min(Math.max(lots[lot], 0), remaining);
    if (take > 0) {
      allocation.set(lot, take);
      remaining -= take;
    }
  }

  if (remaining > 0) {
    if (!opts.allowNegative) throw new BillingError("insufficient_credits", "クレジットが不足しています。", 402);
    allocation.set("pack", (allocation.get("pack") ?? 0) + remaining);
  }

  let anyApplied = false;
  for (const [lot, take] of allocation) {
    const applied = await applyEntry(tx, {
      userId,
      lot,
      amount: -take,
      entryType: opts.entryType,
      idempotencyKey: `${opts.idempotencyKey}:${lot}`,
      refType: opts.refType,
      refId: opts.refId,
      metadata: take > Math.max(lots[lot], 0) ? { ...(opts.metadata ?? {}), negativeOverflow: true } : opts.metadata,
    });
    anyApplied = anyApplied || applied;
  }

  return { applied: anyApplied, charged: opts.amount };
}

// Refund every debit entry made under `${baseKey}:*`, exactly once per entry.
export async function refundByBaseKey(tx: Executor, userId: string, baseKey: string, refType = "reversal") {
  const entries = await tx
    .select({
      id: studioBillingLedger.id,
      idempotencyKey: studioBillingLedger.idempotencyKey,
      lot: studioBillingLedger.lot,
      amount: studioBillingLedger.amount,
    })
    .from(studioBillingLedger)
    .where(
      and(
        eq(studioBillingLedger.userId, userId),
        inArray(
          studioBillingLedger.idempotencyKey,
          LOTS.map((l) => `${baseKey}:${l}`),
        ),
        sql`${studioBillingLedger.amount} < 0`,
      ),
    );
  let refunded = 0;
  for (const e of entries) {
    const applied = await applyEntry(tx, {
      userId,
      lot: e.lot as Lot,
      amount: -e.amount,
      entryType: "refund_generation",
      idempotencyKey: `refund:${e.idempotencyKey}`,
      refType,
      refId: baseKey,
      reversalOf: e.id,
    });
    if (applied) refunded += -e.amount;
  }

  return refunded;
}

// Plan cycle grant with reset semantics (provisional read of PRD "毎月更新"; policy UNRESOLVED).
// Applies the signed delta so the plan lot equals planAmount after the grant.
export async function resetPlanLot(
  userId: string,
  planAmount: number,
  idempotencyKey: string,
  refId?: string,
  metadata?: Record<string, unknown>,
) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const lots = await getLotBalances(tx, userId);
    // Settled rule: carried negative debt OFFSETS the monthly grant (it is never forgiven),
    // while positive leftovers do not roll over. -5 -> +165 (ends 160); 50 -> +115 (ends 165).
    const delta = planAmount - Math.max(lots.plan, 0);
    // Always record the cycle marker, even at delta 0: the idempotency key is what stops a
    // later replay of the same cycle from granting again after the user has spent credits.
    const applied = await applyEntry(tx, {
      userId,
      lot: "plan",
      amount: delta,
      entryType: "grant_plan_monthly",
      idempotencyKey,
      refType: "plan_cycle",
      refId,
      metadata: { ...(metadata ?? {}), delta, debtOffset: lots.plan < 0 ? -lots.plan : 0 },
    });
    return { applied, lots: await getLotBalances(tx, userId) };
  });
}

// CRD: grant + a dependent write in ONE transaction under the standard user lock. `then`
// runs in the same tx only after the idempotent entry insert (applied=false when the
// idempotency key already existed), so state that must track the grant (e.g. a checkout
// intent flipping to completed) commits or rolls back together with the ledger entry.
export async function grantCreditsThen(
  userId: string,
  opts: Omit<EntryInput, "userId"> & { amount: number },
  then: (tx: Executor, applied: boolean) => Promise<void>,
) {
  if (opts.amount <= 0) throw new BillingError("invalid_amount", "付与クレジットが不正です。");
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const applied = await applyEntry(tx, { ...opts, userId });
    await then(tx, applied);
    return { applied, lots: await getLotBalances(tx, userId) };
  });
}

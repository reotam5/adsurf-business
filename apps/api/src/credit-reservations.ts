import { and, asc, eq, gt, lt, or, sql } from "drizzle-orm";
import { db } from "./db/index.js";
import { creditLedger, users } from "./db/schema.js";

type CreditReservation = {
  userId: string;
  projectId?: string | null;
  generationId?: string | null;
  amount: number;
  kind: string;
  description: string;
  idempotencyKey: string;
};

type CreditSettlement = {
  userId: string;
  projectId?: string | null;
  generationId?: string | null;
  reservationKey: string;
  chargeAmount: number;
  kind: string;
  description: string;
  idempotencyKey: string;
};

async function availableBalance(executor: any, userId: string) {
  const [row] = await executor.select({
    total: sql<number>`
      coalesce(sum(${creditLedger.amount}) filter (where coalesce(${creditLedger.creditBucket}, 'pack') = 'pack'), 0)
      + coalesce(sum(${creditLedger.amount}) filter (
        where ${creditLedger.creditBucket} = 'monthly' and ${creditLedger.expiresAt} > now()
      ), 0)
    `,
  }).from(creditLedger).where(eq(creditLedger.userId, userId));
  return Number(row?.total ?? 0);
}

async function bucketBalances(executor: any, userId: string) {
  const [packRow] = await executor.select({
    total: sql<number>`coalesce(sum(${creditLedger.amount}), 0)`,
  }).from(creditLedger).where(and(
    eq(creditLedger.userId, userId),
    sql`coalesce(${creditLedger.creditBucket}, 'pack') = 'pack'`,
  ));
  const monthlyRows = await executor.select({
    expiresAt: creditLedger.expiresAt,
    total: sql<number>`coalesce(sum(${creditLedger.amount}), 0)`,
  }).from(creditLedger).where(and(
    eq(creditLedger.userId, userId),
    eq(creditLedger.creditBucket, "monthly"),
    gt(creditLedger.expiresAt, new Date()),
  )).groupBy(creditLedger.expiresAt).orderBy(asc(creditLedger.expiresAt));
  return {
    pack: Number(packRow?.total ?? 0),
    monthly: monthlyRows.map((row: any) => ({ expiresAt: row.expiresAt as Date, amount: Number(row.total ?? 0) })),
  };
}

export async function getAvailableCreditBalance(userId: string) {
  return availableBalance(db, userId);
}

export async function reserveCredits(input: CreditReservation) {
  return db.transaction(tx=>reserveCreditsInTransaction(tx,input));
}

export async function reserveCreditsInTransaction(tx:any,input:CreditReservation){
  const amount = Math.max(0, Math.ceil(Number(input.amount) || 0));

    // Serialize billable actions per account so concurrent requests cannot
    // reserve the same pack or monthly credits twice.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("update");

    const [existing] = await tx.select({ id: creditLedger.id }).from(creditLedger)
      .where(or(
        eq(creditLedger.idempotencyKey, input.idempotencyKey),
        eq(creditLedger.reservationKey, input.idempotencyKey),
      )).limit(1);
    const balance = await availableBalance(tx, input.userId);
    if (existing) return { ok: true as const, balance, alreadyReserved: true };
    if (!amount) return { ok: true as const, balance, alreadyReserved: false };
    if (balance < amount) return { ok: false as const, balance, required: amount };

    const buckets = await bucketBalances(tx, input.userId);
    let remaining = amount;
    const allocations: { creditBucket: string; expiresAt: Date | null; amount: number }[] = [];

    const fromPack = Math.min(remaining, Math.max(0, buckets.pack));
    if (fromPack) {
      allocations.push({ creditBucket: "pack", expiresAt: null, amount: fromPack });
      remaining -= fromPack;
    }
    for (const bucket of buckets.monthly) {
      if (remaining <= 0) break;
      const fromMonthly = Math.min(remaining, Math.max(0, bucket.amount));
      if (!fromMonthly) continue;
      allocations.push({ creditBucket: "monthly", expiresAt: bucket.expiresAt, amount: fromMonthly });
      remaining -= fromMonthly;
    }

    if (remaining > 0) {
      // A negative pack balance is a debt from a provider charge that exceeded
      // its estimate. Never use expired monthly credits to cover it.
      return { ok: false as const, balance, required: amount };
    }

    for (let i = 0; i < allocations.length; i++) {
      const allocation = allocations[i];
      await tx.insert(creditLedger).values({
        userId: input.userId,
        projectId: input.projectId ?? null,
        generationId: input.generationId ?? null,
        amount: -allocation.amount,
        kind: input.kind,
        creditBucket: allocation.creditBucket,
        expiresAt: allocation.expiresAt,
        reservationKey: input.idempotencyKey,
        description: input.description,
        idempotencyKey: allocations.length === 1 ? input.idempotencyKey : `${input.idempotencyKey}:${allocation.creditBucket}:${i}`,
      });
    }
    return { ok: true as const, balance: balance - amount, alreadyReserved: false };

}

export async function settleReservedCredits(input: CreditSettlement) {
  const charge = Math.max(0, Math.ceil(Number(input.chargeAmount) || 0));

  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("update");
    const [settled] = await tx.select({ id: creditLedger.id }).from(creditLedger)
      .where(or(
        eq(creditLedger.idempotencyKey, input.idempotencyKey),
        and(eq(creditLedger.reservationKey, input.reservationKey), eq(creditLedger.amount, 0)),
      )).limit(1);
    if (settled) return { balance: await availableBalance(tx, input.userId), alreadySettled: true };

    const reservations = await tx.select({
      amount: creditLedger.amount,
      creditBucket: creditLedger.creditBucket,
      expiresAt: creditLedger.expiresAt,
    }).from(creditLedger).where(and(
      eq(creditLedger.userId, input.userId),
      lt(creditLedger.amount, 0),
      or(
        eq(creditLedger.reservationKey, input.reservationKey),
        eq(creditLedger.idempotencyKey, input.reservationKey),
      ),
    ));

    const reserved = reservations.reduce((sum: number, row: any) => sum - Number(row.amount), 0);
    let refundRemaining = Math.max(0, reserved - charge);
    // Unused monthly credits are restored first; pack credits were consumed
    // before them and therefore remain consumed until monthly use is undone.
    const refundSources = [...reservations].sort((a: any, b: any) => {
      const rank = (row: any) => row.creditBucket === "monthly" ? 0 : 1;
      const rankDiff = rank(a) - rank(b);
      if (rankDiff) return rankDiff;
      return new Date(b.expiresAt ?? 0).getTime() - new Date(a.expiresAt ?? 0).getTime();
    });
    let adjustmentIndex = 0;
    for (const row of refundSources as any[]) {
      if (!refundRemaining) break;
      const amount = Math.min(refundRemaining, -Number(row.amount));
      if (!amount) continue;
      await tx.insert(creditLedger).values({
        userId: input.userId,
        projectId: input.projectId ?? null,
        generationId: input.generationId ?? null,
        amount,
        kind: input.kind,
        creditBucket: row.creditBucket ?? "pack",
        expiresAt: row.creditBucket === "monthly" ? row.expiresAt : null,
        reservationKey: input.reservationKey,
        description: input.description,
        idempotencyKey: `${input.idempotencyKey}:refund:${adjustmentIndex++}`,
      });
      refundRemaining -= amount;
    }

    let overage = Math.max(0, charge - reserved);
    if (overage) {
      const buckets = await bucketBalances(tx, input.userId);
      const charges: { creditBucket: string; expiresAt: Date | null; amount: number }[] = [];
      const fromPack = Math.min(overage, Math.max(0, buckets.pack));
      if (fromPack) {
        charges.push({ creditBucket: "pack", expiresAt: null, amount: fromPack });
        overage -= fromPack;
      }
      for (const bucket of buckets.monthly) {
        if (!overage) break;
        const fromMonthly = Math.min(overage, Math.max(0, bucket.amount));
        if (!fromMonthly) continue;
        charges.push({ creditBucket: "monthly", expiresAt: bucket.expiresAt, amount: fromMonthly });
        overage -= fromMonthly;
      }
      // Preserve the actual provider charge even if it exceeds all remaining
      // credits; the deficit is carried as pack debt and offsets future packs.
      if (overage) charges.push({ creditBucket: "pack", expiresAt: null, amount: overage });
      for (let i = 0; i < charges.length; i++) {
        const item = charges[i];
        await tx.insert(creditLedger).values({
          userId: input.userId,
          projectId: input.projectId ?? null,
          generationId: input.generationId ?? null,
          amount: -item.amount,
          kind: input.kind,
          creditBucket: item.creditBucket,
          expiresAt: item.expiresAt,
          description: input.description,
          idempotencyKey: `${input.idempotencyKey}:overage:${i}`,
        });
      }
    }

    // The zero-value marker makes a no-op settlement idempotent too.
    await tx.insert(creditLedger).values({
      userId: input.userId,
      projectId: input.projectId ?? null,
      generationId: input.generationId ?? null,
      amount: 0,
      kind: input.kind,
      creditBucket: "pack",
      reservationKey: input.reservationKey,
      description: input.description,
      idempotencyKey: input.idempotencyKey,
    });
    return { balance: await availableBalance(tx, input.userId), alreadySettled: false };
  });
}

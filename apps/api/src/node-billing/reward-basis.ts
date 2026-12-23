// CANDIDATE - NOT ACTIVATED. Isolated source preparation only; HIS is the sole integrator.
//
// Reward credit-value basis: SETTLED by the owner 2026-11-14.
// User original phonemsg-01M7ET4BP0ZMATD59YC0719Q2D ("Yes that aligns with my agreement",
// iMessage, verified in observations) approving the proposal phonemsg-01M7ESZA265TP2H8VJCAE4DBTB:
//   - Every consumed credit earns the SAME reward regardless of which plan/pack the
//     audience member bought ("Same reward regardless of which plan or pack the
//     audience bought").
//   - The per-credit value is the CHEAPEST pre-tax USD price per credit across ALL
//     canonical sale terms - every plan interval INCLUDING annual-billing rates and
//     every credit pack ("your cheapest price per credit, currently annual Max").
//   - It is DERIVED from the pricing definitions, never a hardcoded number:
//     "If your pricing changes, the reward follows it automatically."
//   - Reward rate: 10% of that value, approved 2026-11-07
//     (phonemsg-01M6VYQ45KWNA9M7B9W8HHC6JV "オッケー１０％で行こう"), configurable via the
//     existing admin usage_reward_bps control with per-ticket bps snapshots
//     (configurability re-confirmed 2026-11-14, phonemsg-01M7ET60N7GSGGR1734G0EZETN).
//   - Accrual is on credits CONSUMED on an opted-in creator workflow, never at
//     purchase (phonemsg-01M7ESQHXQ9V0YYWK7Y116PJVN).
//
// Canonical sources scanned (the ONLY inputs - no other price table feeds this):
//   1. USD_PACKS in catalog.ts (pack prices/credits approved 2026-11-14,
//      phonemsg-01M7E40ADYP11M1QJCNKC8FB6M). priceMinor is PRE-TAX USD cents
//      (tax posture "Added at checkout", phonemsg-01M7E4ETR7H0GEE72JSX7SM573).
//   2. PUBLISHED studio_plan_sales rows only (plan prices/credits accepted 2026-11-14,
//      phonemsg-01M7CG67B52AMFGZJD3FBN8W69 replying to phonemsg-01M7CG0BQTKW9QDWKVSB0JK4YH).
//      Drafts/publishing/archived rows never feed CURRENT pricing. Annual per-credit
//      rate = annualMonthlyPriceCents / annualMonthlyCredits: the x12 on price and
//      credits cancels exactly, so no annual rounding exists at this step.
//
// Exact-rational rule (owner maintainability rule 2026-11-08): the minimum is selected
// by cross-multiplied BigInt comparison and carried as an unrounded reduced rational.
// Rounding happens EXACTLY ONCE: the final reward amount for a ticket,
// round-half-up to integer USD micros.
//
// FAIL-CLOSED: if no canonical sale term is readable, or a published row fails
// validation, this module THROWS RewardBasisUnavailableError. The settlement
// transaction then rolls back and the ticket stays unsettled - a missing basis is a
// loud diagnostic that blocks settlement, NEVER a silently zeroed or skipped reward
// (owner instruction via main 2026-11-14: "missing basis explicit diagnostic, not lost
// entitlement"). The earned amount is recomputed on the retry after the catalog is fixed.
//
// INTERNAL POLICY: this rate and any cost/margin math must never appear in public UI,
// public API payloads, or docs.

import { sql } from "drizzle-orm";
import { USD_PACKS } from "./catalog.js";
import { validatePlanSaleTerms } from "./plan-sale-terms.js";

export class RewardBasisUnavailableError extends Error {
  readonly code = "reward_basis_unavailable";

  constructor(message: string) {
    super(message);
    this.name = "RewardBasisUnavailableError";
  }
}

export type RewardCreditRate = {
  // Reduced exact rational: numerator USD micros per denominator credits.
  numerator: bigint;
  denominator: bigint;
  source: string; // diagnostic only: which canonical term currently sets the minimum
};

function gcdBig(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcdBig(b, a % b);
}

function rate(priceMicros: bigint, credits: bigint, source: string): RewardCreditRate {
  if (priceMicros <= 0n || credits <= 0n)
    throw new RewardBasisUnavailableError(`invalid canonical term from ${source}`);
  const g = gcdBig(priceMicros, credits);
  return { numerator: priceMicros / g, denominator: credits / g, source };
}

// a/b < c/d, exact, no floats.
function cheaper(a: RewardCreditRate, b: RewardCreditRate): boolean {
  return a.numerator * b.denominator < b.numerator * a.denominator;
}

// The minimum pre-tax USD per-credit rate across every canonical plan interval and pack.
// Reads published plan sale terms inside the caller's transaction so the rate and the
// accrual see one consistent catalog snapshot.
export async function minimumCreditRate(tx: any): Promise<RewardCreditRate> {
  const candidates: RewardCreditRate[] = Object.values(USD_PACKS).map((p) =>
    rate(BigInt(p.priceMinor) * 10000n, BigInt(p.credits), `pack:${p.key}`),
  );
  let rows: any[];
  try {
    rows = await tx.execute(sql`SELECT plan_key, terms FROM studio_plan_sales WHERE status = 'published'`);
  } catch (e: any) {
    throw new RewardBasisUnavailableError(`published plan sale terms unreadable: ${e?.message ?? e}`);
  }

  for (const row of rows) {
    let terms;
    try {
      terms = validatePlanSaleTerms(row.terms, true);
    } catch (e: any) {
      throw new RewardBasisUnavailableError(
        `published plan sale terms invalid for ${row.plan_key}: ${e?.message ?? e}`,
      );
    }

    if (terms.currency !== "usd")
      throw new RewardBasisUnavailableError(`non-USD published plan terms for ${row.plan_key}`);
    candidates.push(
      rate(BigInt(terms.monthlyPriceCents) * 10000n, BigInt(terms.monthlyCredits!), `plan:${row.plan_key}:month`),
    );
    candidates.push(
      rate(
        BigInt(terms.annualMonthlyPriceCents) * 10000n,
        BigInt(terms.annualMonthlyCredits!),
        `plan:${row.plan_key}:year`,
      ),
    );
  }

  if (rows.length === 0) throw new RewardBasisUnavailableError("no published canonical plan terms");
  if (candidates.length === 0) throw new RewardBasisUnavailableError("no canonical sale terms");
  return candidates.reduce((min, c) => (cheaper(c, min) ? c : min));
}

// The final reward amount for a settled consumption ticket, in USD micros.
// creditsCharged x rate x bps/10000 with EXACTLY ONE rounding (round-half-up) at the end;
// all intermediate math is BigInt. bps comes from the per-ticket admin snapshot
// (studio_admin_reward_snapshots) or the current USAGE_REWARD_BPS default.
export async function snapshotRewardBasis(tx: any, ticketId: string): Promise<void> {
  const r = await minimumCreditRate(tx);
  await tx.execute(sql`INSERT INTO studio_admin_reward_snapshots
    (ticket_id,bps,rate_num_usd_micros,rate_den_credits,rate_source)
    SELECT ${ticketId},coalesce((SELECT value_int FROM studio_admin_settings WHERE key='usage_reward_bps'),1000),
      ${r.numerator.toString()},${r.denominator.toString()},${r.source}
    ON CONFLICT (ticket_id) DO NOTHING`);
}

export async function usageRewardAmountMicros(tx: any, ticketId: string, creditsCharged: number): Promise<number> {
  if (!Number.isSafeInteger(creditsCharged) || creditsCharged <= 0)
    throw new RewardBasisUnavailableError(`invalid creditsCharged ${creditsCharged}`);
  const rows = await tx.execute(
    sql`SELECT bps,rate_num_usd_micros,rate_den_credits FROM studio_admin_reward_snapshots WHERE ticket_id=${ticketId}`,
  );
  const row = rows[0];
  if (!row || row.rate_num_usd_micros == null || row.rate_den_credits == null)
    throw new RewardBasisUnavailableError("ticket reward basis snapshot missing");
  const bps = Number(row.bps);
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000)
    throw new RewardBasisUnavailableError(`invalid reward bps ${bps}`);
  const num = BigInt(row.rate_num_usd_micros),
    den = BigInt(row.rate_den_credits);
  if (num <= 0n || den <= 0n) throw new RewardBasisUnavailableError("invalid ticket reward basis");
  const x = BigInt(creditsCharged) * num * BigInt(bps),
    d = den * 10000n;
  const amount = (2n * x + d) / (2n * d);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new RewardBasisUnavailableError("reward amount out of range");
  return Number(amount);
}

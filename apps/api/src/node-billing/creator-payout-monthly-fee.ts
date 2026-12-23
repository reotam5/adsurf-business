// Month-keyed monthly creator fee record (BIL #12 defined platform price -
// see payout-policy-config.ts header). The monthly per-active-creator
// component of the owner-defined fee is charged AT MOST ONCE per creator per
// calendar month: the quote includes it only when no charge is recorded for
// the payout's month, and the commit claims the (creator, month) row
// atomically in the payout's own transaction. A lost claim aborts the commit
// for re-quote - the fee is never silently duplicated or silently dropped.
//
// LIFECYCLE (HIS v16 review point 7 + v16.1 finding B): a claimed row is
// 'reserved' - the payout has not reached the provider yet, so EXISTENCE
// NEVER MEANS COLLECTED. It settles ('settled') only on the payout's
// canonical success and releases ('released') on definitive failure OR full
// reversal - from 'reserved' OR 'settled' - always addressed by EXACT
// (creator, month, payout_id) identity, so an outcome write can never
// alter a later claim of the same month (applyProviderResultTx hooks).
// processing/unknown keep the reservation: the money question is
// undecided, so the month stays claimed. Only 'reserved'/'settled' rows
// count as charged. Historical claims are RETAINED: rows are never
// deleted and never overwritten - the table has a surrogate key and a
// partial unique index on the ACTIVE claim, so a released month is
// claimable again by a NEW row while the released audit row stays.
//
// MONTH BOUNDARY: the calendar month derives from the policy's
// payout_timezone. The owner's boundary decision was PENDING at writing
// (2026-11-15); while unset, monthKeyOf FAILS CLOSED, so a configured
// monthly fee makes quotes unverifiable rather than guessing a boundary.
// UTC is never silently assumed.
//
// Schema (migration owned by HIS/deploy):
//   CREATE TABLE IF NOT EXISTS studio_creator_payout_monthly_fees (
//     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
//     creator_id text NOT NULL,
//     month_key text NOT NULL,
//     payout_id uuid NOT NULL,
//     amount_usd_micros bigint NOT NULL,
//     status text NOT NULL DEFAULT 'reserved',  -- reserved|settled|released
//     created_at timestamptz NOT NULL DEFAULT now(),
//     updated_at timestamptz NOT NULL DEFAULT now());
//   -- ONE active claim per (creator, month); released history retained:
//   CREATE UNIQUE INDEX IF NOT EXISTS studio_creator_payout_monthly_fees_active_key
//     ON studio_creator_payout_monthly_fees (creator_id, month_key)
//     WHERE status IN ('reserved', 'settled');
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";

const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

export function isMonthKey(v: unknown): v is string {
  return typeof v === "string" && MONTH_KEY_RE.test(v);
}

export function monthKeyOf(at: Date, timeZone: string | null): string {
  if (!timeZone) throw new BillingError("payout_policy_unset", "出金月の境界（タイムゾーン）が未設定です。", 503);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(at);
  } catch {
    throw new BillingError("invalid_policy", "payout_timezone が不正です。", 400);
  }

  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const key = y && m ? `${y}-${m}` : "";
  if (!isMonthKey(key)) throw new BillingError("invalid_policy", "payout_timezone が不正です。", 400);
  return key;
}

// Read-side check used at QUOTE time only; the atomic claim at commit is the
// authority. Throws (fails the quote) when the charge table is unreadable -
// a wrong "not charged" would double-charge the creator.
export async function isMonthlyFeeCharged(creatorId: string, monthKey: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT 1 AS one FROM studio_creator_payout_monthly_fees
    WHERE creator_id = ${creatorId} AND month_key = ${monthKey}
      AND status IN ('reserved', 'settled') LIMIT 1`)) as any[];
  return rows.length > 0;
}

// Minimal structural tx type (postgres.js Sql / transaction handle), kept
// local so this module never imports the payout lane it serves.
type SqlTx = (strings: TemplateStringsArray, ...values: any[]) => Promise<any[]>;

// Commit-side atomic claim, inside the payout's own transaction. True when
// THIS payout claimed the month; false when another payout already holds it
// (the caller then aborts for re-quote). The row records which payout
// carried the charge and the exact amount - audit, never derived later.
export async function claimMonthlyFee(
  tx: SqlTx,
  creatorId: string,
  monthKey: string,
  payoutId: string,
  amountUsdMicros: number,
): Promise<boolean> {
  // One ACTIVE claim per (creator, month), enforced by the partial unique
  // index; released history is never overwritten - a re-claim is a new row.
  const rows = await tx`
    INSERT INTO studio_creator_payout_monthly_fees
      (creator_id, month_key, payout_id, amount_usd_micros, status, created_at, updated_at)
    VALUES (${creatorId}, ${monthKey}, ${payoutId}, ${amountUsdMicros}, 'reserved', now(), now())
    ON CONFLICT (creator_id, month_key) WHERE status IN ('reserved', 'settled') DO NOTHING
    RETURNING payout_id`;
  return rows.length > 0;
}

// Outcome hooks, called from applyProviderResultTx in the SAME guarded tx as
// the payout status transition, addressed by EXACT (creator, month,
// payout_id) identity (HIS finding B): an outcome write can only move the
// claim its own payout carried, from a VALID prior state - settle from
// 'reserved' only, release from 'reserved' (definitive failure) or
// 'settled' (full reversal after success).
export async function settleMonthlyFee(
  tx: SqlTx,
  creatorId: string,
  monthKey: string,
  payoutId: string,
): Promise<void> {
  await tx`UPDATE studio_creator_payout_monthly_fees
    SET status = 'settled', updated_at = now()
    WHERE creator_id = ${creatorId} AND month_key = ${monthKey} AND payout_id = ${payoutId}::uuid AND status = 'reserved'`;
}

export async function releaseMonthlyFee(
  tx: SqlTx,
  creatorId: string,
  monthKey: string,
  payoutId: string,
): Promise<void> {
  await tx`UPDATE studio_creator_payout_monthly_fees
    SET status = 'released', updated_at = now()
    WHERE creator_id = ${creatorId} AND month_key = ${monthKey} AND payout_id = ${payoutId}::uuid AND status IN ('reserved', 'settled')`;
}

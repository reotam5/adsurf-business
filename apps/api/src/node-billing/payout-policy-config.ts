// Owner-configurable creator payout policy (BIL #12). Makes "policy unset" a
// CONFIG state instead of hardcoded code: the admin surface writes this table,
// and the payout lanes read it. No value is ever invented - an unset field
// keeps the exact fail-closed behavior creator-payouts.ts already enforces
// (payout_policy_unset / payout_fee_unverifiable).
//
// DEFINED PLATFORM PRICE (owner decisions, 2026-11-15) - NOT a provider fee
// attestation. This fee is AdSurf's OWN price charged to creators, replacing
// the earlier actual-provider-fee deduction model:
//   - phonemsg-01M7GAFSVJNZTRQ6EBDFFR63HN: US$2 per active creator per month
//     + 0.25% + US$0.25 per payout (the owner restating Stripe's published CA
//     schedule in USD). The owner accepts any provider-cost shortfall as
//     AdSurf's and will adjust once actuals are known - NO future rate is
//     invented here, and these values are never labeled as Stripe's actual
//     cost. Cross-border/FX coverage by these values is UNVERIFIED.
//   - phonemsg-01M7GAJ8DS4PVVVBW6ZY21ZY0H: fees are DEDUCTED FROM EARNINGS
//     at cashout, not a separate charge; the $25 minimum is pre-deduction.
//   - phonemsg-01M7GAKJ72R9BXA0DQ9SBE2XK5 plus the visible interpretation
//     phonemsg-01M7GAKW9VXP0KKNFY794PZ2SF: payouts are MONTH-END ONLY;
//     below-$25 balances carry forward with no fee that month.
//   - phonemsg-01M7GAWTQX0NK9ZNV5AKCFXQCE ("Yes, that's good", direct reply
//     to the proposal phonemsg-01M7GATK8T7CTB68AXTKGG3GDV): the calendar
//     month boundary is VANCOUVER time (America/Vancouver), and eligible
//     payouts run AUTOMATICALLY at month end (creator-payout-month-end.ts).
//
// OWNER DECISIONS THIS STORES (none are pre-filled):
//   - minimumUsdMicros: minimum payout size (pre-deduction). 0 = explicitly
//     no minimum.
//   - schedule: 'on_request' (creator-initiated) or 'month_end' (month-end
//     batch only - the owner's 2026-11-15 intent). The 2-week cashout hold is
//     a maturity hold (creator-payout-earnings.ts), NOT a cadence.
//   - feeFlatUsdMicros + feeBps + feeCollection: the per-payout deduction.
//   - feeMonthlyActiveUsdMicros: the monthly per-active-creator deduction.
//     Charged AT MOST ONCE per creator per calendar month by the admission
//     gate + the atomic claim at commit (creator-payout-monthly-fee.ts);
//     the calendar month follows payoutTimezone.
//   - payoutTimezone: the IANA timezone of the calendar-month boundary.
//     Owner-approved default America/Vancouver (header); a stored value
//     overrides it.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import {
  makeVerifiedPayoutRouteContext,
  type CreatorSendingFeeGate,
  type VerifiedCreatorSendingFee,
  type VerifiedPayoutRouteContext,
} from "./creator-payout-accounting.js";
import { monthKeyOf, isMonthKey, isMonthlyFeeCharged } from "./creator-payout-monthly-fee.js";

// Owner-approved month boundary (module header, 2026-11-15). A stored
// payout_timezone overrides this; it is never silently another zone.
export const DEFAULT_PAYOUT_TIMEZONE = "America/Vancouver";

export type PayoutPolicyConfig = {
  minimumUsdMicros: number | null;
  schedule: "on_request" | "month_end" | null;
  feeFlatUsdMicros: number | null;
  feeBps: number | null;
  feeCollection: "platform_withheld" | "provider_deducted" | null;
  feeMonthlyActiveUsdMicros: number | null;
  payoutTimezone: string | null;
  // Immutable activation anchor (creator-payout-month-end.ts, HIS finding
  // A): written once by the runner, never by the admin surface.
  monthEndAnchorMonthKey: string | null;
  note: string | null;
  updatedBy: string | null;
  updatedAt: Date | null;
};

// FULL column probe (HIS v16.13 live preflight): every column the loader
// reads AND the PUT upsert writes. The pre-existing table carries only
// id/minimum/schedule/fee_flat/fee_bps/fee_collection/note/updated_by/
// updated_at - a missing monthly column must read as NOT READY (visible),
// never as a hard 42703 mid-PUT or a silently-null loader forever.
export async function isPayoutPolicySchemaReady(): Promise<boolean> {
  try {
    await db.execute(sql`select id, minimum_usd_micros, schedule, fee_flat_usd_micros, fee_bps,
      fee_collection, fee_monthly_active_usd_micros, payout_timezone,
      month_end_anchor_month_key, note, updated_by, updated_at
      from studio_billing_payout_policy limit 0`);
    // Exact catalog semantics, derived from production PostgreSQL17.11.
    // Unknown CHECK forms fail closed. Mere mention of month_end is not proof.
    const checks = (await db.execute(sql`
      SELECT pg_get_expr(c.conbin, c.conrelid) AS predicate
      FROM pg_constraint c
      WHERE c.conrelid = 'studio_billing_payout_policy'::regclass
        AND c.contype = 'c'
        AND (SELECT a.attnum FROM pg_attribute a
             WHERE a.attrelid = c.conrelid AND a.attname = 'schedule') = ANY(c.conkey)`)) as any[];
    const expected = "((schedule IS NULL) OR (schedule = ANY (ARRAY['on_request'::text, 'month_end'::text])))";
    if (checks.some((r) => String(r.predicate) !== expected)) return false;
    return true;
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code === "42P01" || code === "42703") return false;
    throw e;
  }
}

export async function getPayoutPolicyConfig(): Promise<PayoutPolicyConfig | null> {
  if (!(await isPayoutPolicySchemaReady())) return null;
  let rows: any[];
  try {
    rows = (await db.execute(sql`
      SELECT minimum_usd_micros AS "minimumUsdMicros", schedule,
             fee_flat_usd_micros AS "feeFlatUsdMicros", fee_bps AS "feeBps",
             fee_collection AS "feeCollection",
             fee_monthly_active_usd_micros AS "feeMonthlyActiveUsdMicros",
             payout_timezone AS "payoutTimezone",
             month_end_anchor_month_key AS "monthEndAnchorMonthKey",
             note, updated_by AS "updatedBy", updated_at AS "updatedAt"
      FROM studio_billing_payout_policy WHERE id = 1`)) as any[];
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code !== "42703") throw e;
    // Pre-monthly-column schema: the monthly fee is simply unset, never invented.
    rows = (await db.execute(sql`
      SELECT minimum_usd_micros AS "minimumUsdMicros", schedule,
             fee_flat_usd_micros AS "feeFlatUsdMicros", fee_bps AS "feeBps",
             fee_collection AS "feeCollection", NULL AS "feeMonthlyActiveUsdMicros",
             NULL AS "payoutTimezone", NULL AS "monthEndAnchorMonthKey",
             note, updated_by AS "updatedBy", updated_at AS "updatedAt"
      FROM studio_billing_payout_policy WHERE id = 1`)) as any[];
  }

  if (!rows[0]) return null;
  const r = rows[0];
  return {
    minimumUsdMicros: r.minimumUsdMicros === null ? null : Number(r.minimumUsdMicros),
    schedule: r.schedule ?? null,
    feeFlatUsdMicros: r.feeFlatUsdMicros === null ? null : Number(r.feeFlatUsdMicros),
    feeBps: r.feeBps === null ? null : Number(r.feeBps),
    feeCollection: r.feeCollection ?? null,
    feeMonthlyActiveUsdMicros:
      r.feeMonthlyActiveUsdMicros === null || r.feeMonthlyActiveUsdMicros === undefined
        ? null
        : Number(r.feeMonthlyActiveUsdMicros),
    // Stored boundary wins; otherwise the owner-approved Vancouver default.
    payoutTimezone:
      typeof r.payoutTimezone === "string" && r.payoutTimezone.trim() ? r.payoutTimezone : DEFAULT_PAYOUT_TIMEZONE,
    monthEndAnchorMonthKey: r.monthEndAnchorMonthKey ?? null,
    note: r.note ?? null,
    updatedBy: r.updatedBy ?? null,
    updatedAt: r.updatedAt ? (r.updatedAt instanceof Date ? r.updatedAt : new Date(r.updatedAt)) : null,
  };
}

// Same fail-closed contract as requirePayoutPolicy() in creator-payouts.ts
// (identical error code and message shape), sourced from durable config.
// HIS INTEGRATION: point creator-payouts.ts's requirePayoutPolicy + the
// PAYOUT_POLICY.minimumUsdMicros read (line ~242) at this loader; the
// hardcoded PAYOUT_POLICY const then becomes the fallback default (all null).
export async function requireConfiguredPayoutPolicy(): Promise<{
  minimumUsdMicros: number | null;
  schedule: "on_request" | "month_end" | null;
}> {
  const cfg = await getPayoutPolicyConfig();
  // Return the stored schedule verbatim ('month_end' is the owner's 2026-11-15
  // month-end-only intent). Never fabricate a cadence from other fields, and
  // never save an invented zero minimum.
  return { minimumUsdMicros: cfg?.minimumUsdMicros ?? null, schedule: cfg?.schedule ?? null };
}

// Config-driven sending fee gate. FAILS CLOSED (payout_fee_unverifiable) while
// no complete fee config exists. When the owner sets a schedule, the quote is
// computed exactly (flat + bps of gross, rational math, single rounding) and
// carries the config version as its providerReference; expiry is short so a
// config change can never be ridden by a stale quote. The quoted fee is the
// owner-DEFINED platform price (module header), NOT a provider-fee attestation
// or estimate. The declared monthly per-active-creator component IS in this
// quote when due: at most one charge per creator per calendar month
// (creator-payout-monthly-fee.ts); the read-side check below only decides
// inclusion, and the atomic claim at commit is the authority.
const FEE_QUOTE_TTL_MS = 10 * 60 * 1000;

export function createConfigSendingFeeGate(): CreatorSendingFeeGate {
  const fail = (): never => {
    throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
  };
  return {
    async getVerifiedFee(
      payoutId: string,
      grossUsdMicros: number,
      route: VerifiedPayoutRouteContext,
      feeMonthKey?: string,
    ): Promise<VerifiedCreatorSendingFee> {
      const cfg = await getPayoutPolicyConfig();
      if (!cfg || cfg.feeCollection === null || cfg.feeFlatUsdMicros === null || cfg.feeBps === null) fail();
      // R3: the quote binds to the caller's VERIFIED route context (fresh
      // provider evidence). Absent/blank binding fails closed - this gate
      // never invents an account or route.
      // Re-derive the fingerprint from the route's authoritative fields; a
      // caller-supplied fingerprint is never trusted (HIS R3 review).
      // The flat+bps+monthly schedule here is the owner-DEFINED platform price
      // (module header), not proof of provider fee components, base, FX or
      // monthly-arrears actuals.
      const rederived = makeVerifiedPayoutRouteContext(route);
      if (!rederived || rederived.fingerprint !== route.fingerprint) {
        throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
      }

      if (!Number.isSafeInteger(grossUsdMicros) || grossUsdMicros <= 0) fail();
      // exact rational fee: flat + gross * bps / 10000, one final rounding (half up)
      if (cfg!.feeBps! > 10000 || grossUsdMicros > Number.MAX_SAFE_INTEGER / 20000) fail(); // never an overflowing quote
      const variable = Math.floor((grossUsdMicros * cfg!.feeBps! + 5000) / 10000);
      // Monthly component (creator-payout-monthly-fee.ts): included only when
      // this creator has no recorded monthly charge for the payout's month.
      // monthKeyOf fails closed while the boundary is unusable - never a
      // guessed zone. A wrong "not charged" would double-charge, so any read
      // failure aborts the quote.
      let monthlyUsdMicros: number | null = null;
      let monthlyMonthKey: string | null = null;
      if (cfg!.feeMonthlyActiveUsdMicros !== null) {
        const prow = (await db.execute(
          sql`SELECT creator_id FROM studio_creator_payouts WHERE id = ${payoutId}::uuid LIMIT 1`,
        )) as any[];
        const creatorId: string = prow[0]?.creator_id ? String(prow[0].creator_id) : "";
        if (!creatorId) fail();
        // Pinned fee month (HIS v16 review point 3): the runner's durable
        // period decides, never the wall clock; an invalid pin fails closed.
        if (feeMonthKey !== undefined && !isMonthKey(feeMonthKey)) fail();
        const key = feeMonthKey ?? monthKeyOf(new Date(), cfg!.payoutTimezone);
        if (!(await isMonthlyFeeCharged(creatorId, key))) {
          monthlyUsdMicros = cfg!.feeMonthlyActiveUsdMicros;
          monthlyMonthKey = key;
        }
      }

      const sendingFeeUsdMicros = cfg!.feeFlatUsdMicros! + variable + (monthlyUsdMicros ?? 0);
      if (
        !Number.isSafeInteger(sendingFeeUsdMicros) ||
        sendingFeeUsdMicros < 0 ||
        sendingFeeUsdMicros >= grossUsdMicros
      )
        fail();
      const version = cfg!.updatedAt ? cfg!.updatedAt.getTime() : 0;
      return {
        payoutId,
        currency: "USD",
        grossUsdMicros,
        connectAccountId: rederived.connectAccountId,
        transferRoute: rederived.fingerprint,
        sendingFeeUsdMicros,
        collection: cfg!.feeCollection!,
        providerReference: `payout-fee-config:v${version}`,
        expiresAt: Date.now() + FEE_QUOTE_TTL_MS,
        feeKind: "creator_sending_fee",
        monthlyUsdMicros,
        monthlyMonthKey,
      };
    },
  };
}

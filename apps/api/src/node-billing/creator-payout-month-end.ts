// Month-end automatic payout runner (BIL #12, owner decisions 2026-11-15):
//   - phonemsg-01M7GAKJ72R9BXA0DQ9SBE2XK5 + visible interpretation
//     phonemsg-01M7GAKW9VXP0KKNFY794PZ2SF: payouts are MONTH-END ONLY; a
//     creator with at least the configured minimum ($25) in eligible earnings
//     at month end is paid the rest after the owner-defined fee; below the
//     minimum carries forward with NO fee that month.
//   - phonemsg-01M7GAWTQX0NK9ZNV5AKCFXQCE ("Yes, that's good", direct reply
//     to the proposal phonemsg-01M7GATK8T7CTB68AXTKGG3GDV): the calendar
//     month boundary is VANCOUVER time and eligible payouts run
//     AUTOMATICALLY.
//
// DESIGN (HIS v16 activation review points 1-8, v16.1 findings A-D):
//   PERIOD PINNING (3): each run owns one calendar month key M in the
//     boundary zone. Eligibility is pinned to the END of M (rewards matured
//     by that instant only), and the monthly fee is pinned to M, recorded on
//     the payout row (period_month_key, monthly_fee_month_key,
//     monthly_fee_usd_micros), immutable across retries/replays/manual
//     recovery. The wall clock never decides period or fee identity.
//   IMMUTABLE ACTIVATION ANCHOR (A, v16.2 finding 1): the policy row
//     carries month_end_anchor_month_key, written ONCE by the CONTROLLED
//     activation write (the PUT that first sets schedule='month_end',
//     pinning the then-current month in the effective boundary zone):
//     activation never back-pays an already-ended month, no lazy runner
//     tick decides the window, and later policy edits cannot move the
//     anchor or erase missed periods. The runner FAILS CLOSED while the
//     anchor is absent. Due months = [anchor, previous month], oldest
//     first, one per tick.
//   DUE-MONTH CATCH-UP (2): downtime catches up instead of dropping months.
//     Every missing/unfinished month stays visible: the runs/items tables
//     are the durable record and creator-payout-fee-diagnostics.ts reports
//     missing runs as HELD reasons.
//   DURABLE PER-CREATOR RESUME (1, 6, C, D): every creator is a run-item row
//     with a fenced lease (lease_token + lease_expires_at, heartbeat around
//     provider calls; a reclaimed stale lease can never be overwritten by
//     the old worker - every write is fenced by the token). The payout is
//     bound to its item ATOMICALLY inside requestCreatorPayout's own
//     transaction (runItem dep), and UNIQUE(period_month_key, creator_id)
//     makes the (period, creator) payout identity durable: resume is a
//     deterministic lookup by period, never a timestamp heuristic. Resume
//     re-commits the SAME pending_commit payout under its own idempotency
//     key; processing/unknown payouts stay ACTIONABLE as 'recovery' (never
//     terminal, never retried as new payouts) and are reconciled by the
//     recovery lane (recoverCreatorPayout) - each attempt re-reads the
//     canonical status: succeeded -> done, failed -> one fresh request for
//     the remaining pool, still undecided -> stays 'recovery' and the run
//     stays INCOMPLETE (a run completes only when every item is done or
//     skipped). Terminal per-creator skips (below minimum = the month's
//     carry-forward, account not ready, binding mismatch, livemode
//     conflict, suspension) record their code and end the item; every
//     other error returns the item to 'pending' with the code recorded -
//     transient failures stay actionable instead of becoming permanent
//     skips with a reserved fee claim outstanding.
//   ADMISSION (4): the run and EVERY creator pass the same global
//     requireEffectsEnabled() gate and a FRESH rejectSuspended() check as
//     the interactive routes - the scheduler env is never the only guard.
//   UNFORGEABLE PERIOD CONTEXT (5): period_month_key is written ONLY here,
//     from the run row, at request time. The creator request route refuses
//     under month_end cadence, and commitCreatorPayout refuses a
//     non-period payout under month_end - no client input can mint or
//     alter the period.
//   MONTHLY FEE LIFECYCLE (7, B): creator-payout-monthly-fee.ts - the claim
//     is 'reserved' at commit, settles only on canonical success, releases
//     on definitive failure or full reversal (from reserved OR settled),
//     always addressed by EXACT (creator, month, payout_id) identity;
//     unknown keeps the reservation (existence never means collected).
//     Historical claims are RETAINED as rows (surrogate id + partial unique
//     index on the ACTIVE claim): a released month is claimable again by a
//     NEW row, never by overwriting the released audit row.
//   FAIL-CLOSED PRECHECK (8): no claim while the policy is incomplete
//     (minimum, per-payout fee, monthly fee, timezone all required),
//     effects are disabled, or the run/charge schema is absent.
//
// Schema (migration owned by HIS/deploy, BEFORE this code runs commits):
//   ALTER TABLE studio_billing_payout_policy
//     ADD COLUMN IF NOT EXISTS month_end_anchor_month_key text,
//     ADD COLUMN IF NOT EXISTS fee_monthly_active_usd_micros bigint,
//     ADD COLUMN IF NOT EXISTS payout_timezone text;
//   CREATE TABLE IF NOT EXISTS studio_creator_payout_monthly_runs (
//     month_key text PRIMARY KEY,
//     attempts integer NOT NULL DEFAULT 1,
//     started_at timestamptz NOT NULL DEFAULT now(),      -- first claim
//     last_attempt_at timestamptz NOT NULL DEFAULT now(),
//     completed_at timestamptz, summary jsonb);
//   CREATE TABLE IF NOT EXISTS studio_creator_payout_monthly_run_items (
//     month_key text NOT NULL, creator_id text NOT NULL,
//     status text NOT NULL DEFAULT 'pending',             -- pending|running|done|skipped|recovery
//     payout_id uuid, code text, recovery_attempts integer NOT NULL DEFAULT 0,
//     lease_token uuid, lease_expires_at timestamptz,
//     updated_at timestamptz NOT NULL DEFAULT now(),
//     PRIMARY KEY (month_key, creator_id));
//   ALTER TABLE studio_creator_payouts
//     ADD COLUMN IF NOT EXISTS period_month_key text,
//     ADD COLUMN IF NOT EXISTS monthly_fee_usd_micros bigint,
//     ADD COLUMN IF NOT EXISTS monthly_fee_month_key text;
//   -- ONE ACTIVE (non-terminal) payout per (period, creator); failed and
//   -- reversed attempts drop out so a retry can take their place (finding 2):
//   CREATE UNIQUE INDEX IF NOT EXISTS studio_creator_payouts_period_creator_key
//     ON studio_creator_payouts (period_month_key, creator_id)
//     WHERE period_month_key IS NOT NULL AND status NOT IN ('failed', 'reversed');
//   (studio_creator_payout_monthly_fees: surrogate id PK + status +
//    updated_at + partial unique active-claim index - see
//    creator-payout-monthly-fee.ts)
//
// The scheduler is env-gated (STUDIO_PAYOUT_MONTH_END_AUTO=1 together with
// STUDIO_BACKGROUND_ENABLED=1, registered in routes.ts); with the env unset
// this module is inert and no money moves.
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { BillingError } from "./errors.js";
import { getPayoutPolicyConfig, type PayoutPolicyConfig } from "./payout-policy-config.js";
import { monthKeyOf } from "./creator-payout-monthly-fee.js";
import {
  requestCreatorPayout,
  commitCreatorPayout,
  recoverCreatorPayout,
  type CreatorPayoutAccountGate,
} from "./creator-payouts.js";
import type { CreatorSendingFeeGate } from "./creator-payout-accounting.js";
import type { TransferClient } from "./stripe-transfers.js";

export type MonthEndRunDeps = {
  accountGate: CreatorPayoutAccountGate;
  transferClient: TransferClient;
  sendingFeeGate: CreatorSendingFeeGate;
  expectedLivemode: boolean;
  // Same global gates as the interactive routes (HIS review point 4).
  requireEffects: () => void;
  rejectSuspended: (creatorId: string) => Promise<unknown>;
};

// Audit actor recorded on automatic commits; never a real user id.
export const MONTH_END_SYSTEM_ACTOR = "system:month_end_auto";

// An incomplete run untouched for longer than this is reclaimable; a per-
// item lease outlives any single provider call and is heartbeated around it.
const RECLAIM_AFTER = "1 hour";
const ITEM_LEASE = "10 minutes";
// Recovery reconcile: a recovery item is re-read at most this often, and
// after this many canonical reconciles it escalates to manual recovery -
// actionable and visible, never a new transfer while undecided (finding 5).
const RECOVERY_RECHECK = "15 minutes";
const MAX_RECOVERY_ATTEMPTS = 24;
// Catch-up enumeration window; the tick processes the OLDEST due month, so
// a longer backlog resolves month by month on later ticks.
const MAX_CATCHUP_MONTHS = 24;

// Per-creator outcomes that END the item for the month (visible code,
// carry-forward or manual lane). Everything else returns the item to
// 'pending' - transient failures stay actionable (HIS finding D).
const TERMINAL_ITEM_CODES = new Set([
  "payout_nothing_payable",
  "payout_below_minimum",
  "payout_account_not_ready",
  "payout_binding_missing",
  "payout_binding_mismatch",
  "payout_account_changed",
  "payout_livemode_conflict",
  "payout_lane_not_configured",
  "payout_schedule_month_end",
  "user_suspended",
]);

function previousMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function nextMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

// Wall-clock -> UTC for a zone (IANA, via Intl; never a hardcoded offset).
function tzOffsetMs(at: Date, tz: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(at)) if (part.type !== "literal") p[part.type] = part.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - at.getTime();
}

// First UTC instant of month key "YYYY-MM" in tz (converges across DST).
export function monthStartUtc(monthKey: string, tz: string): Date {
  const [y, m] = monthKey.split("-").map(Number);
  let t = Date.UTC(y, m - 1, 1);
  for (let i = 0; i < 3; i++) t = Date.UTC(y, m - 1, 1) - tzOffsetMs(new Date(t), tz);
  return new Date(t);
}

// Fully-ended due months, OLDEST first: from the immutable activation
// anchor to the previous month. No anchor yet = pre-activation = nothing due.
export function dueMonthKeys(anchorMonthKey: string | null, tz: string | null, now: Date): string[] {
  if (!anchorMonthKey || !tz) return [];
  const prev = previousMonthKey(monthKeyOf(now, tz));
  if (anchorMonthKey > prev) return [];
  const keys: string[] = [];
  for (let k = anchorMonthKey; keys.length < MAX_CATCHUP_MONTHS; k = nextMonthKey(k)) {
    keys.push(k);
    if (k === prev) break;
  }

  return keys;
}

// Schema gate (HIS review point 8): every table/column the run and the
// commit path need. Absent = no claim, visible reason - never a half-run.
// HIS finding E: FULL guarded readiness - every column AND every
// constraint/index this code relies on, so a partial migration can never
// pass and then misbehave mid-run.
export async function monthEndSchemaReady(): Promise<boolean> {
  try {
    await db.execute(
      sql`SELECT month_key, attempts, started_at, last_attempt_at, completed_at, summary FROM studio_creator_payout_monthly_runs LIMIT 0`,
    );
    await db.execute(
      sql`SELECT month_key, creator_id, status, payout_id, code, recovery_attempts, lease_token, lease_expires_at, updated_at FROM studio_creator_payout_monthly_run_items LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, creator_id, month_key, payout_id, amount_usd_micros, status, created_at, updated_at FROM studio_creator_payout_monthly_fees LIMIT 0`,
    );
    await db.execute(
      sql`SELECT period_month_key, monthly_fee_usd_micros, monthly_fee_month_key FROM studio_creator_payouts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT payout_timezone, fee_monthly_active_usd_micros, month_end_anchor_month_key FROM studio_billing_payout_policy LIMIT 0`,
    );
    // Readiness is reconciled against EVERY writer's conflict target in this
    // module, cumulatively (HIS v16.7) - a missing guarantee can never pass
    // and then misbehave mid-run:
    //   runs claim:      ON CONFLICT (month_key)                     -> runs PK
    //   item claim:      ON CONFLICT (month_key, creator_id)         -> items PK
    //   fee claim:       ON CONFLICT (creator_id, month_key)
    //                    WHERE status IN ('reserved','settled')      -> active_fee
    //                    partial unique index with THE SAME predicate
    //                    (settled MUST be covered or the claim's conflict
    //                    inference loses the settled-dedup guarantee)
    //   payout binding:  one ACTIVE payout per (period, creator)     ->
    //                    period_creator partial unique index excluding
    //                    terminal failed/reversed attempts
    // Each is verified from the SYSTEM CATALOG STRUCTURE (pg_index:
    // uniqueness, exact key columns in order via indkey/pg_attribute) plus,
    // for partial indexes, the EXACT normalized predicate text from
    // pg_get_expr(indpred) - never loose substring matching (HIS v16.6).
    // Canonical pg_get_expr normalizations, derived by HIS on PostgreSQL
    // 17.11 (matching production) from the exact text columns/DDL and
    // confirmed through coordination - VERBATIM, including parenthesization
    // and the absence of ::text cast wrappers (both columns are text).
    // Any deviation on the deployed database fails closed (schema_not_ready);
    // HIS inspects the production catalog after migration, before enable.
    const EXPECTED_PREDICATES = {
      // The fee claim's ON CONFLICT arbiter predicate - reserved AND settled.
      activeFee: "(status = ANY (ARRAY['reserved'::text, 'settled'::text]))",
      // One ACTIVE payout per (period, creator); terminal attempts excluded.
      periodCreator: "((period_month_key IS NOT NULL) AND (status <> ALL (ARRAY['failed'::text, 'reversed'::text])))",
    } as const;
    const catalogIndex = async (name: string) =>
      (await db.execute(sql`
      SELECT i.indisunique AS uniq, i.indisprimary AS prim, i.indnkeyatts AS nkey,
             (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS cols,
             pg_get_expr(i.indpred, i.indrelid) AS pred
      FROM pg_index i WHERE i.indexrelid = ${name}::regclass`)) as any[];
    const indexReady = async (name: string, cols: string, pred: string): Promise<boolean> => {
      const r = (await catalogIndex(name))[0];
      return (
        !!r &&
        r.uniq === true &&
        Number(r.nkey) === cols.split(",").length &&
        String(r.cols) === cols &&
        String(r.pred ?? "").trim() === pred
      );
    };
    const primaryKeyReady = async (table: string, cols: string): Promise<boolean> => {
      const rows = (await db.execute(sql`
        SELECT i.indnkeyatts AS nkey,
               (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                  FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS cols
        FROM pg_index i WHERE i.indrelid = ${table}::regclass AND i.indisprimary`)) as any[];
      const r = rows[0];
      return !!r && Number(r.nkey) === cols.split(",").length && String(r.cols) === cols;
    };
    const periodCreatorReady = await indexReady(
      "studio_creator_payouts_period_creator_key",
      "period_month_key,creator_id",
      EXPECTED_PREDICATES.periodCreator,
    );
    const activeFeeReady = await indexReady(
      "studio_creator_payout_monthly_fees_active_key",
      "creator_id,month_key",
      EXPECTED_PREDICATES.activeFee,
    );
    const runsPkReady = await primaryKeyReady("studio_creator_payout_monthly_runs", "month_key");
    const itemsPkReady = await primaryKeyReady("studio_creator_payout_monthly_run_items", "month_key,creator_id");
    return periodCreatorReady && activeFeeReady && runsPkReady && itemsPkReady;
  } catch (e) {
    const code = (e as any)?.code ?? (e as any)?.cause?.code;
    if (code === "42P01" || code === "42703") return false;
    throw e;
  }
}

// Months that have fully ended but have no COMPLETED run - the durable
// visibility surface for missed/unfinished batches (readiness reports these).
export async function missingMonthEndRuns(cfg: PayoutPolicyConfig, now: Date): Promise<string[]> {
  const keys = dueMonthKeys(cfg.monthEndAnchorMonthKey, cfg.payoutTimezone, now);
  if (!keys.length) return [];
  const rows = (await db.execute(sql`
    SELECT month_key, completed_at FROM studio_creator_payout_monthly_runs
    WHERE month_key = ANY(${keys}::text[])`)) as any[];
  const done = new Set(rows.filter((r) => r.completed_at).map((r) => String(r.month_key)));
  return keys.filter((k) => !done.has(k));
}

export type MonthEndRunResult =
  { ran: false; reason: string; monthKey?: string } | { ran: true; monthKey: string; summary: unknown };

// One tick: process the OLDEST due month (one per tick keeps ticks bounded;
// the next tick continues the catch-up). No due month -> no-op.
export async function runDueMonthEndPayouts(deps: MonthEndRunDeps): Promise<MonthEndRunResult> {
  const cfg = await getPayoutPolicyConfig();
  // The owner's cadence decision gates the whole runner: anything but the
  // stored month_end schedule is an explicit no-op, never an assumed one.
  if (!cfg || cfg.schedule !== "month_end") return { ran: false, reason: "schedule_not_month_end" };
  // HIS review point 8: FULL policy/composition/schema gate BEFORE any claim.
  if (
    cfg.minimumUsdMicros === null ||
    cfg.feeCollection === null ||
    cfg.feeFlatUsdMicros === null ||
    cfg.feeBps === null ||
    cfg.feeMonthlyActiveUsdMicros === null ||
    !cfg.payoutTimezone
  ) {
    return { ran: false, reason: "policy_incomplete" };
  }

  deps.requireEffects();
  if (!(await monthEndSchemaReady())) return { ran: false, reason: "schema_not_ready" };
  // HIS finding A + v16.2 finding 1: the immutable anchor comes ONLY from
  // the controlled activation write; absent = fail closed, never a
  // runner-chosen window.
  const anchor = cfg.monthEndAnchorMonthKey;
  if (!anchor) return { ran: false, reason: "anchor_unset" };
  // HIS findings F+G: the OLDEST incomplete due month only, with durable
  // progress (no enumeration cap can strand newer owed months) and a strict
  // predecessor rule: while it is claimed/incomplete - by ANY instance -
  // no newer period is touched.
  const monthKey = await oldestDueMonthKey(anchor, cfg.payoutTimezone!, new Date());
  if (!monthKey) return { ran: false, reason: "no_due_month" };
  if (!(await claimMonth(monthKey))) return { ran: false, reason: "predecessor_in_progress", monthKey };
  return processMonth(monthKey, cfg, deps);
}

// The oldest fully-ended month without a COMPLETED run. Progress is
// durable: completed runs come from the table itself, so no enumeration
// cap can ever strand a newer owed month (HIS finding F).
async function oldestDueMonthKey(anchor: string, tz: string, now: Date): Promise<string | null> {
  const prev = previousMonthKey(monthKeyOf(now, tz));
  if (anchor > prev) return null;
  const rows = (await db.execute(sql`
    SELECT month_key FROM studio_creator_payout_monthly_runs
    WHERE month_key >= ${anchor} AND month_key <= ${prev} AND completed_at IS NOT NULL`)) as any[];
  const done = new Set(rows.map((r) => String(r.month_key)));
  for (let k = anchor; ; k = nextMonthKey(k)) {
    if (!done.has(k)) return k;
    if (k === prev) return null;
  }
}

// Atomic single-run claim, or crash reclaim of an incomplete stale run
// (module header). A completed run is never re-run; per-item fences protect
// any genuinely in-flight work stolen at the run level.
async function claimMonth(monthKey: string): Promise<boolean> {
  const claimed = (await db.execute(sql`
    INSERT INTO studio_creator_payout_monthly_runs (month_key) VALUES (${monthKey})
    ON CONFLICT (month_key) DO NOTHING RETURNING month_key`)) as any[];
  if (claimed.length) return true;
  const reclaimed = (await db.execute(sql`
    UPDATE studio_creator_payout_monthly_runs
    SET attempts = attempts + 1, last_attempt_at = now()
    WHERE month_key = ${monthKey} AND completed_at IS NULL
      AND last_attempt_at < now() - interval '${sql.raw(RECLAIM_AFTER)}'
    RETURNING month_key`)) as any[];
  return reclaimed.length > 0;
}

async function processMonth(
  monthKey: string,
  cfg: PayoutPolicyConfig,
  deps: MonthEndRunDeps,
): Promise<MonthEndRunResult> {
  const tz = cfg.payoutTimezone!;
  const cutoff = monthStartUtc(nextMonthKey(monthKey), tz); // first instant AFTER month M
  // Durable per-creator items (idempotent; a reclaimed run keeps its rows).
  await db.execute(sql`
    INSERT INTO studio_creator_payout_monthly_run_items (month_key, creator_id)
    SELECT ${monthKey}, creator_id FROM studio_creator_balances
    ON CONFLICT (month_key, creator_id) DO NOTHING`);
  const items = (await db.execute(sql`
    SELECT creator_id FROM studio_creator_payout_monthly_run_items
    WHERE month_key = ${monthKey} AND status IN ('pending', 'running', 'recovery')
    ORDER BY creator_id`)) as any[];
  for (const item of items) {
    await processItem(monthKey, String(item.creator_id), cutoff, deps);
  }

  await db.execute(
    sql`UPDATE studio_creator_payout_monthly_runs SET last_attempt_at = now() WHERE month_key = ${monthKey}`,
  );
  // A run completes ONLY when every item is done or skipped (HIS finding D):
  // pending/running/recovery items keep it incomplete, reclaimable and
  // visible - an undecided payout never lets its month close.
  const remaining = (await db.execute(sql`
    SELECT 1 AS one FROM studio_creator_payout_monthly_run_items
    WHERE month_key = ${monthKey} AND status NOT IN ('done', 'skipped') LIMIT 1`)) as any[];
  if (remaining.length) return { ran: true, monthKey, summary: "incomplete_items_remain" };
  const summary = (await db.execute(sql`
    SELECT creator_id AS "creatorId", status, payout_id AS "payoutId", code FROM studio_creator_payout_monthly_run_items
    WHERE month_key = ${monthKey} ORDER BY creator_id`)) as any[];
  await db.execute(sql`
    UPDATE studio_creator_payout_monthly_runs SET completed_at = now(), summary = ${JSON.stringify(summary)}::jsonb
    WHERE month_key = ${monthKey} AND completed_at IS NULL`);
  return { ran: true, monthKey, summary };
}

async function processItem(monthKey: string, creatorId: string, cutoff: Date, deps: MonthEndRunDeps): Promise<void> {
  // Fenced per-creator lease (HIS finding D): pending/recovery, or a stale
  // lease from a crashed attempt. Every later write carries the token; an
  // old worker reclaimed away can never overwrite the new one.
  const token = randomUUID();
  const leased = (await db.execute(sql`
    UPDATE studio_creator_payout_monthly_run_items
    SET status = 'running', lease_token = ${token}::uuid,
        lease_expires_at = now() + interval '${sql.raw(ITEM_LEASE)}', updated_at = now()
    WHERE month_key = ${monthKey} AND creator_id = ${creatorId}
      AND (status = 'pending'
           OR (status = 'recovery' AND updated_at < now() - interval '${sql.raw(RECOVERY_RECHECK)}')
           OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at < now())))
    RETURNING payout_id`)) as any[];
  if (!leased.length) return;
  let payoutId: string | null = leased[0]?.payout_id ? String(leased[0].payout_id) : null;
  const beat = async (): Promise<boolean> =>
    (
      (await db.execute(sql`
    UPDATE studio_creator_payout_monthly_run_items
    SET lease_expires_at = now() + interval '${sql.raw(ITEM_LEASE)}', updated_at = now()
    WHERE month_key = ${monthKey} AND creator_id = ${creatorId} AND lease_token = ${token}::uuid
    RETURNING creator_id`)) as any[]
    ).length > 0;
  const finish = async (status: "pending" | "done" | "skipped" | "recovery", code: string | null) => {
    // Fenced: 0 rows = the lease was reclaimed; this worker's result is void.
    await db.execute(sql`
      UPDATE studio_creator_payout_monthly_run_items
      SET status = ${status}, code = ${code}, payout_id = ${payoutId}::uuid,
          lease_expires_at = NULL, updated_at = now()
      WHERE month_key = ${monthKey} AND creator_id = ${creatorId} AND lease_token = ${token}::uuid`);
  };
  try {
    // HIS review point 4: same gates as the interactive lanes, fresh per creator.
    deps.requireEffects();
    await deps.rejectSuspended(creatorId);
    // HIS finding C: the (period, creator) payout identity is DURABLE
    // (partial unique index) - resume binds by period, never by timestamp.
    if (!payoutId) {
      const existing = (await db.execute(sql`
        SELECT id FROM studio_creator_payouts
        WHERE period_month_key = ${monthKey} AND creator_id = ${creatorId}
          AND status NOT IN ('failed', 'reversed')
        ORDER BY created_at DESC LIMIT 1`)) as any[];
      if (existing[0]) {
        payoutId = String(existing[0].id);
        await db.execute(sql`
          UPDATE studio_creator_payout_monthly_run_items SET payout_id = ${payoutId}::uuid, updated_at = now()
          WHERE month_key = ${monthKey} AND creator_id = ${creatorId} AND lease_token = ${token}::uuid`);
      }
    }

    if (payoutId) {
      const pr = (await db.execute(
        sql`SELECT status FROM studio_creator_payouts WHERE id = ${payoutId}::uuid`,
      )) as any[];
      const st = String(pr[0]?.status ?? "");
      if (st === "succeeded") return await finish("done", null);
      if (st === "processing" || st === "unknown") {
        // Bounded reconcile through the CANONICAL recovery lane (HIS v16.2
        // finding 5): recoverCreatorPayout re-reads provider state for the
        // SAME payout/key - never a new transfer while undecided. Past the
        // attempt cap the item stays actionable with an explicit manual
        // escalation code; the run stays incomplete and visible either way.
        const att = (await db.execute(sql`
          UPDATE studio_creator_payout_monthly_run_items
          SET recovery_attempts = recovery_attempts + 1, updated_at = now()
          WHERE month_key = ${monthKey} AND creator_id = ${creatorId} AND lease_token = ${token}::uuid
          RETURNING recovery_attempts`)) as any[];
        if (!att.length) return; // fence lost
        if (Number(att[0].recovery_attempts) > MAX_RECOVERY_ATTEMPTS) {
          return await finish("recovery", "escalate_manual_recovery");
        }

        try {
          await recoverCreatorPayout(payoutId, {
            transferClient: deps.transferClient,
            expectedLivemode: deps.expectedLivemode,
            accountGate: deps.accountGate,
            requireEffects: deps.requireEffects,
            rejectSuspended: deps.rejectSuspended,
          });
        } catch (e) {
          return await finish("recovery", e instanceof BillingError ? e.code : "recovery_read_failed");
        }

        const after = (await db.execute(
          sql`SELECT status FROM studio_creator_payouts WHERE id = ${payoutId}::uuid`,
        )) as any[];
        const st2 = String(after[0]?.status ?? "");
        if (st2 === "succeeded") return await finish("done", null);
        if (st2 === "processing" || st2 === "unknown") return await finish("recovery", "payout_in_recovery_lane");
        // failed/reversed: reservations released by that transition; one
        // fresh request below for the remaining eligible pool.
        payoutId = null;
      }

      if (st === "pending_commit" && payoutId) {
        if (!(await beat())) return; // fence lost mid-work
        const committed = await commitCreatorPayout(payoutId, MONTH_END_SYSTEM_ACTOR, null, {
          transferClient: deps.transferClient,
          expectedLivemode: deps.expectedLivemode,
          accountGate: deps.accountGate,
          sendingFeeGate: deps.sendingFeeGate,
          feeMonthKey: monthKey,
          requireEffects: deps.requireEffects,
          rejectSuspended: deps.rejectSuspended,
        });
        return committed.ok ? await finish("done", null) : await finish("recovery", String(committed.error)); // outcome unknown: money may have moved
      }

      // failed/canceled: reservations were released by that transition; one
      // fresh request below for the remaining eligible pool.
      payoutId = null;
    }

    if (!(await beat())) return;
    const { payout } = await requestCreatorPayout(creatorId, {
      accountGate: deps.accountGate,
      expectedLivemode: deps.expectedLivemode,
      eligibleAsOf: cutoff,
      periodMonthKey: monthKey,
      // ATOMIC request/item binding in the request's own transaction (HIS
      // finding C): no crash window between the payout insert and its bind.
      runItem: { monthKey, creatorId, leaseToken: token },
    });
    payoutId = String(payout.id);
    if (!(await beat())) return;
    const committed = await commitCreatorPayout(payoutId, MONTH_END_SYSTEM_ACTOR, null, {
      transferClient: deps.transferClient,
      expectedLivemode: deps.expectedLivemode,
      accountGate: deps.accountGate,
      sendingFeeGate: deps.sendingFeeGate,
      feeMonthKey: monthKey,
      requireEffects: deps.requireEffects,
      rejectSuspended: deps.rejectSuspended,
    });
    return committed.ok ? await finish("done", null) : await finish("recovery", String(committed.error));
  } catch (e) {
    const code = e instanceof BillingError ? e.code : "unexpected_error";
    // Terminal outcomes end the item visibly; everything else returns it to
    // 'pending' with the code recorded - transient failures stay actionable
    // (HIS finding D), and a reserved fee claim is resolved by ITS payout's
    // outcome hooks, never by this item's status.
    return await finish(TERMINAL_ITEM_CODES.has(code) ? "skipped" : "pending", code);
  }
}

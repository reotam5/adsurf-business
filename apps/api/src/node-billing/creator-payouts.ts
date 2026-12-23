import { getPayoutPolicyConfig, requireConfiguredPayoutPolicy } from "./payout-policy-config.js";
/** USD creator payouts. Source candidate, not activated. Gross usage reward is
 * allocated once per ticket. Verified outgoing sending fee is creator-borne.
 * Purchase fees and FX are never inferred or deducted. Actual bank arrival is
 * not proved by a Stripe Transfer response. Existing provider binding, replay,
 * locking and unknown-outcome protections are retained below. */

import {
  creatorPayoutBreakdown,
  makeVerifiedPayoutRouteContext,
  parseStoredRouteSnapshot,
  serializeRouteSnapshot,
  type CreatorSendingFeeGate,
  type VerifiedCreatorSendingFee,
  type VerifiedPayoutRouteContext,
} from "./creator-payout-accounting.js";
import {
  planPayout,
  replanNegativeLegs,
  validateFrozenPlan,
  reservablePositive,
  type PlannerSnapshot,
  type RootState,
  type EligibleReward,
  type PlannerFailure,
} from "./creator-payout-residual-planner.js";
import { claimMonthlyFee, settleMonthlyFee, releaseMonthlyFee } from "./creator-payout-monthly-fee.js";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { sql as pgSql } from "../db/index.js";
import { BillingError } from "./errors.js";
import { TransferClient, TransferView } from "./stripe-transfers.js";

// ---------------------------------------------------------------------------
// CONCURRENCY PROTOCOL (HIS audits 55c67f7d / 95d0). ONE global lock order:
//   [writer's own row locks] -> pg advisory ('studio_creator_payout', creator)
//   -> studio_creator_balances row -> studio_creator_payout row(s).
// CONNECTION DISCIPLINE (starvation fix): a commit uses EXACTLY ONE connection
// end to end - the reserved one. Phase transactions run ON that reservation;
// no pooled connection is ever acquired while holding one, so max-pool
// concurrent commits cannot starve each other, and same-creator waiters hold
// exactly their own one connection while parked on the advisory.
// FENCE: the session advisory on the reservation fences gate / phase 1 /
// provider call / phase 2 against refund reconciliation. Probes shrink the
// loss-detection window but CANNOT close it (probe -> write is still a gap);
// when loss is detected after the provider call the outcome is recorded as
// fence_lost, an unfenced durable obligation - never silently trusted.
// SCOPE HONESTY: this protocol serializes LOCAL writers only. A refund
// processed externally at the provider (dashboard/API, no local writer) is
// outside any local lock; it becomes visible only when the provider's event
// or a reconciliation pass applies it locally, or when the transfer-side
// recovery lane observes canonical provider state. Nothing here is claimed
// to "conserve" the pool against external reality.
// ---------------------------------------------------------------------------

/** postgres.js-style executable: the pool client, a reservation, or a manual tx. */
type SqlLike = (strings: TemplateStringsArray, ...values: any[]) => Promise<any[]>;

const firstRow = (r: unknown): any => (r as any[])[0];

/** Typed array Parameter - the ONLY way an array leaves this module (R7,
 * v1.4/v1.5 reviews). A RAW array interpolation is a real binding defect
 * ONLY for non-zero inferred oids: handleValue (types.js:76-94) pushes a
 * raw array with inferType(x), which recurses the FIRST ELEMENT and returns
 * the SCALAR oid (types.js:220-229: bigint[] -> 20), and a NONZERO oid is
 * never replaced, so Bind (connection.js:959-961) serializes it via the
 * scalar fallback '' + x - comma-joined, not an array literal. (A raw
 * string[] infers 0, which ParameterDescription - connection.js:626-633 -
 * replaces with the SERVER-described array oid from the explicit ::uuid[]
 * cast, so that path worked; the explicit typed form below is kept anyway
 * as conservative exact design.)
 * The factory is the POOL sql's .array used PURELY as a Parameter
 * constructor (index.js:322-326): no query is issued on the pool, the
 * Parameter value class is execution-handle-independent, and the array oid
 * resolves through the pool's typeArrayMap fetched from pg_type at connect
 * (types.js:87-91, connection.js:784-787: int8 20 -> 1016, text 25 -> 1009).
 * This survives every SqlLike wrapper chain (txPool tx, txReserved checked
 * function, lane Q) untouched - the checked wrappers keep their full
 * alive/death fencing because the Parameter is only a VALUE interpolated
 * into the query they already fence. Elements serialize exactly ('' + x per
 * element: bigints as exact decimal strings, never Number); empty arrays
 * serialize '{}' which the ::bigint[]/::uuid[] casts accept. */
function typedArray(xs: readonly (string | bigint)[], oid: 20 | 25) {
  const factory = (pgSql as any)?.array;
  if (typeof factory !== "function") {
    throw new BillingError("payout_array_parameter_unsupported", "内部エラーが発生しました。", 500);
  }

  return factory([...xs], oid);
}

/** Bounded commit dispatcher: every commit gets its OWN single-connection
 * client (never a shared-pool reserve() handle - in postgres.js 3.4.x a
 * reserved handle keeps issuing writes after its socket dies, which escapes
 * the promise and crashes the process), so concurrent commits queue in-process
 * instead of starving a shared pool. 8 caps lane connections to Postgres;
 * commits are admin-frequency. */
const MAX_CONCURRENT_COMMITS = 8;
let activeCommits = 0;
const commitWaiters: Array<() => void> = [];

async function acquireCommitSlot(): Promise<void> {
  if (activeCommits < MAX_CONCURRENT_COMMITS) {
    activeCommits++;
    return;
  }

  // Slot is TRANSFERRED by the releaser - never claimed off the counter,
  // so a new arrival can never overtake a queued waiter beyond the cap.
  await new Promise<void>((resolve) => commitWaiters.push(resolve));
}

function releaseCommitSlot(): void {
  const next = commitWaiters.shift();
  if (next)
    next(); // hand the permit directly to the oldest waiter
  else activeCommits--;
}

/** Transaction on a POOLED connection (postgres.js reserves one for fn). */
function txPool<T>(fn: (tx: SqlLike) => Promise<T>): Promise<T> {
  return (pgSql as any).begin((tx: unknown) => fn(tx as SqlLike)) as Promise<T>;
}

/** Minimal explicit transaction on one dedicated lane connection. EVERY
 * statement - BEGIN, each fn statement, COMMIT, ROLLBACK - goes through the
 * checked wrapper: a synchronous sticky-dead read in the SAME task as the
 * issuance. Because awaited continuations run as microtasks and socket-close
 * handling is a macrotask, no kill can interleave between the check and the
 * write; a kill already delivered has already set the flag. `alive` is the
 * onclose-bound flag for THIS connection (session identity: a max-1 client
 * never substitutes another connection - after death nothing is issued, so no
 * reconnect can silently move the session fence). A dead backend already
 * rolled its transaction back server-side, so rollback is skipped when dead. */
async function txReserved<T>(
  conn: SqlLike,
  fn: (tx: SqlLike) => Promise<T>,
  alive: () => boolean,
  death: { race: <R>(q: Promise<R>) => Promise<R> },
): Promise<T> {
  const fenceError = () =>
    new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
  // Flag gate AND death race: the onclose flag can legitimately LAG a
  // server-side kill (FIN not yet processed), and postgres.js 3.4.x never
  // rejects a query that was in flight across a FATAL-ErrorResponse close -
  // it would hang forever. Racing every statement against the connection-
  // bound death signal bounds every such statement to the kill delivery.
  const checked = ((strings: TemplateStringsArray, ...vals: unknown[]) => {
    if (!alive()) throw fenceError();
    return death.race((conn as any)(strings, ...vals));
  }) as unknown as SqlLike;
  await checked`begin`;
  try {
    const r = await fn(checked);
    await checked`commit`;
    return r;
  } catch (e) {
    if (alive()) {
      try {
        await checked`rollback`;
      } catch {
        /* connection died racing rollback */
      }
    }

    throw e;
  }
}

// FRESH ACCOUNT GATE (HIS detachedConnect2867 boundary). The money path never
// trusts the stored connect_details_submitted snapshot: request and commit
// require a gate that reads the provider's CURRENT state. payoutsReady must be
// backed by FRESH evidence, not a cached status getter: v2 account country +
// full service agreement + recipient stripe_transfers capability, and v1
// payouts_enabled + mode + account id (HIS's wording). Implemented and owned
// by HIS's onboarding lane; absent gate fails closed (503) exactly like a
// missing transfer client. No dummy live creator account for qualification.
export interface CreatorPayoutAccountStatus {
  connectAccountId: string | null; // provider-bound account for this creator
  livemode: boolean | null; // mode of the binding as reported by the provider
  country: string | null; // provider-verified destination country (v2 identity); null when unproven
  payoutsReady: boolean; // fresh capabilities + agreement + country qualify for payouts
  detail?: string;
}

/** Bound-lane evidence override (R3 v2): when the commit lane has already
 * bound its executing credential, the gate reads BOTH v1 and v2 evidence
 * through it, so country/mode/capability proof and the executing transport
 * derive from ONE credential resolution. */
export interface PayoutLaneEvidence {
  accounts: { retrieve(id?: string): Promise<unknown> };
  fetchV2: (accountId: string) => Promise<unknown>;
}

export interface CreatorPayoutAccountGate {
  getStatus(creatorId: string, lane?: PayoutLaneEvidence): Promise<CreatorPayoutAccountStatus>;
}

const requireAccountGate = (deps: { accountGate?: CreatorPayoutAccountGate }): CreatorPayoutAccountGate => {
  if (!deps.accountGate)
    throw new BillingError("payout_lane_not_configured", "出金レーンはまだ有効化されていません。", 503);
  return deps.accountGate;
};

// ---------------------------------------------------------------------------
// Creator-requested, owner-reviewed payouts have no automatic schedule.
// An optional owner-set minimum can add a threshold; absence invents no policy.
type PayoutStatus = "pending_commit" | "processing" | "succeeded" | "failed" | "reversed" | "unknown";

// Monotonic transitions. Terminal: failed, reversed. succeeded -> reversed is
// the only post-terminal transition (documented post-success reversal lane).
const ALLOWED_TRANSITIONS: Record<PayoutStatus, PayoutStatus[]> = {
  pending_commit: ["processing", "failed"],
  processing: ["succeeded", "reversed", "unknown"],
  unknown: ["processing", "succeeded", "reversed"],
  succeeded: ["reversed"],
  failed: [],
  reversed: [],
};

// Stripe guarantees idempotency-key dedupe for a documented minimum of 24h.
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Raw rows are snake_case; callers get the camelCase shape. */
const rowToPayout = (r: any) =>
  r == null
    ? r
    : {
        id: r.id,
        creatorId: r.creator_id,
        grossUsdMicros: r.gross_usd_micros,
        status: r.status,
        stripeConnectAccountId: r.stripe_connect_account_id,
        idempotencyKey: r.idempotency_key,
        stripeTransferId: r.stripe_transfer_id,
        transferAmountMinor: r.transfer_amount_minor,
        transferCurrency: r.transfer_currency,
        sendingFeeUsdMicros: r.sending_fee_usd_micros,
        netUsdMicros: r.net_usd_micros,
        residualUsdMicros: r.residual_usd_micros,
        feeCollection: r.fee_collection,
        feeReference: r.fee_reference,
        feeQuoteExpiresAt: r.fee_quote_expires_at,
        transferRoute: r.transfer_route,
        // DTO boundary: bigint cannot pass through native JSON; emit the exact
        // decimal string, never a rounded Number. Internal planning reads
        // reservation_seq directly as bigint (beginCommit).
        reservationSeq: r.reservation_seq == null ? null : String(r.reservation_seq),
        destinationCountry: r.destination_country ?? null,
        committedBy: r.committed_by,
        committedAt: r.committed_at == null ? r.committed_at : new Date(r.committed_at),
        failureCode: r.failure_code,
        failureDetail: r.failure_detail,
        createdAt: r.created_at == null ? r.created_at : new Date(r.created_at),
        updatedAt: r.updated_at == null ? r.updated_at : new Date(r.updated_at),
      };

/** Unallocated matured USD rewards only. A paid ticket later refunded is a
 * diagnostic, NEVER creator debt and NEVER subtracted from new earnings. */
async function computeUnallocatedUsdMicros(ex: SqlLike, creatorId: string): Promise<bigint> {
  const row = firstRow(
    await ex`SELECT coalesce(sum(ur.amount_usd_micros), 0)::bigint AS t
    FROM studio_creator_usage_rewards ur JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
    WHERE ur.creator_id=${creatorId} AND tk.status <> 'refunded'
      AND ur.created_at <= now() - interval '14 days'
      AND NOT EXISTS (SELECT 1 FROM studio_creator_payout_allocations a
        JOIN studio_creator_payouts p ON p.id=a.payout_id
        WHERE a.reward_id=ur.id AND p.status IN ('pending_commit','processing','unknown','succeeded'))`,
  );
  return BigInt(row?.t ?? 0);
}

// ---------------------------------------------------------------------------
// Residual accounting v1.1 (HIS model; Main-selected F1/F2/F3). Settled signed
// positions from an append-only settlement journal; reservations derived from
// non-terminal payout statuses - never a second mutable source of truth.
// ---------------------------------------------------------------------------

/** Root states: settled V per root from the journal, plus unsettled leg
 * reservations on non-terminal payouts. excludePayoutId removes one payout's
 * own legs. PRIORITY (model section 5, review point 2): ALL in-flight
 * (processing/unknown) reservations subtract unconditionally; pending_commit
 * plans subtract only when their durable reservation sequence precedes
 * priorityCutoff - a later plan can never steal capacity an earlier
 * still-valid plan needs. A null cutoff means "newest plan" (request path:
 * all pending plans outrank it). The sequence is assigned by nextval UNDER
 * the creator advisory in the request path, so sequence order IS
 * serialization order (created_at is transaction-start, before the advisory
 * wait, and JS timestamp conversion loses PostgreSQL microseconds - neither
 * is used for ordering). Legacy rows with NULL reservation_seq always rank
 * oldest. */
async function loadRootStates(
  ex: SqlLike,
  creatorId: string,
  excludePayoutId: string | null,
  priorityCutoff: { reservationSeq: bigint; payoutId: string } | null = null,
): Promise<RootState[]> {
  const rows = await ex`WITH roots AS (
      SELECT p.id, p.created_at FROM studio_creator_payouts p
      WHERE p.creator_id = ${creatorId} AND p.residual_usd_micros IS NOT NULL AND p.residual_usd_micros > 0
      UNION
      SELECT sl.root_payout_id AS id, p.created_at FROM studio_creator_payout_settlement_legs sl
        JOIN studio_creator_payouts p ON p.id = sl.root_payout_id
        JOIN studio_creator_payout_settlement_events e ON e.id = sl.event_id AND e.creator_id = ${creatorId}
      UNION
      SELECT l.root_payout_id AS id, p.created_at FROM studio_creator_payout_adjustment_legs l
        JOIN studio_creator_payouts p ON p.id = l.root_payout_id
        JOIN studio_creator_payouts owner ON owner.id = l.payout_id AND owner.creator_id = ${creatorId}
    ), settled AS (
      SELECT sl.root_payout_id AS id, coalesce(sum(sl.amount_usd_micros), 0)::bigint AS v
      FROM studio_creator_payout_settlement_legs sl
      JOIN studio_creator_payout_settlement_events e ON e.id = sl.event_id AND e.creator_id = ${creatorId}
      GROUP BY sl.root_payout_id
    ), unsettled AS (
      SELECT l.root_payout_id AS id,
        coalesce(sum(CASE WHEN l.amount_usd_micros > 0 THEN l.amount_usd_micros ELSE 0 END), 0)::bigint AS pos,
        coalesce(sum(CASE WHEN l.amount_usd_micros < 0 THEN -l.amount_usd_micros ELSE 0 END), 0)::bigint AS neg,
        coalesce(sum(CASE WHEN l.amount_usd_micros < 0 AND p.status = 'pending_commit' THEN -l.amount_usd_micros ELSE 0 END), 0)::bigint AS neg_pending,
        coalesce(sum(CASE WHEN l.amount_usd_micros < 0 AND p.status = 'processing' THEN -l.amount_usd_micros ELSE 0 END), 0)::bigint AS neg_processing,
        coalesce(sum(CASE WHEN l.amount_usd_micros < 0 AND p.status = 'unknown' THEN -l.amount_usd_micros ELSE 0 END), 0)::bigint AS neg_unknown
      FROM studio_creator_payout_adjustment_legs l
      JOIN studio_creator_payouts p ON p.id = l.payout_id
      WHERE p.creator_id = ${creatorId}
        AND (${excludePayoutId}::uuid IS NULL OR p.id <> ${excludePayoutId}::uuid)
        AND (p.status IN ('processing','unknown')
          OR (p.status = 'pending_commit' AND (${priorityCutoff?.reservationSeq ?? null}::bigint IS NULL
            OR p.reservation_seq IS NULL
            OR (p.reservation_seq, p.id) < (${priorityCutoff?.reservationSeq ?? null}::bigint, ${priorityCutoff?.payoutId ?? null}::uuid))))
      GROUP BY l.root_payout_id
    )
    SELECT r.id, r.created_at, coalesce(s.v, 0)::bigint AS v,
      coalesce(u.pos, 0)::bigint AS pos, coalesce(u.neg, 0)::bigint AS neg,
      coalesce(u.neg_pending, 0)::bigint AS neg_pending,
      coalesce(u.neg_processing, 0)::bigint AS neg_processing,
      coalesce(u.neg_unknown, 0)::bigint AS neg_unknown
    FROM roots r LEFT JOIN settled s ON s.id = r.id LEFT JOIN unsettled u ON u.id = r.id`;
  // bigint end to end (review point 4): the driver returns real bigints for
  // ::bigint columns; no Number conversion anywhere in planning state.
  // NOTE (documented, review point 6): a SUM beyond int64 range fails closed
  // with a driver error - never a silent precision loss.
  return (rows as any[]).map((r) => ({
    rootPayoutId: String(r.id),
    createdAt: new Date(r.created_at).toISOString(),
    settledV: BigInt(r.v),
    unsettledPositive: BigInt(r.pos),
    unsettledNegative: BigInt(r.neg),
    reservedNegativePending: BigInt(r.neg_pending),
    reservedNegativeProcessing: BigInt(r.neg_processing),
    reservedNegativeUnknown: BigInt(r.neg_unknown),
  }));
}

/** ONE consistent planning snapshot. Callers hold the creator advisory
 * (request/commit), so no recovery transition can interleave between reads. */
async function loadPlannerSnapshot(ex: SqlLike, creatorId: string, eligibleAsOf?: Date): Promise<PlannerSnapshot> {
  // Pinned eligibility cutoff for the month-end batch (period pinning, HIS
  // v16 review point 3): rewards must be matured AT the period end, so
  // nothing earned or maturing after the cutoff is swept in. NULL = live now().
  const asOf = eligibleAsOf ?? null;
  const rewardRows = await ex`SELECT ur.id, ur.amount_usd_micros::bigint AS amt,
      coalesce(array_agg(DISTINCT ha.payout_id) FILTER (WHERE ha.payout_id IS NOT NULL), '{}') AS roots
    FROM studio_creator_usage_rewards ur JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
    LEFT JOIN studio_creator_payout_allocations ha ON ha.reward_id = ur.id
    WHERE ur.creator_id = ${creatorId} AND tk.status <> 'refunded'
      AND ur.created_at <= coalesce(${asOf}::timestamptz, now()) - interval '14 days'
      AND NOT EXISTS (SELECT 1 FROM studio_creator_payout_allocations a
        JOIN studio_creator_payouts p ON p.id = a.payout_id
        WHERE a.reward_id = ur.id AND p.status IN ('pending_commit','processing','unknown','succeeded'))
    GROUP BY ur.id, ur.amount_usd_micros`;
  const rewards: EligibleReward[] = (rewardRows as any[]).map((r) => ({
    rewardId: String(r.id),
    amountUsdMicros: BigInt(r.amt),
    historicalRootPayoutIds: (r.roots as any[]).map(String),
  }));
  const roots = await loadRootStates(ex, creatorId, null);
  return { rewards, roots, minimumUsdMicros: null };
}

// Interim DEL safety gate, not a settlement/recovery feature. Uses caller's
// transaction and the existing creator advisory; no separate snapshot/pool.
export async function assertCreatorDeletionSettled(ex: SqlLike, creatorId: string, lockForPurge = true): Promise<void> {
  if (lockForPurge) {
    const lock = firstRow(
      await ex`SELECT pg_try_advisory_xact_lock(hashtext('studio_creator_payout'),hashtext(${creatorId})) AS acquired`,
    );
    // Never WAIT for creator lock while holding the deletion user lock: payout
    // admission takes creator advisory before user/FK locks. Try+hold avoids
    // inversion and leaves the original operation free to finish after rollback.
    if (lock?.acquired !== true)
      throw new BillingError(
        "delete_earnings_unverifiable",
        "報酬と出金の確認が完了していないため、アカウントは削除されていません。",
        409,
      );
    // No exclusive reward fence here: purge writes nothing to creator reward,
    // balance, payout, allocation or ledger rows, so settlement cannot race it.
    // An exclusive try-lock against continuous shared accrual could starve and
    // block deletion forever.
  }

  // TEMPORARY protective hold until the closed-creator payout lane is
  // implemented: deleting a creator with unpaid
  // or future earnings would strand that money, because both payout lanes
  // refuse deleted creators today. This is sequencing safety, never a
  // permanent undeletability policy and never forfeiture; the retained-claim
  // design removes it together with the closed-creator payout lane. It reads the
  // attribution anchors, never the live workflow rows, so it stays truthful
  // as content purge proceeds. Protects PURGE only, never the verified
  // renewal cancel.
  const origins = firstRow(
    await ex`SELECT 1 FROM studio_workflow_attribution_anchors WHERE owner_id=${creatorId} AND usage_reward=true LIMIT 1`,
  );
  if (origins)
    throw new BillingError(
      "delete_earnings_unresolved",
      "未払いまたは今後発生する報酬があるため、アカウントはまだ削除できません。報酬の支払い経路が整い次第、削除できるようになります。",
      409,
    );
  const held = firstRow(
    await ex`SELECT 1 FROM studio_creator_payouts WHERE creator_id=${creatorId} AND status IN ('pending_commit','processing','unknown')
  UNION ALL SELECT 1 FROM studio_creator_usage_rewards ur JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
   WHERE ur.creator_id=${creatorId} AND tk.status<>'refunded' AND ur.amount_usd_micros<>0
    AND NOT EXISTS(SELECT 1 FROM studio_creator_payout_allocations a JOIN studio_creator_payouts p ON p.id=a.payout_id
      WHERE a.reward_id=ur.id AND p.status IN ('pending_commit','processing','unknown','succeeded'))
  UNION ALL SELECT 1 FROM studio_creator_balances b WHERE b.creator_id=${creatorId}
    AND b.balance_tenths_jpy<>0 LIMIT 1`,
  );
  if (held)
    throw new BillingError(
      "delete_earnings_unresolved",
      "未払いまたは今後発生する報酬があるため、アカウントはまだ削除できません。報酬の支払い経路が整い次第、削除できるようになります。",
      409,
    );
  const roots = await loadRootStates(ex, creatorId, null);
  if (roots.some((root) => root.settledV !== 0n || root.unsettledPositive !== 0n || root.unsettledNegative !== 0n))
    throw new BillingError(
      "delete_earnings_unresolved",
      "未払いまたは今後発生する報酬があるため、アカウントはまだ削除できません。報酬の支払い経路が整い次第、削除できるようになります。",
      409,
    );
}

const plannerError = (f: PlannerFailure): BillingError => {
  switch (f.kind) {
    case "payout_nothing_payable":
      return new BillingError("payout_nothing_payable", "出金可能な残高がありません。", 402);
    case "payout_below_minimum":
      return new BillingError("payout_below_minimum", "出金可能額が最低額に達していません。", 402);
    default:
      return new BillingError("payout_amount_out_of_range", "金額を正確に処理できません。", 503);
  }
};

/** Settlement journal (v1.1 sections 2/8). On canonical success: credit root P
 * its dust d_P once, and settle every frozen signed leg against its root as
 * -j. On full reversal after success: one exact inverse event referencing the
 * settle. UNIQUE(payout_id, event_kind) makes both idempotent; inverse rows
 * reference and never exceed the applied settle legs. */
async function settlePayoutJournalTx(tx: SqlLike, payoutId: string, creatorId: string): Promise<void> {
  const payout = firstRow(await tx`SELECT residual_usd_micros FROM studio_creator_payouts WHERE id = ${payoutId}`);
  const ev = firstRow(
    await tx`INSERT INTO studio_creator_payout_settlement_events (payout_id, creator_id, event_kind)
    VALUES (${payoutId}, ${creatorId}, 'settle') ON CONFLICT (payout_id, event_kind) DO NOTHING RETURNING id`,
  );
  if (!ev) return; // already settled (guarded transitions make this unreachable; idempotent anyway)
  const dust = BigInt(payout?.residual_usd_micros ?? 0);
  if (dust > 0n) {
    await tx`INSERT INTO studio_creator_payout_settlement_legs (event_id, root_payout_id, amount_usd_micros)
      VALUES (${ev.id}, ${payoutId}, ${dust})`;
  }

  await tx`INSERT INTO studio_creator_payout_settlement_legs (event_id, root_payout_id, amount_usd_micros)
    SELECT ${ev.id}, l.root_payout_id, -l.amount_usd_micros
    FROM studio_creator_payout_adjustment_legs l WHERE l.payout_id = ${payoutId}`;
}

async function reversePayoutJournalTx(tx: SqlLike, payoutId: string, creatorId: string): Promise<void> {
  const settle = firstRow(
    await tx`SELECT id FROM studio_creator_payout_settlement_events
    WHERE payout_id = ${payoutId} AND event_kind = 'settle'`,
  );
  if (!settle) {
    // A legacy row that succeeded before the journal existed has no settle
    // event; it is invertible only when it carried nothing.
    const leftover = firstRow(
      await tx`SELECT
        (SELECT coalesce(residual_usd_micros, 0) FROM studio_creator_payouts WHERE id = ${payoutId}) AS dust,
        (SELECT count(*)::int FROM studio_creator_payout_adjustment_legs WHERE payout_id = ${payoutId}) AS legs`,
    );
    if (BigInt(leftover?.dust ?? 0) === 0n && Number(leftover?.legs ?? 0) === 0) return;
    throw new BillingError("payout_journal_inconsistent", "決済ジャーナルが不整合です。手動確認が必要です。", 500);
  }

  const ev = firstRow(
    await tx`INSERT INTO studio_creator_payout_settlement_events (payout_id, creator_id, event_kind, reverses_event_id)
    VALUES (${payoutId}, ${creatorId}, 'reverse', ${settle.id}) ON CONFLICT (payout_id, event_kind) DO NOTHING RETURNING id`,
  );
  if (!ev) return;
  await tx`INSERT INTO studio_creator_payout_settlement_legs (event_id, root_payout_id, amount_usd_micros)
    SELECT ${ev.id}, sl.root_payout_id, -sl.amount_usd_micros
    FROM studio_creator_payout_settlement_legs sl WHERE sl.event_id = ${settle.id}`;
}

/** Payable pool clamped at zero for reservation decisions. */
/** v1.1: payable is the read-only planner projection over the current pool and
 * root positions (raw rewards + reservable positive credit - backed negative
 * demand). Display/validation only; it never creates credit. */
async function computePayableUsdMicros(ex: SqlLike, creatorId: string): Promise<bigint> {
  const snapshot = await loadPlannerSnapshot(ex, creatorId);
  const plan = planPayout(snapshot);
  return "kind" in plan ? 0n : plan.adjustedGrossUsdMicros;
}

export async function getCreatorPayoutSummary(creatorId: string) {
  const cfg = await getPayoutPolicyConfig();
  const minimumUsdMicros = cfg?.minimumUsdMicros ?? null;
  // Truthful readiness under the owner-approved DEFINED-PLATFORM-PRICE model
  // (2026-11-15, HIS v16.4): readiness is the configured policy's own
  // composition - the exact fields the month-end runner gates on, fail
  // closed. The obsolete 'verifiedSendingFee' provider-fee gate is REMOVED:
  // the configured fee IS AdSurf's own price, never a provider attestation.
  // An incomplete policy is reported truthfully in policyUnset - and payout
  // history/projections are NEVER hidden just because it is incomplete
  // (the request/commit lanes enforce their own fail-closed gates).
  const unset: string[] = [];
  if (!cfg) unset.push("payoutPolicy");
  else {
    if (cfg.schedule === null) unset.push("schedule");
    if (cfg.minimumUsdMicros === null) unset.push("minimumUsdMicros");
    if (cfg.feeCollection === null) unset.push("feeCollection");
    if (cfg.feeFlatUsdMicros === null) unset.push("feeFlatUsdMicros");
    if (cfg.feeBps === null) unset.push("feeBps");
    if (cfg.feeMonthlyActiveUsdMicros === null) unset.push("feeMonthlyActiveUsdMicros");
    // Same field set the runner gates on (HIS v16.6): the boundary timezone
    // is part of the composition - the loader's owner-approved default means
    // this only trips when even that is absent.
    if (!cfg.payoutTimezone) unset.push("payoutTimezone");
  }

  const policyReady = unset.length === 0;
  // v1.4 read-only projection: ONE actual database snapshot drives payable,
  // the exposure view, outstanding AND the payout list. REPEATABLE READ READ
  // ONLY pins one snapshot for every statement in the tx (v1.3 review point
  // 6: an advisory serializes only advisory-taking payout writers - ticket
  // refund writers remain unfenced, and READ COMMITTED can mix reward
  // backing across queries). Display never creates credit. Number conversion
  // only after an exact safe-integer range proof - out-of-range renders
  // null, never a rounded value.
  const num = (x: bigint): number | null =>
    (x >= 0n && x <= BigInt(Number.MAX_SAFE_INTEGER)) || (x < 0n && -x <= BigInt(Number.MAX_SAFE_INTEGER))
      ? Number(x)
      : null;
  return txPool(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const snapshot = await loadPlannerSnapshot(tx, creatorId);
    const plan = planPayout(snapshot);
    const payable = "kind" in plan ? 0n : plan.adjustedGrossUsdMicros;
    // Disjoint exposure view (v1.2 review point 4, v1.3 review point 6):
    // settled overdelivery, negative-leg reservations split by reserving
    // payout status, available-backed capacity, and the uncovered remainder
    // are reported SEPARATELY. An uncertain (processing/unknown) reservation
    // is never netted into "exposure" as if it were settlement. Reserved
    // amounts are FROZEN plan reservations as recorded - this view does not
    // re-verify their backing tickets, and positive reservations are still
    // aggregate-only risk, so reserved offsets are NOT guaranteed recovery.
    // Capacity for the remaining (still-unreserved) demand is the planner's
    // REAL deterministic shared-capacity allocation over the current
    // eligible pool, computed against synthetic roots whose only demand is
    // that remainder.
    const syntheticRoots: RootState[] = snapshot.roots.map((root) => {
      const settledOver = -root.settledV > 0n ? -root.settledV : 0n;
      const reservedTotal =
        root.reservedNegativePending + root.reservedNegativeProcessing + root.reservedNegativeUnknown;
      const remaining = settledOver > reservedTotal ? settledOver - reservedTotal : 0n;
      return {
        rootPayoutId: root.rootPayoutId,
        createdAt: root.createdAt,
        settledV: -remaining,
        unsettledPositive: 0n,
        unsettledNegative: 0n,
        reservedNegativePending: 0n,
        reservedNegativeProcessing: 0n,
        reservedNegativeUnknown: 0n,
      };
    });
    const availableBackedByRoot = new Map(
      replanNegativeLegs(snapshot.rewards, syntheticRoots).map((l) => [l.rootPayoutId, l.amountUsdMicros] as const),
    );
    const rootExposure = snapshot.roots
      .map((root) => {
        const settledOver = -root.settledV > 0n ? -root.settledV : 0n;
        const reservedTotal =
          root.reservedNegativePending + root.reservedNegativeProcessing + root.reservedNegativeUnknown;
        const remaining = settledOver > reservedTotal ? settledOver - reservedTotal : 0n;
        const availableBacked = availableBackedByRoot.get(root.rootPayoutId) ?? 0n;
        return {
          rootPayoutId: root.rootPayoutId,
          settledPositionUsdMicros: num(root.settledV),
          reservableCreditUsdMicros: num(reservablePositive(root)),
          settledOverdeliveryUsdMicros: num(settledOver),
          frozenReservedOffsetPendingUsdMicros: num(root.reservedNegativePending),
          frozenReservedOffsetInflightUsdMicros: num(root.reservedNegativeProcessing),
          frozenReservedOffsetUnknownUsdMicros: num(root.reservedNegativeUnknown),
          remainingDemandUsdMicros: num(remaining),
          availableBackedUsdMicros: num(availableBacked),
          uncoveredUsdMicros: num(remaining > availableBacked ? remaining - availableBacked : 0n),
        };
      })
      .filter(
        (r) =>
          r.settledPositionUsdMicros !== 0 ||
          (r.reservableCreditUsdMicros ?? 0) !== 0 ||
          (r.settledOverdeliveryUsdMicros ?? 0) !== 0 ||
          (r.frozenReservedOffsetPendingUsdMicros ?? 0) !== 0 ||
          (r.frozenReservedOffsetInflightUsdMicros ?? 0) !== 0 ||
          (r.frozenReservedOffsetUnknownUsdMicros ?? 0) !== 0,
      );
    const out = firstRow(
      await tx`SELECT coalesce(sum(gross_usd_micros), 0)::bigint AS t
      FROM studio_creator_payouts WHERE creator_id = ${creatorId} AND status IN ('pending_commit','processing','unknown')`,
    );
    const rows =
      await tx`SELECT * FROM studio_creator_payouts WHERE creator_id = ${creatorId} ORDER BY created_at DESC`;
    return {
      minimumUsdMicros,
      schedule: cfg?.schedule ?? null,
      policyReady,
      policyUnset: unset,
      payableUsdMicros: num(payable),
      outstandingUsdMicros: num(BigInt(out?.t ?? 0)),
      rootExposure,
      payouts: rows.map(rowToPayout),
    };
  });
}

/** Creator request: reserves the whole payable pool (no partial amounts - amount
 * choice is not a settled policy, whole-pool mirrors the pre-existing intent). */
// eligibleAsOf/periodMonthKey are the month-end runner's INTERNAL durable
// period context (creator-payout-month-end.ts, HIS v16 review points 3+5):
// eligibility pins to the period cutoff, and the period key is persisted on
// the payout row. No route ever passes them - clients cannot forge a period.
export async function requestCreatorPayout(
  creatorId: string,
  deps: {
    accountGate?: CreatorPayoutAccountGate;
    expectedLivemode?: boolean;
    eligibleAsOf?: Date;
    periodMonthKey?: string;
    runItem?: { monthKey: string; creatorId: string; leaseToken: string };
  } = {},
) {
  const configuredPolicy = await requireConfiguredPayoutPolicy();
  if (!deps.accountGate || typeof deps.expectedLivemode !== "boolean") {
    throw new BillingError("payout_lane_not_configured", "出金レーンはまだ有効化されていません。", 503);
  }

  const gate = deps.accountGate;
  // FRESH provider status (capabilities/agreement/country + bound account),
  // read BEFORE any lock - never the stored connect_details_submitted snapshot.
  const acct = await gate.getStatus(creatorId);
  if (!acct.payoutsReady || !acct.connectAccountId) {
    throw new BillingError("payout_account_not_ready", "受取口座の登録が完了していません。", 409);
  }

  // EXACT boolean match, same rule as commit: a null/unknown provider mode
  // fails closed, never skipped.
  if (acct.livemode !== deps.expectedLivemode) {
    throw new BillingError("payout_livemode_conflict", "口座モードが一致しません。", 409);
  }

  return txPool(async (tx) => {
    // F1 (v1.1, NEW lock requirement): creator advisory FIRST. The previous
    // path took only the balances row, while recovery/outcome writers take the
    // advisory - the two shared no lock, so a recovery-applied reversal could
    // interleave between pool read and allocation write.
    await tx`SELECT pg_advisory_xact_lock(hashtext('studio_creator_payout'), hashtext(${creatorId}))`;
    // "user" row KEY SHARE FIRST: payout mutations reference the creator's
    // user row (implicit FK KEY SHARE); the deletion flow locks the user
    // FOR UPDATE before its deletion advisory - without this the orders
    // invert.
    await tx`SELECT id FROM "user" WHERE id = ${creatorId} FOR KEY SHARE`;
    // DEL fence: shared deletion advisory + durable state, checked INSIDE this
    // transaction under the same locks the deletion flow holds, so the check
    // and the reservation below serialize with setup/content (covers both the
    // user-initiated lane and the month-end runner lane). 'deleting',
    // 'done' refuses new work; the lock serializes admission with purge.
    await tx`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${creatorId}))`;
    const delState = firstRow(
      await tx`SELECT state FROM studio_account_deletion_requests WHERE user_id = ${creatorId}`,
    );
    if (delState && delState.state === "deleting") {
      throw new BillingError("account_deleting", "アカウント削除の処理中のため、この操作は現在利用できません。", 409);
    }

    if (delState && delState.state === "done") {
      throw new BillingError("account_already_deleted", "このアカウントは既に削除されています。", 409);
    }

    // Durable monotonic reservation sequence assigned UNDER the fence (review
    // point 2): nextval here means seq order IS request serialization order.
    // created_at defaults to transaction START (before the advisory wait) and
    // JS Date/toISOString round-trips lose PostgreSQL microseconds, so neither
    // can order plans. Legacy rows keep NULL reservation_seq and rank oldest.
    const reservationSeq = BigInt(
      firstRow(await tx`SELECT nextval('studio_creator_payout_reservation_seq')::bigint AS s`).s,
    );
    // Lock AND bind: when the balances row is missing, FOR UPDATE locks
    // NOTHING and nothing validates the fresh account - concurrent requests
    // would double-reserve the whole pool. Fail closed; onboarding owns row
    // creation, no placeholder account is invented here. The stored binding
    // must equal the FRESH gate account BEFORE the pool is computed.
    const bal = firstRow(
      await tx`SELECT creator_id, stripe_connect_account_id FROM studio_creator_balances WHERE creator_id = ${creatorId} FOR UPDATE`,
    );
    if (!bal) {
      throw new BillingError("payout_binding_missing", "受取口座の連携情報が見つかりません。", 409);
    }

    if (!bal.stripe_connect_account_id || bal.stripe_connect_account_id !== acct.connectAccountId) {
      throw new BillingError(
        "payout_binding_mismatch",
        "受取口座の連携が最新の状態と一致しません。再度連携を完了してください。",
        409,
      );
    }

    // v1.1: ONE authoritative snapshot; the complete plan (rewards + signed
    // legs + backing) comes from the pure planner. No second independent
    // all-available scan after gross. F3: the policy minimum applies to
    // adjustedGross BEFORE fees (raw + positive - negative), not raw rewards.
    const snapshot = await loadPlannerSnapshot(tx, creatorId, deps.eligibleAsOf);
    const planned = planPayout({
      ...snapshot,
      minimumUsdMicros: configuredPolicy.minimumUsdMicros === null ? null : BigInt(configuredPolicy.minimumUsdMicros),
    });
    if ("kind" in planned) throw plannerError(planned);
    const plan = planned;
    // v1.2 (review point 1): the plan's EXACT frozen selection is inserted -
    // no second all-available scan. The advisory fences recovery/outcome
    // writers but NOT ticket refund writers (helpers.ts takes no creator
    // advisory), so the selected reward AND ticket rows are locked and
    // eligibility re-verified in the same tx; any concurrent change fails the
    // whole request with the existing pool-reduced code (retry), never a
    // resized plan. Allocation inserts by other requests cannot interleave
    // (they hold this same advisory).
    const selectedIds = plan.selectedRewards.map((r) => r.rewardId);
    const recheck = await tx`SELECT ur.id FROM studio_creator_usage_rewards ur
      JOIN studio_billing_tickets tk ON tk.id = ur.ticket_id
      WHERE ur.id = ANY(${typedArray(selectedIds, 25)}::uuid[]) AND tk.status <> 'refunded'
      FOR UPDATE OF ur, tk`;
    if ((recheck as any[]).length !== selectedIds.length) {
      throw new BillingError("payout_pool_reduced", "返金対象の報酬が含まれています。もう一度お試しください。", 409);
    }

    const payout = firstRow(
      await tx`INSERT INTO studio_creator_payouts
      (creator_id, gross_usd_micros, status, stripe_connect_account_id, idempotency_key, expected_livemode, reservation_seq, period_month_key)
      VALUES (${creatorId}, ${plan.adjustedGrossUsdMicros}, 'pending_commit', ${acct.connectAccountId}, ${"studio-payout:" + randomUUID()}, ${acct.livemode}, ${reservationSeq}, ${deps.periodMonthKey ?? null})
      RETURNING *`,
    );
    if (deps.runItem) {
      // ATOMIC request/run-item binding (HIS finding C), gated by the EXACT
      // LIVE lease (HIS v16.2 finding 3): the bind lands only for the
      // currently fenced worker; a stale worker's request rolls back whole,
      // payout included, before any intent or effect.
      const bound =
        await tx`UPDATE studio_creator_payout_monthly_run_items SET payout_id = ${payout.id}, updated_at = now()
        WHERE month_key = ${deps.runItem.monthKey} AND creator_id = ${deps.runItem.creatorId}
          AND status = 'running' AND lease_token = ${deps.runItem.leaseToken}::uuid
          AND lease_expires_at IS NOT NULL AND lease_expires_at > now()
        RETURNING creator_id`;
      if ((bound as any[]).length !== 1) {
        throw new BillingError("payout_run_lease_lost", "ランのリースが失われました。", 409);
      }
    }

    // Under the creator lock, allocate each planned reward exactly once with
    // its snapshot amount. This is spend accounting, not a repayable balance
    // or refund offset.
    await tx`INSERT INTO studio_creator_payout_allocations (payout_id,reward_id,gross_usd_micros)
      SELECT ${payout.id}, v.reward_id::uuid, v.amt
      FROM (SELECT UNNEST(${typedArray(selectedIds, 25)}::uuid[]) AS reward_id, UNNEST(${typedArray(
        plan.selectedRewards.map((r) => r.amountUsdMicros),
        20,
      )}::bigint[]) AS amt) v`;
    // Frozen signed legs (positive deliver credit; negative withhold deficit)
    // and their exact backing links. Reservations are derived from this row
    // set plus the payout status - no separate reservation store.
    for (const [i, leg] of plan.positiveLegs.entries()) {
      await tx`INSERT INTO studio_creator_payout_adjustment_legs (payout_id, root_payout_id, amount_usd_micros, seq)
        VALUES (${payout.id}, ${leg.rootPayoutId}, ${leg.amountUsdMicros}, ${i})`;
    }

    for (const [i, leg] of plan.negativeLegs.entries()) {
      await tx`INSERT INTO studio_creator_payout_adjustment_legs (payout_id, root_payout_id, amount_usd_micros, seq)
        VALUES (${payout.id}, ${leg.rootPayoutId}, ${-leg.amountUsdMicros}, ${plan.positiveLegs.length + i})`;
      for (const b of leg.backing) {
        await tx`INSERT INTO studio_creator_payout_adjustment_backing (payout_id, root_payout_id, reward_id, offset_usd_micros)
          VALUES (${payout.id}, ${leg.rootPayoutId}, ${b.rewardId}, ${b.offsetUsdMicros})`;
      }
    }

    return { payout: rowToPayout(payout) };
  });
}

/** Owner cancel BEFORE commit only. Once committed, Stripe has no un-send;
 * the reversal lane reconciles. */
export async function cancelCreatorPayout(payoutId: string) {
  await applyProviderResult(payoutId, "failed", {
    failureCode: "canceled_pre_commit",
    failureDetail: "canceled by owner before provider commit",
  });
  return { ok: true as const };
}

interface OutcomeOpts {
  stripeTransferId?: string | null;
  transferAmountMinor?: number | null;
  transferCurrency?: string | null;
  failureCode?: string;
  failureDetail?: string;
  expectedTransferId?: string | null; // recovery binding: must equal stored id
}

/**
 * Monotonic guarded transition in one transaction. Terminal rows absorb
 * contradictory reads unchanged; binding conflicts record detail and keep the
 * current status (never regress, never release). Diagnostics are durable:
 * failure_code is FIRST-WRITE-WINS and details APPEND, so recovery reads can
 * never erase an earlier recorded problem.
 */
async function applyProviderResult(
  payoutId: string,
  next: PayoutStatus,
  opts: OutcomeOpts = {},
): Promise<PayoutStatus> {
  const r = await txPool((tx) => applyProviderResultTx(tx, payoutId, next, opts));
  return r;
}

/** Tx-scoped variant. Lock order: advisory (xact) -> payout row. Callers that
 * already hold the creator's SESSION advisory on their own reserved connection
 * (the commit fence) pass fenced=true - that tx must not grab the xact lock,
 * it would block on our own session lock. */
async function applyProviderResultTx(
  tx: SqlLike,
  payoutId: string,
  next: PayoutStatus,
  opts: OutcomeOpts = {},
  fenced = false,
): Promise<PayoutStatus> {
  const pre = firstRow(await tx`SELECT creator_id FROM studio_creator_payouts WHERE id = ${payoutId}`);
  if (!pre) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  if (!fenced)
    await tx`SELECT pg_advisory_xact_lock(hashtext('studio_creator_payout'), hashtext(${String(pre.creator_id)}))`;
  const row = firstRow(await tx`SELECT * FROM studio_creator_payouts WHERE id = ${payoutId} FOR UPDATE`);
  if (!row) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  const current = row.status as PayoutStatus;
  if (
    opts.expectedTransferId !== undefined &&
    row.stripe_transfer_id &&
    opts.expectedTransferId !== row.stripe_transfer_id
  ) {
    await tx`UPDATE studio_creator_payouts SET
      failure_code = coalesce(failure_code, 'provider_transfer_conflict'),
      failure_detail = left(coalesce(failure_detail || ' | ', '') || ${"conflicting transfer id " + String(opts.expectedTransferId)}, 1000),
      updated_at = now() WHERE id = ${payoutId}`;
    return current; // conflict recorded, status retained
  }

  // Same-state re-application (e.g. recovery re-reads a succeeded row): the
  // status is unchanged but the DIAGNOSTICS must persist - first code wins,
  // details append, nothing is overwritten or invisible.
  if (current === next) {
    if (opts.failureCode || opts.failureDetail) {
      await tx`UPDATE studio_creator_payouts SET
        failure_code = coalesce(failure_code, ${opts.failureCode ?? null}),
        failure_detail = left(coalesce(failure_detail || ' | ', '') || ${opts.failureDetail ?? opts.failureCode ?? ""}, 1000),
        updated_at = now() WHERE id = ${payoutId}`;
    }

    return current;
  }

  // Disallowed regression (stale/contradictory read): absorb the status but
  // record that it happened (first code wins, detail appends).
  if (!ALLOWED_TRANSITIONS[current].includes(next)) {
    await tx`UPDATE studio_creator_payouts SET
      failure_code = coalesce(failure_code, ${opts.failureCode ?? "transition_absorbed"}),
      failure_detail = left(coalesce(failure_detail || ' | ', '') || ${"absorbed status " + next + " on " + current + (opts.failureDetail ? "; " + opts.failureDetail : "")}, 1000),
      updated_at = now()
      WHERE id = ${payoutId}`;
    return current;
  }

  await tx`
    UPDATE studio_creator_payouts SET
      status = ${next},
      stripe_transfer_id = coalesce(${opts.stripeTransferId ?? null}, stripe_transfer_id),
      transfer_amount_minor = coalesce(${opts.transferAmountMinor ?? null}, transfer_amount_minor),
      transfer_currency = coalesce(${opts.transferCurrency ?? null}, transfer_currency),
      failure_code = coalesce(failure_code, ${opts.failureCode ?? null}),
      failure_detail = CASE WHEN ${opts.failureDetail ?? null}::text IS NULL THEN failure_detail
                            ELSE left(coalesce(failure_detail || ' | ', '') || ${opts.failureDetail ?? ""}, 1000) END,
      updated_at = now()
    WHERE id = ${payoutId}`;
  // v1.1 settlement journal, same guarded tx: canonical success settles the
  // frozen plan (dust to its own root, legs as -j to their roots); a full
  // reversal after success writes the exact inverse. All other transitions
  // (failure pre-success, cancel, unknown) settle nothing.
  if (next === "succeeded" && current !== "succeeded") {
    await settlePayoutJournalTx(tx, payoutId, String(pre.creator_id));
  } else if (current === "succeeded" && next === "reversed") {
    await reversePayoutJournalTx(tx, payoutId, String(pre.creator_id));
  }

  // Monthly fee lifecycle (HIS v16 review point 7): the reserved claim
  // settles ONLY with canonical success and releases ONLY on definitive
  // failure or full reversal. unknown/processing keep the reservation -
  // existence never means collected - and a released month is claimable
  // again. The payout row carries the pinned month (beginCommitTx), so the
  // hook survives retries/replays without re-deriving anything.
  const feeMonth = row.monthly_fee_month_key ? String(row.monthly_fee_month_key) : null;
  if (feeMonth) {
    // Exact (creator, month, payout_id) identity (HIS finding B).
    if (next === "succeeded") await settleMonthlyFee(tx, String(pre.creator_id), feeMonth, payoutId);
    else if (next === "failed" || next === "reversed")
      await releaseMonthlyFee(tx, String(pre.creator_id), feeMonth, payoutId);
  }

  return next;
}

/** Diagnostic only. No payout/balance changes, no debt or future offset. */
export async function reconcileCreatorRefundObligations(creatorId: string): Promise<{ flagged: number }> {
  const rows = await (pgSql as unknown as SqlLike)`INSERT INTO studio_creator_payout_refund_diagnostics
    (payout_id,reward_id,creator_id,gross_usd_micros)
    SELECT p.id,ur.id,ur.creator_id,a.gross_usd_micros
    FROM studio_creator_payout_allocations a
    JOIN studio_creator_payouts p ON p.id=a.payout_id
    JOIN studio_creator_usage_rewards ur ON ur.id=a.reward_id
    JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
    WHERE ur.creator_id=${creatorId} AND tk.status='refunded'
      AND p.status IN ('processing','unknown','succeeded')
    ON CONFLICT (payout_id,reward_id) DO NOTHING RETURNING payout_id`;
  return { flagged: rows.length };
}

interface CommittedPayout {
  id: string;
  creatorId: string;
  stripeConnectAccountId: string;
  idempotencyKey: string;
  transferAmountMinor: number;
  transferCurrency: string;
}

/** Tx-scoped durable pre-call intent: transition + full admin authority trail
 * in ONE tx. Global lock order: creator balance row -> payout row. The caller
 * holds the session advisory, so no refund reconciliation can interleave. */
async function beginCommitTx(
  tx: SqlLike,
  payoutId: string,
  adminUserId: string,
  destination: { currency: string; amountMinor: number } | null,
  verifiedFee: VerifiedCreatorSendingFee | null,
  routeContext: VerifiedPayoutRouteContext | null,
): Promise<CommittedPayout> {
  const pre = firstRow(await tx`SELECT creator_id FROM studio_creator_payouts WHERE id = ${payoutId}`);
  if (!pre) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  // Creator lock FIRST (also serializes against requestCreatorPayout).
  await tx`SELECT creator_id FROM studio_creator_balances WHERE creator_id = ${pre.creator_id} FOR UPDATE`;
  const row = firstRow(await tx`SELECT * FROM studio_creator_payouts WHERE id = ${payoutId} FOR UPDATE`);
  if (!row) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  // Only this payout's reserved unpaid rewards can invalidate its commit.
  // A refund of a DIFFERENT, already paid payout never consumes this pool.
  // ADMISSION FENCE (v1.2 review point 3, v1.3 review points 1-2): lock
  // EVERY selected ticket FOR UPDATE in deterministic id order (aggregates
  // cannot take row locks in PostgreSQL, and a status-filtered WHERE would
  // lock only already-refunded rows, never the eligible backing tickets),
  // then inspect statuses in the app. The guaranteed window is admission
  // check -> this tx's COMMIT (the durable processing transition): the local
  // refund writer (tk FOR NO KEY UPDATE, taken before its billing-user lock)
  // cannot commit a refund on any selected ticket inside that window. After
  // processing is durable a refund MAY legally arrive while the provider
  // call is in flight - the plan is intentionally frozen at processing and
  // the signed model accounts for the outcome. Row locks are NOT held
  // through the provider call. Lock order is coherent (request: advisory ->
  // balances -> tickets; commit: advisory -> balances -> payout -> tickets;
  // refund: tickets -> billing user, a different lock object), so no cycle
  // exists and the refund writer needs NO change.
  const admissionTickets = (await tx`SELECT tk.id, tk.status
    FROM studio_creator_payout_allocations a
    JOIN studio_creator_usage_rewards ur ON ur.id=a.reward_id
    JOIN studio_billing_tickets tk ON tk.id=ur.ticket_id
    WHERE a.payout_id=${payoutId}
    ORDER BY tk.id
    FOR UPDATE OF tk`) as any[];
  if (admissionTickets.some((t) => String(t.status) === "refunded")) {
    throw new BillingError(
      "payout_pool_reduced",
      "返金対象の報酬が含まれています。この出金をキャンセルしてください。",
      409,
    );
  }

  // v1.1 commit admission (section 5): revalidate the frozen adjustment plan
  // against fresh root state. This tx runs under the caller's session advisory
  // (the commit fence), so recovery cannot interleave. The pool-reduced guard
  // above covers refunded reward allocations only; it does NOT cover residual
  // credit reversal or deficit disappearance. Never shrink a stale plan:
  // typed failure, cancel/requote through the existing pending -> failed path.
  if (row.status === "pending_commit") {
    const frozenSelection =
      (await tx`SELECT reward_id, gross_usd_micros::bigint AS amt FROM studio_creator_payout_allocations WHERE payout_id = ${payoutId}`) as any[];
    const frozenLegs =
      (await tx`SELECT root_payout_id, amount_usd_micros::bigint AS amt FROM studio_creator_payout_adjustment_legs WHERE payout_id = ${payoutId}`) as any[];
    const frozenBacking =
      (await tx`SELECT root_payout_id, reward_id, offset_usd_micros::bigint AS amt FROM studio_creator_payout_adjustment_backing WHERE payout_id = ${payoutId}`) as any[];
    // Priority (review point 2): this pending plan revalidates against the
    // world minus itself, with ALL in-flight reservations and every
    // EARLIER-sequenced pending plan consuming capacity first. The cutoff is
    // this plan's own durable reservation sequence (assigned under the
    // creator fence at request time); legacy NULL-seq rows always rank
    // earlier.
    const roots = await loadRootStates(
      tx,
      String(pre.creator_id),
      payoutId,
      row.reservation_seq == null ? null : { reservationSeq: BigInt(row.reservation_seq), payoutId },
    );
    // Immutable allocation history for the frozen selection (review point 3:
    // a root whose demand appeared only after reservation is not named by the
    // frozen backing, so history must come from the DB).
    const histRows = (await tx`SELECT reward_id, array_agg(DISTINCT payout_id) AS roots
      FROM studio_creator_payout_allocations
      WHERE reward_id = ANY(${typedArray(
        frozenSelection.map((r) => String(r.reward_id)),
        25,
      )}::uuid[]) GROUP BY reward_id`) as any[];
    const hist = new Map<string, string[]>(
      histRows.map((r) => [String(r.reward_id), (r.roots as any[]).map(String)] as const),
    );
    const stale = validateFrozenPlan(
      roots,
      {
        selection: frozenSelection.map((r) => ({ rewardId: String(r.reward_id), amountUsdMicros: BigInt(r.amt) })),
        legs: frozenLegs.map((r) => ({ rootPayoutId: String(r.root_payout_id), amountUsdMicros: BigInt(r.amt) })),
        backing: frozenBacking.map((r) => ({
          rootPayoutId: String(r.root_payout_id),
          rewardId: String(r.reward_id),
          offsetUsdMicros: BigInt(r.amt),
        })),
        adjustedGrossUsdMicros: BigInt(row.gross_usd_micros),
      },
      (rewardId) => hist.get(rewardId) ?? [],
    );
    if (stale) {
      throw new BillingError(
        "payout_stale_adjustment_plan",
        "調整プランが失効しました。この出金をキャンセルして再見積もりしてください。",
        409,
      );
    }
  }

  let breakdown: ReturnType<typeof creatorPayoutBreakdown> | null = null;
  let amountMinor: number;
  let currency: string;
  if (row.status === "pending_commit") {
    if (!verifiedFee || !routeContext)
      throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
    // F3+R3: the quote must be bound to THIS exact account and to the EXACT
    // freshly-built route fingerprint - not merely to an amount.
    if (
      verifiedFee.connectAccountId !== String(row.stripe_connect_account_id) ||
      verifiedFee.connectAccountId !== routeContext.connectAccountId
    ) {
      throw new BillingError("payout_fee_unverifiable", "送金手数料の口座 binding が一致しません。", 503);
    }

    if (verifiedFee.transferRoute !== routeContext.fingerprint) {
      throw new BillingError("payout_fee_unverifiable", "送金手数料のルート binding が一致しません。", 503);
    }

    breakdown = creatorPayoutBreakdown(payoutId, Number(row.gross_usd_micros), verifiedFee);
    // A null destination is server-computed (the month-end automatic run,
    // creator-payout-month-end.ts): the internal breakdown IS the amount, no
    // client-supplied value is trusted.
    const dest = destination ?? { currency: "USD", amountMinor: breakdown.transferAmountMinor };
    if (dest.currency.toUpperCase() !== "USD" || dest.amountMinor !== breakdown.transferAmountMinor) {
      throw new BillingError("payout_net_amount_mismatch", "送金額と手数料内訳が一致しません。", 409);
    }

    amountMinor = breakdown.transferAmountMinor;
    currency = "USD";
    // Atomic monthly-fee claim (creator-payout-monthly-fee.ts): inside THIS
    // transaction, after the admission fence and the frozen-plan
    // revalidation, before the fee write. A lost claim means another payout
    // already charged this creator's month since the quote - abort for
    // re-quote; the fee is never silently changed, dropped or duplicated.
    if (verifiedFee && verifiedFee.monthlyUsdMicros != null && verifiedFee.monthlyMonthKey) {
      const claimed = await claimMonthlyFee(
        tx,
        String(row.creator_id),
        verifiedFee.monthlyMonthKey,
        payoutId,
        verifiedFee.monthlyUsdMicros,
      );
      if (!claimed)
        throw new BillingError(
          "payout_monthly_fee_conflict",
          "今月の月額手数料はすでに計上されています。手数料を再確認してください。",
          409,
        );
    }
  } else if (
    row.status === "unknown" &&
    row.stripe_transfer_id === null &&
    Date.now() - new Date(row.created_at).getTime() <= REPLAY_WINDOW_MS
  ) {
    // Bounded same-key replay: the ORIGINAL recorded parameters ONLY. The
    // idempotency key dedupes the original attempt; sending different
    // parameters under it would be a different payment. Caller input ignored.
    if (!Number.isSafeInteger(row.transfer_amount_minor) || row.transfer_amount_minor <= 0 || !row.transfer_currency) {
      throw new BillingError("payout_state_conflict", "再送できる送金条件が記録されていません。", 409);
    }

    // Baseline fee guard is unconditional for ALL replays (v1.3 review
    // point 4: the pre-fee legacy era does not exist - the baseline already
    // required fee/net/reference/collection). transfer_route is ADDITIVE on
    // top, persisted by every commit of this code; a NULL route row cannot
    // exist under the canonical deployment (live table read 04:31:57:
    // 0 rows total) and the migration's inline guard fails closed if that
    // ever changes.
    if (
      row.sending_fee_usd_micros == null ||
      row.net_usd_micros == null ||
      !row.fee_reference ||
      !["platform_withheld", "provider_deducted"].includes(row.fee_collection) ||
      !row.transfer_route
    ) {
      throw new BillingError("payout_fee_unverifiable", "保存済み手数料内訳を確認できません。", 503);
    }

    // The snapshot the outer lane matched against the executing transport
    // must be THIS row's snapshot, re-derived under the row lock - the row
    // is the authority, not the pre-lock hint.
    const storedTx = parseStoredRouteSnapshot(row.transfer_route);
    if (!storedTx || !routeContext || storedTx.fingerprint !== routeContext.fingerprint) {
      throw new BillingError("payout_fee_unverifiable", "保存済み送金ルートを確認できません。", 503);
    }

    // Snapshot-vs-money-row consistency (HIS R3 review point 4): the recorded
    // route must describe THIS locked row's binding facts before any provider
    // write replays them.
    if (
      storedTx.connectAccountId !== String(row.stripe_connect_account_id) ||
      storedTx.currency !== String(row.transfer_currency ?? "").toUpperCase() ||
      storedTx.livemode !== row.expected_livemode ||
      (row.destination_country !== null && String(row.destination_country) !== storedTx.destinationCountry)
    ) {
      throw new BillingError("payout_fee_unverifiable", "保存済み送金ルートと出金記録が一致しません。", 503);
    }

    amountMinor = row.transfer_amount_minor;
    currency = row.transfer_currency;
  } else {
    throw new BillingError("payout_state_conflict", "この出金はすでに送信されています。", 409);
  }

  await tx`
    UPDATE studio_creator_payouts SET
      status = 'processing', committed_by = ${adminUserId}, committed_at = now(),
      transfer_amount_minor = ${amountMinor}, transfer_currency = ${currency},
      sending_fee_usd_micros = coalesce(sending_fee_usd_micros, ${breakdown?.sendingFeeUsdMicros ?? null}),
      net_usd_micros = coalesce(net_usd_micros, ${breakdown?.netUsdMicros ?? null}),
      residual_usd_micros = coalesce(residual_usd_micros, ${breakdown?.residualUsdMicros ?? null}),
      fee_collection = coalesce(fee_collection, ${breakdown?.feeCollection ?? null}),
      fee_reference = coalesce(fee_reference, ${breakdown?.feeReference ?? null}),
      fee_quote_expires_at = coalesce(fee_quote_expires_at, ${breakdown ? new Date(breakdown.feeQuoteExpiresAt) : null}),
      monthly_fee_usd_micros = coalesce(monthly_fee_usd_micros, ${verifiedFee?.monthlyUsdMicros ?? null}),
      monthly_fee_month_key = coalesce(monthly_fee_month_key, ${verifiedFee?.monthlyMonthKey ?? null}),
      transfer_route = coalesce(transfer_route, ${routeContext ? serializeRouteSnapshot(routeContext) : null}),
      destination_country = coalesce(destination_country, ${routeContext?.destinationCountry ?? null}),
      updated_at = now()
    WHERE id = ${payoutId}`;
  return {
    id: payoutId,
    creatorId: String(row.creator_id),
    stripeConnectAccountId: String(row.stripe_connect_account_id),
    idempotencyKey: String(row.idempotency_key),
    transferAmountMinor: amountMinor,
    transferCurrency: currency,
  };
}

interface BindingFacts {
  stripeTransferId?: string | null;
  stripeConnectAccountId: string | null;
  transferAmountMinor: number | null;
  transferCurrency: string | null;
}

/** Canonical binding: trust a provider transfer only when every recorded fact matches. */
function bindingProblem(view: TransferView, row: BindingFacts, expectedLivemode: boolean): string | null {
  if (view.livemode === null) return "missing_livemode";
  if (view.livemode !== expectedLivemode) return "livemode_mismatch";
  if (view.id === null) return "missing_transfer_id";
  if (row.stripeTransferId && view.id !== row.stripeTransferId) return "transfer_id_mismatch";
  if (view.destinationAccount === null) return "missing_destination";
  if (view.destinationAccount !== row.stripeConnectAccountId) return "destination_mismatch";
  if (view.amountMinor === null) return "missing_amount";
  if (view.amountMinor !== row.transferAmountMinor) return "amount_mismatch";
  if (view.currency === null) return "missing_currency";
  if (view.currency !== row.transferCurrency) return "currency_mismatch";
  return null;
}

/**
 * OWNER COMMIT - the only path that sends money. Effects-gated at the route.
 * The admin confirms the exact USD transfer amount derived from a verified
 * sending-fee breakdown, recorded BEFORE the provider call. No FX. Runs on its OWN
 * single-connection client (bounded dispatcher), never a pool reservation.
 */
interface TransferLaneDeps {
  transferClient?: TransferClient;
  expectedLivemode?: boolean;
  accountGate?: CreatorPayoutAccountGate;
}

// Canonical admission is a MANDATORY production contract on every lane that
// reads or writes money state (HIS v16.3): effects-enabled (sync) + fresh
// suspension check (async). No caller may omit them; a missing guard is a
// hard configuration refusal, never a skipped check.
interface LaneAdmissionDeps {
  requireEffects: () => void;
  rejectSuspended: (creatorId: string) => Promise<unknown>;
}

const requireAdmission = (deps: LaneAdmissionDeps): void => {
  if (typeof deps.requireEffects !== "function" || typeof deps.rejectSuspended !== "function") {
    throw new BillingError("payout_lane_not_configured", "出金レーンはまだ有効化されていません。", 503);
  }
};

const requireLane = (
  deps: TransferLaneDeps,
): { transferClient: TransferClient; expectedLivemode: boolean; accountGate: CreatorPayoutAccountGate } => {
  if (
    !deps.transferClient ||
    typeof deps.expectedLivemode !== "boolean" ||
    !deps.accountGate ||
    typeof deps.transferClient.bindExecution !== "function"
  ) {
    throw new BillingError("payout_lane_not_configured", "出金レーンはまだ有効化されていません。", 503);
  }

  return {
    transferClient: deps.transferClient,
    expectedLivemode: deps.expectedLivemode,
    accountGate: deps.accountGate,
  };
};

export async function commitCreatorPayout(
  payoutId: string,
  adminUserId: string,
  destination: { currency: string; amountMinor: number } | null,
  deps: TransferLaneDeps & LaneAdmissionDeps & { sendingFeeGate?: CreatorSendingFeeGate; feeMonthKey?: string },
) {
  const lane = requireLane(deps);
  const pre = firstRow(
    await (pgSql as unknown as SqlLike)`SELECT creator_id, stripe_connect_account_id, status, gross_usd_micros, transfer_route, stripe_transfer_id, period_month_key FROM studio_creator_payouts WHERE id = ${payoutId}`,
  );
  if (!pre) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  const creatorId = String(pre.creator_id);
  // Canonical admission, FRESH inside the commit lane (HIS v16.2 finding
  // 4): the edge routes gate too, but the lane itself re-checks effects and
  // suspension before the pre-call intent and again before provider
  // dispatch - the batch runner inherits exactly the same admission.
  requireAdmission(deps);
  deps.requireEffects();
  await deps.rejectSuspended(creatorId);
  // Unforgeable period context (HIS v16 review point 5): under the owner's
  // month_end cadence only payouts carrying the runner-written durable
  // period_month_key may commit - the legacy manual request/commit lanes
  // cannot mint or bypass the period. The pinned fee month is that stored
  // context (immutable across retries/replays/manual recovery); a caller
  // hint must MATCH it, never choose it.
  const periodPolicy = await requireConfiguredPayoutPolicy();
  if (periodPolicy.schedule === "month_end" && pre.status === "pending_commit" && !pre.period_month_key) {
    throw new BillingError("payout_period_required", "月末一括処理の出金ではありません。", 409);
  }

  if (deps.feeMonthKey && pre.period_month_key && deps.feeMonthKey !== String(pre.period_month_key)) {
    throw new BillingError("payout_period_mismatch", "出金期間が一致しません。", 409);
  }

  const pinnedFeeMonthKey = deps.feeMonthKey ?? (pre.period_month_key ? String(pre.period_month_key) : undefined);
  await acquireCommitSlot();
  // ONE dedicated single-connection client for the whole commit: it carries
  // the session advisory AND both phase transactions, and its onclose hook
  // (supported driver option) flips reservedDead IN THE SAME TASK that nulls
  // the socket. Every statement issuance after an external await checks the
  // flag synchronously first, so a statement can never be issued onto an
  // already-closed socket - the exact 3.4.x crash vector. A kill not yet
  // delivered has not nulled the socket: the write flushes normally and any
  // failure rejects in-promise. Because the advisory is session-scoped and
  // only this connection (or its death) can release it, ALIVE == FENCED.
  let reservedDead = false;
  let providerCalled = false;
  let lanePid = 0; // session identity for the durable fence_lost record
  // Death signal as a callback set: NO shared rejecting promise exists, so no
  // orphan rejection can ever be left unhandled; each racer settles manually.
  const deathCbs = new Set<() => void>();
  const deathSignal = () => {
    for (const cb of [...deathCbs]) cb();
    deathCbs.clear();
  };
  const laneDeath = {
    race: <R>(q: Promise<R>): Promise<R> =>
      new Promise<R>((resolve, reject) => {
        const lost = () =>
          reject(new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503));
        if (reservedDead) {
          q.then(
            () => {},
            () => {},
          );
          return lost();
        }

        deathCbs.add(lost);
        q.then(
          (v) => {
            deathCbs.delete(lost);
            resolve(v);
          },
          (e) => {
            deathCbs.delete(lost);
            reject(e);
          },
        );
      }),
  };
  const laneSql = postgres(process.env.DATABASE_URL!, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 15,
    onclose: () => {
      reservedDead = true;
      deathSignal();
    },
  });
  const alive = () => !reservedDead;
  // EVERY direct lane statement goes through laneQ: flag gate + death race.
  const laneQ = ((strings: TemplateStringsArray, ...vals: unknown[]) => {
    if (!alive()) throw new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
    return laneDeath.race((laneSql as any)(strings, ...vals));
  }) as unknown as SqlLike;
  const reserved = laneQ;
  // FENCE CLAIM, scoped: this commit's session advisory is bound to THIS one
  // connection's lifetime. onclose is the driver's connection-bound proof of
  // session end; no other path releases the advisory. Not a global claim.
  const fenceHeld = async (): Promise<boolean> => !reservedDead;
  try {
    const pr = firstRow(await reserved`select pg_backend_pid() as pid`);
    lanePid = Number(pr?.pid ?? 0);
    await reserved`select pg_advisory_lock(hashtext('studio_creator_payout'), hashtext(${creatorId}))`;
    // R3 v2: bind the executing transport FIRST - one resolved SDK client for
    // the platform-identity read, the account-gate evidence, the provider
    // create below and any retrieve. The descriptor IS the executing
    // transport's identity, not a separate read that could observe a rotated
    // key (HIS R3 review points 2-3).
    const bound = await lane.transferClient.bindExecution(lane.expectedLivemode);
    const descriptor = bound.descriptor;
    // Fresh provider account status under the fence, before any row lock,
    // read through the SAME bound credential as the executing transport.
    const acct = await lane.accountGate.getStatus(creatorId, { accounts: bound.accounts, fetchV2: bound.fetchV2 });
    if (!acct.payoutsReady || !acct.connectAccountId) {
      throw new BillingError("payout_account_not_ready", "受取口座の登録が完了していません。", 409);
    }

    if (acct.connectAccountId !== pre.stripe_connect_account_id) {
      throw new BillingError(
        "payout_account_changed",
        "受取口座が変更されました。この出金をキャンセルして再申請してください。",
        409,
      );
    }

    // EXACT boolean match: a null/unknown provider mode fails closed, never
    // skipped (conditional typeof checks let null through - HIS 95d0).
    if (acct.livemode !== lane.expectedLivemode) {
      throw new BillingError("payout_livemode_conflict", "口座モードが一致しません。", 409);
    }

    let routeContext: VerifiedPayoutRouteContext | null = null;
    let verifiedFee: VerifiedCreatorSendingFee | null = null;
    if (pre.status === "pending_commit") {
      // FRESH lane: FRESH gate country + the executing client's provider
      // platform identity, validated into the derived-fingerprint context.
      // Nothing inferred; an unproven component fails closed BEFORE the quote.
      if (!acct.country) {
        throw new BillingError("payout_route_unverifiable", "送金ルートを確認できません。", 503);
      }

      routeContext = makeVerifiedPayoutRouteContext({
        platformAccountId: descriptor.platformAccountId,
        platformCountry: descriptor.platformCountry,
        connectAccountId: acct.connectAccountId,
        destinationCountry: acct.country,
        currency: "USD",
        livemode: lane.expectedLivemode,
      });
      if (!routeContext) {
        throw new BillingError("payout_route_unverifiable", "送金ルートを確認できません。", 503);
      }

      if (!deps.sendingFeeGate) throw new BillingError("payout_fee_unverifiable", "送金手数料を確認できません。", 503);
      verifiedFee = await deps.sendingFeeGate.getVerifiedFee(
        payoutId,
        Number(pre.gross_usd_micros),
        routeContext,
        pinnedFeeMonthKey,
      );
    } else if (pre.status === "unknown" && !pre.stripe_transfer_id) {
      // REPLAY lane (HIS R3 review point 3): recover the ORIGINAL recorded
      // route snapshot and require the executing lane's transport identity to
      // MATCH it - the fingerprint is re-derived from the executing
      // descriptor + the recorded destination facts. No fresh quote, no
      // route overwrite; recorded amount/account/currency/key only.
      const stored = parseStoredRouteSnapshot(pre.transfer_route);
      if (!stored) {
        throw new BillingError("payout_fee_unverifiable", "保存済み送金ルートを確認できません。", 503);
      }

      const executing = makeVerifiedPayoutRouteContext({
        platformAccountId: descriptor.platformAccountId,
        platformCountry: descriptor.platformCountry,
        connectAccountId: stored.connectAccountId,
        destinationCountry: stored.destinationCountry,
        currency: stored.currency,
        livemode: lane.expectedLivemode,
      });
      if (!executing || executing.fingerprint !== stored.fingerprint) {
        throw new BillingError(
          "payout_route_unverifiable",
          "実行中の送金ルートが記録と一致しません。Stripeダッシュボードで確認してください。",
          503,
        );
      }

      routeContext = stored;
    }

    // Verify the fence before phase 1 (abort - nothing sent).
    if (!(await fenceHeld())) {
      throw new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
    }

    // Phase 1: durable pre-call audit, committed BEFORE the provider call, ON
    // this same reservation.
    const payout = await txReserved(
      reserved,
      (tx) => beginCommitTx(tx, payoutId, adminUserId, destination, verifiedFee, routeContext),
      alive,
      laneDeath,
    );
    // beginCommitTx returns the RECORDED parameters: identical to the admin's
    // input on a fresh commit, the original attempt's values on an in-window
    // replay. Fresh caller input never reaches the provider directly.
    // Final fence check before money can move: phase 1 committed above, and a
    // kill could have landed during it.
    if (reservedDead) {
      throw new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
    }

    // Fresh admission immediately before provider dispatch (finding 4).
    deps.requireEffects();
    await deps.rejectSuspended(creatorId);
    // After ALL admission awaits, immediately before the provider call
    // (HIS v16.3/v16.4): the async suspension check above could have
    // suspended while the lane session died or effects were turned off
    // mid-commit. The final guard is PURELY SYNCHRONOUS - no await between
    // it and dispatch: the sync effects re-check and the reservedDead flag
    // (flipped in the SAME task that kills the session, so it cannot be
    // stale at this point in the microtask queue). No dispatch after fence
    // loss.
    deps.requireEffects();
    if (reservedDead) {
      throw new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
    }

    providerCalled = true; // from here on, an unfenced error means money MAY have moved
    const created = await bound.createTransfer({
      amountMinor: payout.transferAmountMinor,
      currency: payout.transferCurrency,
      destinationAccount: payout.stripeConnectAccountId!,
      idempotencyKey: payout.idempotencyKey,
      metadata: { payout_id: payoutId, creator_id: payout.creatorId },
    });
    // The provider call may have moved money. If the fence died DURING the
    // call, the outcome is recorded as an unfenced durable obligation - never
    // silently trusted, never dropped.
    if (!(await fenceHeld())) {
      const status = await applyProviderResult(payoutId, "unknown", {
        stripeTransferId: created.id ?? null,
        failureCode: "fence_lost",
        failureDetail: `lane session pid ${lanePid} dropped during the provider call; outcome recorded unfenced`,
      });
      return { ok: false as const, error: "payout_outcome_unknown", detail: "fence_lost", status };
    }

    // Binding before outcome: the create response must echo OUR facts.
    const problem = bindingProblem(created, payout, lane.expectedLivemode);
    if (problem !== null) {
      const status = await txReserved(
        reserved,
        (tx) =>
          applyProviderResultTx(
            tx,
            payoutId,
            "unknown",
            { stripeTransferId: created.id, failureCode: `create_binding_${problem}` },
            true,
          ),
        alive,
        laneDeath,
      );
      return { ok: false as const, error: "payout_outcome_unknown", detail: `create_binding_${problem}`, status };
    }

    // A create echo carrying reversal data is never an automatic success.
    if (created.hasUnparseableReversal || created.reversed || (created.amountReversedMinor ?? 0) > 0) {
      const status = await txReserved(
        reserved,
        (tx) =>
          applyProviderResultTx(
            tx,
            payoutId,
            "unknown",
            { stripeTransferId: created.id, failureCode: "create_reversal_conflict" },
            true,
          ),
        alive,
        laneDeath,
      );
      return { ok: false as const, error: "payout_outcome_unknown", detail: "create_reversal_conflict", status };
    }

    const status = await txReserved(
      reserved,
      (tx) =>
        applyProviderResultTx(
          tx,
          payoutId,
          "succeeded",
          {
            stripeTransferId: created.id,
            transferAmountMinor: created.amountMinor,
            transferCurrency: created.currency,
          },
          true,
        ),
      alive,
      laneDeath,
    );
    return { ok: true as const, status };
  } catch (e) {
    // Lane refusals (gate, solvency, state conflict, replay rules) are
    // deliberate: rethrow untouched, never convert to provider outcomes.
    // payout_fence_lost is NOT passthrough: after the provider call it must
    // fall through to record the durable unfenced obligation below.
    if (e instanceof BillingError && e.code !== "payout_fence_lost") throw e;
    // Every provider error (incl. balance_insufficient: a retryable shortfall,
    // NEVER a failure) leaves the outcome unknown; reservation retained. If the
    // fence also died, say so on the record.
    // A payout_fence_lost error IS the death proof even while the onclose flag still lags.
    const held = (await fenceHeld()) && !(e instanceof BillingError && e.code === "payout_fence_lost");
    const detail = e instanceof Error ? e.message : "unknown";
    if (!held) {
      if (!providerCalled) {
        // Fence died before the provider call: nothing was sent, the dead
        // backend rolled phase 1 back - the reservation stays pending_commit.
        throw new BillingError("payout_fence_lost", "送金フェンスが失われました。再試行してください。", 503);
      }

      const status = await applyProviderResult(payoutId, "unknown", {
        failureCode: "fence_lost",
        failureDetail: (`fence lost (lane session pid ${lanePid}); provider error: ` + detail).slice(0, 500),
      });
      return { ok: false as const, error: "payout_outcome_unknown", detail: "fence_lost", status };
    }

    try {
      const status = await txReserved(
        reserved,
        (tx) =>
          applyProviderResultTx(
            tx,
            payoutId,
            "unknown",
            { failureCode: "provider_error", failureDetail: detail.slice(0, 500) },
            true,
          ),
        alive,
        laneDeath,
      );
      return { ok: false as const, error: "payout_outcome_unknown", detail, status };
    } catch (e2) {
      if (!(e2 instanceof BillingError && e2.code === "payout_fence_lost")) throw e2;
      // Lane died while recording: durable unfenced record via the main pool.
      const status = providerCalled
        ? await applyProviderResult(payoutId, "unknown", {
            failureCode: "fence_lost",
            failureDetail: (`fence lost (lane session pid ${lanePid}) while recording provider error: ` + detail).slice(
              0,
              500,
            ),
          })
        : null;
      if (status === null) throw e2;
      return { ok: false as const, error: "payout_outcome_unknown", detail: "fence_lost", status };
    }
  } finally {
    if (!reservedDead) {
      try {
        await reserved`select pg_advisory_unlock(hashtext('studio_creator_payout'), hashtext(${creatorId}))`;
      } catch {
        /* connection died racing this statement; flag covers the rest */
      }
    }

    // No shared-pool handle is ever returned: the dedicated client is ended
    // whole. A killed connection can make a graceful end() wait forever
    // (reconnect backoff), so the close is BOUNDED via the supported timeout
    // option - immediate destroy for a known-dead lane. Repeated faults
    // therefore cannot exhaust the main pool, strand slots, or stall commits.
    try {
      await laneSql.end({ timeout: reservedDead ? 0 : 5 });
    } catch {
      /* already gone */
    }

    releaseCommitSlot();
  }
}

/** Recovery/reconciliation for processing/unknown rows. Canonically bound evidence only. */
export async function recoverCreatorPayout(payoutId: string, deps: TransferLaneDeps & LaneAdmissionDeps) {
  const lane = requireLane(deps);
  requireAdmission(deps);
  const payout = rowToPayout(
    firstRow(await (pgSql as unknown as SqlLike)`SELECT * FROM studio_creator_payouts WHERE id = ${payoutId}`),
  );
  if (!payout) throw new BillingError("payout_not_found", "出金が見つかりません。", 404);
  // Fresh canonical admission before ANY provider read or status write
  // (HIS v16.3): recovery writes durable money-state outcomes, so it is
  // held to the same effects/suspension contract as commit.
  deps.requireEffects();
  await deps.rejectSuspended(String(payout.creatorId));
  // succeeded rows stay recoverable: a transfer can be reversed AFTER success,
  // and only a fresh canonically-bound retrieve observes it (succeeded->reversed
  // is an allowed transition). Terminal failed/canceled/reversed absorb.
  if (payout.status !== "processing" && payout.status !== "unknown" && payout.status !== "succeeded") {
    return { ok: true as const, status: payout.status };
  }

  if (!payout.stripeTransferId) {
    // No transfer id: the create may never have reached Stripe. Replay with the
    // SAME idempotency key is safe only inside the documented 24h window.
    if (Date.now() - payout.createdAt.getTime() > REPLAY_WINDOW_MS) {
      throw new BillingError(
        "payout_replay_window_expired",
        "再送可能期間を過ぎています。Stripeダッシュボードで確認してください。",
        409,
      );
    }

    throw new BillingError("payout_needs_admin_recommit", "管理者の再コミットが必要です。", 409);
  }

  let view: TransferView;
  try {
    const bound = await lane.transferClient.bindExecution(lane.expectedLivemode);
    // Route-identity guard (HIS R3 scope note): canonical recovery re-reads
    // money state through the SAME route identity that committed it. A
    // mismatch refuses recovery BEFORE any status write - it never regresses
    // an already-successful money outcome for unknown diagnostic evidence.
    // Rows with no recorded snapshot (pre-R3) proceed on baseline binding.
    const storedRoute = parseStoredRouteSnapshot(payout.transferRoute);
    if (payout.transferRoute != null && payout.transferRoute !== "" && !storedRoute) {
      // Recorded but UNREADABLE route evidence (malformed/wrong version):
      // refuse recovery WITHOUT any status write - never silently treated as
      // a pre-R3 absent route (HIS R3 review point 3).
      throw new BillingError("payout_route_unverifiable", "保存済み送金ルートを確認できません。", 503);
    }

    if (storedRoute) {
      const executing = makeVerifiedPayoutRouteContext({
        platformAccountId: bound.descriptor.platformAccountId,
        platformCountry: bound.descriptor.platformCountry,
        connectAccountId: storedRoute.connectAccountId,
        destinationCountry: storedRoute.destinationCountry,
        currency: storedRoute.currency,
        livemode: lane.expectedLivemode,
      });
      if (!executing || executing.fingerprint !== storedRoute.fingerprint) {
        throw new BillingError(
          "payout_route_unverifiable",
          "実行中の送金ルートが記録と一致しません。Stripeダッシュボードで確認してください。",
          503,
        );
      }
    }

    view = await bound.retrieveTransfer(payout.stripeTransferId);
  } catch (e) {
    throw new BillingError(
      "payout_recovery_unavailable",
      "Stripeの状態を確認できません。後で再試行してください。",
      503,
    );
  }

  const problem = bindingProblem(view, payout, lane.expectedLivemode);
  if (problem !== null) {
    const status = await applyProviderResult(payoutId, payout.status, {
      expectedTransferId: view.id,
      failureCode: `recovery_binding_${problem}`,
      failureDetail: `recovery binding: ${problem}`,
    });
    return { ok: true as const, status, detail: `recovery_binding_${problem}` };
  }

  if (view.hasUnparseableReversal) {
    const status = await applyProviderResult(payoutId, "unknown", {
      failureCode: "reversal_unparseable",
      failureDetail: "reversal data unverifiable (pagination/canonical mismatch)",
    });
    return { ok: true as const, status, detail: "reversal_unparseable" };
  }

  // Canonical total: provider's amount_reversed wins, verified against the
  // complete bound list by the parser. A partial reversal can sit under
  // reversed=false, so the flag alone never decides.
  const effectiveReversed = view.amountReversedMinor ?? view.reversedMinor;
  if (view.reversed && effectiveReversed === view.amountMinor) {
    const status = await applyProviderResult(payoutId, "reversed", {
      failureCode: "transfer_reversed",
      failureDetail: "full reversal, canonically bound",
    });
    return { ok: true as const, status };
  }

  if (view.reversed || effectiveReversed > 0) {
    // Partial reversal: money states diverge - conflict, FULL pool reduction
    // retained, manual reconciliation.
    const status = await applyProviderResult(payoutId, "unknown", {
      failureCode: "partial_reversal_conflict",
      failureDetail: `reversed ${effectiveReversed} of ${view.amountMinor}`,
    });
    return { ok: true as const, status, detail: "partial_reversal_conflict" };
  }

  const status = await applyProviderResult(payoutId, "succeeded", { expectedTransferId: view.id });
  return { ok: true as const, status };
}

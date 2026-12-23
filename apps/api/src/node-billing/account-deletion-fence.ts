import { requireDelProcessUtc, requireDelDatabaseUtc } from "./account-deletion-timezone.js";
// DEL: durable account-deletion fence/tombstone.
// Single small module so
// producers (payout admission, plan change, monthly credit issuer, webhook
// reconcile lanes) and the deletion core share one durable state WITHOUT
// importing each other (avoids import cycles).
//
// Deletion lifecycle: prepared -> scheduling -> pending_period_end -> deleting -> done.
// Scheduling is also the durable admission state for verified no-plan deletion.
import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { BillingError } from "./errors.js";

export type AccountDeletionState =
  "none" | "prepared" | "scheduling" | "pending_period_end" | "deleting" | "done" | "withdrawn";

export const ACCOUNT_DELETION_LEASE_SECONDS = 600;
let ensureOnce: Promise<void> | null = null;

export function ensureAccountDeletionFenceSchema(): Promise<void> {
  try {
    requireDelProcessUtc();
  } catch {
    return Promise.reject(new BillingError("delete_timezone_unavailable", "アカウント削除は現在利用できません。", 503));
  }

  if (!ensureOnce) {
    ensureOnce = (async () => {
      const rows = (await db.execute(
        sql`SELECT version,current_setting('TimeZone') AS timezone FROM public.studio_account_deletion_schema WHERE singleton=true`,
      )) as any[];
      // Exact supported schema set: the single folded migration version only.
      // Any other value (an older draft or an unknown future version) fails
      // closed until the code is explicitly updated for it - never silently
      // treat an unqualified schema as ready.
      try {
        requireDelDatabaseUtc(rows[0]?.timezone);
      } catch {
        throw new BillingError("delete_timezone_unavailable", "アカウント削除は現在利用できません。", 503);
      }

      const KNOWN_SCHEMA_VERSIONS = [1];
      if (rows.length !== 1 || !KNOWN_SCHEMA_VERSIONS.includes(Number(rows[0].version)))
        throw new BillingError("delete_schema_unavailable", "アカウント削除は現在利用できません。", 503);
    })();
    ensureOnce.catch(() => {
      ensureOnce = null;
    });
  }

  return ensureOnce;
}

export async function assertAccountDeletionTimezone(executor: any): Promise<void> {
  try {
    requireDelProcessUtc();
    const rows = await executor.execute(sql`SELECT current_setting('TimeZone') AS timezone`);
    requireDelDatabaseUtc(rows[0]?.timezone);
  } catch {
    throw new BillingError("delete_timezone_unavailable", "アカウント削除は現在利用できません。", 503);
  }
}

export async function accountDeletionState(executor: any, userId: string): Promise<AccountDeletionState> {
  await ensureAccountDeletionFenceSchema();
  await assertAccountDeletionTimezone(executor);
  const rows = (await executor.execute(sql`
    SELECT state FROM studio_account_deletion_requests WHERE user_id = ${userId}`)) as any[];
  return (rows[0]?.state as AccountDeletionState | undefined) ?? "none";
}

// Producer fence (drizzle-style executors): called INSIDE the producer's own
// transaction, under the producer's admission locks AND the shared
// pg_advisory_xact_lock('studio_account_deletion', userId), so the check and
// the producer's mutation serialize with the deletion flow's transactions.
// The user/advisory locks serialize the terminal 'done' check with purge.
// Shared admission lock: EVERY producer guard must take this INSIDE its own
// mutation transaction BEFORE the state check, so the guard and the
// producer's mutation serialize with the deletion flow's locked rechecks -
// a producer that only queries the fence table without the lock is not
// serialized and can admit work the deletion flow already passed.
export async function lockAccountDeletionAdvisory(executor: any, userId: string): Promise<void> {
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'), hashtext(${userId}))`);
}

// Producer fence (authority): advisory lock + state check. Call INSIDE the
// producer's own transaction, under its admission locks, before mutating.
// 'done' refuses; pending_period_end remains live until the purge commits.
// 'deleting' is transaction-local and never a durable ambiguous outcome.
export async function assertAccountNotDeleting(executor: any, userId: string): Promise<void> {
  await lockAccountDeletionAdvisory(executor, userId);
  const state = await accountDeletionState(executor, userId);
  throwIfDeletionState(state);
}

// Locked read for skip-style lanes (credit issuance, reconcile): the caller
// skips terminal done; deleting is a transaction-local defensive check.
export async function accountDeletionBlocksLane(executor: any, userId: string): Promise<boolean> {
  await lockAccountDeletionAdvisory(executor, userId);
  const state = await accountDeletionState(executor, userId);
  return state === "deleting" || state === "done";
}

// Server-minted 256-bit receipt. Only its hash is stored. A matching
// authenticated account or sessionless done-receipt can read the result.
const CONFIRM_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // base64url(32 bytes)

export function mintAccountDeletionConfirmToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashAccountDeletionConfirmToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Format gate: anything not exactly base64url(32B) is not a token at all.
export function parseAccountDeletionConfirmToken(input: unknown): string | null {
  return typeof input === "string" && CONFIRM_TOKEN_RE.test(input) ? input : null;
}

// Best-effort per-process attempt bound on the sessionless resolve path.
// The primary defenses are the 256-bit server-minted entropy, hash-only
// storage and the exact-format gate; this caps online guessing per token
// even against a process that stays up.
const resolveAttempts = new Map<string, { count: number; resetAt: number }>();

export function confirmTokenResolveAllowed(token: string): boolean {
  if (resolveAttempts.size > 10000) resolveAttempts.clear();
  const key = hashAccountDeletionConfirmToken(token).slice(0, 16);
  const now = Date.now();
  const entry = resolveAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    resolveAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }

  if (entry.count >= 10) return false;
  entry.count += 1;
  return true;
}

// Sessionless proof resolution: exact HASH match on a 'done' tombstone.
// Used by the route ONLY after session auth fails. Returns no data beyond
// the boolean - the raw token is never reflected.
export async function resolveDeletedByConfirmToken(token: string): Promise<boolean> {
  if (!parseAccountDeletionConfirmToken(token)) return false;
  await ensureAccountDeletionFenceSchema();
  const rows = (await db.execute(sql`
    SELECT 1 AS one FROM studio_account_deletion_requests
    WHERE confirm_token_hash = ${hashAccountDeletionConfirmToken(token)} AND state = 'done' LIMIT 1`)) as any[];
  return rows.length > 0;
}

export function throwIfDeletionState(state: AccountDeletionState): void {
  if (state === "deleting") {
    throw new BillingError("account_deleting", "アカウント削除の処理中のため、この操作は現在利用できません。", 409);
  }

  if (state === "done") {
    throw new BillingError("account_already_deleted", "このアカウントは既に削除されています。", 409);
  }
}

// New financial work must not extend/rebind an account already scheduled for
// deletion. Existing settlements and general content use remain enabled until
// the purge transaction takes the user lock and rechecks all blockers.
export async function assertAccountFinancialAdmission(executor: any, userId: string): Promise<void> {
  await lockAccountDeletionAdvisory(executor, userId);
  const state = await accountDeletionState(executor, userId);
  if (["scheduling", "pending_period_end", "deleting", "done"].includes(state))
    throw new BillingError(
      "account_deletion_scheduled",
      "アカウント削除予定のため、新しい決済やプラン変更はできません。",
      409,
    );
  const aux = (await executor.execute(
    sql`SELECT 1 FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind='cancel' AND state<>'done' LIMIT 1`,
  )) as any[];
  if (aux.length)
    throw new BillingError(
      "billing_operation_pending",
      "決済情報を確認中のため、しばらくしてからもう一度お試しください。",
      409,
    );
}

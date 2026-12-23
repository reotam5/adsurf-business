import { appOfferAllowed } from "./generation-origin.js";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import { PLAN_VALUES, registrationTrial, type ValuePlanKey } from "./plan-value-policy.js";
// Off by default. A local QA owner restriction prevents fixture testing affecting ordinary users.
export const planValueEnabled = (userId: string) =>
  process.env.STUDIO_PLAN_VALUE_ENABLED === "1" &&
  (!process.env.STUDIO_PLAN_VALUE_QA_USER_ID || process.env.STUDIO_PLAN_VALUE_QA_USER_ID === userId);

export async function initializePlanValueSchema() {
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_value_account_zones(user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,timezone text NOT NULL,reset_weekday integer NOT NULL CHECK(reset_weekday BETWEEN 0 AND 6),captured_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_value_periods(user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,start_at timestamptz NOT NULL,end_at timestamptz NOT NULL,timezone text NOT NULL,used integer NOT NULL DEFAULT 0 CHECK(used>=0),reserved integer NOT NULL DEFAULT 0 CHECK(reserved>=0),PRIMARY KEY(user_id,start_at))`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_value_ticket_allowances(ticket_id uuid PRIMARY KEY REFERENCES studio_billing_tickets(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,period_start timestamptz NOT NULL,requested integer NOT NULL CHECK(requested>0),reserved integer NOT NULL CHECK(reserved>=0),consumed integer NOT NULL DEFAULT 0 CHECK(consumed>=0),successful integer,state text NOT NULL DEFAULT 'reserved' CHECK(state IN('reserved','settled','released')),model_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_value_storage_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,asset_id uuid NOT NULL,object_key text NOT NULL,attempts integer NOT NULL DEFAULT 0,last_error text,created_at timestamptz NOT NULL DEFAULT now(),done_at timestamptz)`,
  );
  await db.execute(
    sql`ALTER TABLE studio_admin_model_overrides ADD COLUMN IF NOT EXISTS max_preview boolean NOT NULL DEFAULT false`,
  );
  await db.execute(
    sql`ALTER TABLE studio_admin_model_overrides ADD COLUMN IF NOT EXISTS free_image_eligible boolean NOT NULL DEFAULT false`,
  );
  // The initial rollout is an explicit one-time policy, not a restart-time override.
  if (process.env.STUDIO_PLAN_VALUE_ENABLED === "1")
    await db.transaction(async (tx) => {
      const initialized = await tx.execute(
        sql`INSERT INTO studio_admin_settings(key,value_int) VALUES('trial_image_policy_v1',1) ON CONFLICT DO NOTHING RETURNING key`,
      );
      if (initialized.length) {
        await tx.execute(sql`UPDATE studio_admin_model_overrides SET free_image_eligible=false`);
        await tx.execute(
          sql`INSERT INTO studio_admin_model_overrides(model_id,enabled,free_image_eligible) VALUES('seedream-4',true,true) ON CONFLICT(model_id) DO UPDATE SET free_image_eligible=true`,
        );
      }
    });
  // A single additive backfill preserves current eligibility, then this table is authoritative.
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_plan_free_image_models(plan_key text NOT NULL CHECK(plan_key IN('plan_intro','plan_mid','plan_pro')),model_id text NOT NULL,PRIMARY KEY(plan_key,model_id))`,
  );
  if (process.env.STUDIO_PLAN_VALUE_ENABLED === "1")
    await db.transaction(async (tx) => {
      const initialized = await tx.execute(
        sql`INSERT INTO studio_admin_settings(key,value_int) VALUES('trial_image_per_plan_v2',1) ON CONFLICT DO NOTHING RETURNING key`,
      );
      if (initialized.length)
        await tx.execute(
          sql`INSERT INTO studio_plan_free_image_models(plan_key,model_id) SELECT p.key,m.model_id FROM studio_admin_model_overrides m CROSS JOIN (VALUES('plan_intro'),('plan_mid'),('plan_pro')) p(key) WHERE m.free_image_eligible=true AND (m.max_preview=false OR p.key='plan_pro') ON CONFLICT DO NOTHING`,
        );
    });
}

// Retained compatibility endpoint: registration-anchored expiry needs no timezone.
export async function captureAccountTimezone(userId: string, _zone: unknown) {
  return { enabled: planValueEnabled(userId), captured: false, timezoneRequired: false };
}

export async function currentPeriod(tx: any, userId: string, now = new Date()) {
  const rows = await tx.execute(sql`SELECT created_at FROM "user" WHERE id=${userId}`);
  if (!rows[0]) throw new BillingError("user_not_found", "アカウントが見つかりません。", 404);
  const p = registrationTrial(new Date(rows[0].created_at as string), now);
  return { timezone: "UTC", start_at: p.start, end_at: p.expiresAt, eligible: p.eligible };
}

export async function readPlanValueState(userId: string) {
  if (!planValueEnabled(userId)) return { enabled: false };
  const p = await currentPeriod(db, userId),
    c = await db.execute(
      sql`SELECT plan_key FROM studio_billing_customers WHERE user_id=${userId} AND plan_current_period_end>now()`,
    ),
    tier = PLAN_VALUES[String(c[0]?.plan_key) as ValuePlanKey];
  const counters = await db.execute(
      sql`SELECT coalesce(sum(used),0) AS used,coalesce(sum(reserved),0) AS reserved FROM studio_value_periods WHERE user_id=${userId}`,
    ),
    used = Number(counters[0]?.used ?? 0),
    reserved = Number(counters[0]?.reserved ?? 0);
  return {
    enabled: true,
    timezoneRequired: false,
    periodStart: new Date(p.start_at).toISOString(),
    expiresAt: new Date(p.end_at).toISOString(),
    unlimited: true,
    eligible: p.eligible && !!tier,
    used,
    reserved,
    oneTime: true,
  };
}

// Called under the existing account row lock, AFTER the ticket is created. Reserves allowance only, never credits.
export async function reserveImageAllowance(
  tx: any,
  input: { userId: string; ticketId: string; modelId: string; requested: number; balance: number },
) {
  if (!appOfferAllowed(input.userId) || !planValueEnabled(input.userId) || input.requested === 0) return;
  if (!Number.isSafeInteger(input.requested) || input.requested < 1 || input.requested > 1000)
    throw new BillingError("invalid_image_count", "画像の枚数を確認してください。", 400);
  const flags = await tx.execute(
    sql`SELECT enabled,max_preview,free_image_eligible FROM studio_admin_model_overrides WHERE model_id=${input.modelId}`,
  );
  if (flags[0]?.enabled === false) throw new BillingError("model_disabled", "このモデルは現在利用できません。", 403);
  const plans = await tx.execute(
      sql`SELECT plan_key FROM studio_billing_customers WHERE user_id=${input.userId} AND plan_current_period_end>now()`,
    ),
    planKey = String(plans[0]?.plan_key ?? ""),
    tier = PLAN_VALUES[planKey as ValuePlanKey];
  if (flags[0]?.max_preview === true && planKey !== "plan_pro")
    throw new BillingError("max_plan_required", "このモデルにはMaxプランが必要です。", 403);
  if (!tier || !(await planModelEligible(tx, planKey, input.modelId))) return;
  const p = await currentPeriod(tx, input.userId);
  if (!p.eligible) return;
  const start = new Date(p.start_at).toISOString();
  await tx.execute(
    sql`INSERT INTO studio_value_periods(user_id,start_at,end_at,timezone) VALUES(${input.userId},${start}::timestamptz,${new Date(p.end_at).toISOString()}::timestamptz,${String(p.timezone)}) ON CONFLICT DO NOTHING`,
  );
  const reserved = input.requested; // Unlimited selected-model generations within the first seven days.
  if (!Number.isFinite(input.balance) || input.balance <= 0)
    throw new BillingError("positive_credits_required", "無料画像生成にはプラスのクレジット残高が必要です。", 402);
  await tx.execute(
    sql`INSERT INTO studio_value_ticket_allowances(ticket_id,user_id,period_start,requested,reserved,model_id) VALUES(${input.ticketId}::uuid,${input.userId},${start}::timestamptz,${input.requested},${reserved},${input.modelId})`,
  );
  await tx.execute(
    sql`UPDATE studio_value_periods SET reserved=reserved+${reserved} WHERE user_id=${input.userId} AND start_at=${start}::timestamptz`,
  );
}

// Returns null for ordinary paid tickets. Unknown successful-image count must never guess a charge.
export async function settleImageAllowance(
  tx: any,
  input: { ticketId: string; outcome: "succeeded" | "failed"; successfulImages?: number; actualKieCredits?: number },
) {
  const rows = await tx.execute(
    sql`SELECT * FROM studio_value_ticket_allowances WHERE ticket_id=${input.ticketId}::uuid FOR UPDATE`,
  );
  const row = rows[0];
  if (!row) return null;
  if (input.outcome === "failed") {
    if (row.state !== "released") {
      await tx.execute(
        sql`UPDATE studio_value_periods SET reserved=reserved-${row.state === "reserved" ? Number(row.reserved) : 0},used=used-${Number(row.consumed)} WHERE user_id=${String(row.user_id)} AND start_at=${new Date(row.period_start).toISOString()}::timestamptz`,
      );
      await tx.execute(
        sql`UPDATE studio_value_ticket_allowances SET state='released',consumed=0 WHERE ticket_id=${input.ticketId}::uuid`,
      );
    }

    return { allFree: true, pending: false, paidKieCredits: 0 };
  }

  if (row.state === "released") throw new BillingError("ticket_already_refunded", "この実行は既に返金済みです。", 409);
  const successful = input.successfulImages ?? (row.successful === null ? undefined : Number(row.successful));
  if (successful === undefined) return { allFree: false, pending: true, paidKieCredits: undefined };
  if (!Number.isSafeInteger(successful) || successful < 0 || successful > Number(row.requested))
    throw new BillingError("output_count_mismatch", "生成画像の枚数を確認できません。", 409);
  if (row.successful !== null && Number(row.successful) !== successful)
    throw new BillingError("output_count_conflict", "生成画像の枚数に競合があります。", 409);
  const consumed = Math.min(successful, Number(row.reserved)),
    paid = successful - consumed;
  // Approved mixed-output rule: verified aggregate provider cost x paid/successful before standard credit conversion.
  if (row.state === "reserved") {
    await tx.execute(
      sql`UPDATE studio_value_periods SET reserved=reserved-${Number(row.reserved)},used=used+${consumed} WHERE user_id=${String(row.user_id)} AND start_at=${new Date(row.period_start).toISOString()}::timestamptz`,
    );
    await tx.execute(
      sql`UPDATE studio_value_ticket_allowances SET state='settled',consumed=${consumed},successful=${successful} WHERE ticket_id=${input.ticketId}::uuid`,
    );
  }

  const raw = input.actualKieCredits;
  return {
    allFree: paid === 0,
    pending: false,
    paidKieCredits: raw === undefined ? undefined : successful > 0 ? (raw * paid) / successful : 0,
  };
}

// Admission/abandonment share the ticket lock. An abandoned reservation can never dispatch later.
export async function assertAllowanceAdmission(tx: any, ticketId: string) {
  await tx.execute(sql`SELECT id FROM studio_billing_tickets WHERE id=${ticketId}::uuid FOR UPDATE`);
  const rows = await tx.execute(
    sql`SELECT state FROM studio_value_ticket_allowances WHERE ticket_id=${ticketId}::uuid`,
  );
  if (rows[0]?.state === "released")
    throw new BillingError("ticket_already_refunded", "この実行は開始されませんでした。再度実行してください。", 409);
}

export async function releaseUnstartedAllowance(ticketId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM studio_billing_tickets WHERE id=${ticketId}::uuid FOR UPDATE`);
    const runs = await tx.execute(sql`SELECT id FROM studio_node_runs WHERE ticket_id=${ticketId} LIMIT 1`);
    if (!runs.length) await settleImageAllowance(tx, { ticketId, outcome: "failed" });
  });
}

// Advisory only. Admission reserves under the account lock and rechecks current balance/period.
export async function quoteImageAllowance(userId: string, modelId: string, requestedImages: number) {
  if (
    !appOfferAllowed(userId) ||
    !planValueEnabled(userId) ||
    !Number.isSafeInteger(requestedImages) ||
    requestedImages < 1
  )
    return undefined;
  const flags = await db.execute(
    sql`SELECT enabled,free_image_eligible FROM studio_admin_model_overrides WHERE model_id=${modelId}`,
  );
  if (flags[0]?.enabled === false) return undefined;
  const plans = await db.execute(
      sql`SELECT plan_key FROM studio_billing_customers WHERE user_id=${userId} AND plan_current_period_end>now()`,
    ),
    planKey = String(plans[0]?.plan_key ?? "");
  const access = await db.execute(sql`SELECT max_preview FROM studio_admin_model_overrides WHERE model_id=${modelId}`);
  if (access[0]?.max_preview === true && planKey !== "plan_pro") return undefined;
  if (!(await planModelEligible(db, planKey, modelId))) return undefined;
  const state = await readPlanValueState(userId);
  if (state.eligible !== true) return undefined;
  const rows = await db.execute(
    sql`SELECT coalesce(sum(balance),0) AS balance FROM studio_billing_lots WHERE user_id=${userId}`,
  );
  const positiveBalanceRequired = Number(rows[0]?.balance ?? 0) <= 0;
  const freeImages = positiveBalanceRequired ? 0 : requestedImages;
  return {
    requestedImages,
    freeImages,
    paidImages: requestedImages - freeImages,
    unlimited: true,
    expiresAt: state.expiresAt,
    positiveBalanceRequired,
    advisory: true as const,
  };
}

// MCP is a paid-plan benefit, independent of one-time image allowance enrollment.
export async function hasMcpAccess(userId: string): Promise<boolean> {
  const { getPlanState } = await import("./helpers.js");
  const p = await getPlanState(userId);
  return (
    (p.planKey === "plan_mid" || p.planKey === "plan_pro") &&
    !!p.activeUntil &&
    new Date(p.activeUntil).getTime() > Date.now()
  );
}

// Shared by advisory quote and locked reservation. Missing per-plan rows always mean paid.
export async function planModelEligible(tx: any, planKey: string, modelId: string) {
  const rows = await tx.execute(
    sql`SELECT 1 FROM studio_plan_free_image_models WHERE plan_key=${planKey} AND model_id=${modelId}`,
  );
  return rows.length > 0;
}

// Internal DB request preparation only. No registered routes or provider mutation.
// Future effect execution must use this durable request ID as idempotency identity,
// reconcile unknown provider outcomes and commit credits/bindings atomically.
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { BillingError } from "./errors.js";
import {
  preparePlanChange,
  verifyAppliedUpgrade,
  type BoundPlan,
  type TargetPlan,
  type ChangePlan,
  type AppliedProof,
} from "./plan-change-policy.js";
function fail(code: string): never {
  throw new BillingError(code, "Plan change could not be verified.", 409);
}

const enabled = () => {
  if (process.env.STUDIO_PLAN_CHANGES_ENABLED !== "1") fail("plan_changes_disabled");
};

function stable(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + stable(value[k]))
      .join(",") +
    "}"
  );
}

export async function reservePlanChange(
  userId: string,
  requestKey: string,
  current: BoundPlan,
  target: TargetPlan,
  now: number,
) {
  enabled();
  if (typeof requestKey !== "string" || !requestKey || requestKey.length > 200) fail("plan_change_request_key_invalid");
  const intent = stable({
    userId,
    subscriptionId: current.subscriptionId,
    livemode: current.livemode,
    fromPriceId: current.priceId,
    targetSaleId: target.saleId,
    targetPriceId: target.priceId,
  });
  const fingerprint = createHash("sha256").update(intent).digest("hex");
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${current.subscriptionId + ":" + current.livemode},0))`,
    );
    const old = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND request_key=${requestKey}`,
      )
    )[0];
    if (old) {
      if (old.fingerprint !== fingerprint) fail("plan_change_request_conflict");
      return old;
    }

    const change = preparePlanChange(userId, current, target, now),
      json = stable(change);
    const active = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE subscription_id=${current.subscriptionId} AND livemode=${current.livemode} AND status NOT IN ('finalized','expired')`,
      )
    )[0];
    if (active) {
      // A prepared-but-never-confirmed request whose pinned paid period already ended can
      // never be fulfilled against its stale period facts: expire it (a transition the
      // lifecycle trigger allows) instead of blocking every future change forever.
      const snap = active.change_snapshot as any;
      if (
        String(active.status) === "prepared" &&
        Number.isSafeInteger(Number(snap?.current?.periodEnd)) &&
        Number(snap.current.periodEnd) <= now
      ) {
        await tx.execute(
          sql`UPDATE studio_plan_change_requests SET status='expired',updated_at=now() WHERE id=${String(active.id)}::uuid AND status='prepared'`,
        );
      } else fail("plan_change_already_pending");
    }

    return (
      await tx.execute(
        sql`INSERT INTO studio_plan_change_requests(id,user_id,subscription_id,request_key,fingerprint,change_snapshot,livemode,kind,status) VALUES(${randomUUID()}::uuid,${userId},${current.subscriptionId},${requestKey},${fingerprint},${json}::jsonb,${current.livemode},${change.kind},'prepared') RETURNING *`,
      )
    )[0];
  });
}

export async function bindPlanChangeInvoice(userId: string, requestId: string, invoiceId: string) {
  enabled();
  if (!/^in_[A-Za-z0-9_]+$/.test(invoiceId)) fail("plan_change_invoice_invalid");
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    if (
      !r ||
      r.kind !== "upgrade" ||
      !["provider_pending", "held"].includes(String(r.status)) ||
      (r.invoice_id && r.invoice_id !== invoiceId)
    )
      fail("plan_change_request_conflict");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET invoice_id=${invoiceId},status='provider_pending',updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function recordVerifiedUpgrade(userId: string, requestId: string, proof: AppliedProof) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    if (!r || !["provider_pending", "held", "verified"].includes(String(r.status)) || r.invoice_id !== proof.invoiceId)
      fail("plan_change_invoice_binding_mismatch");
    const quote = r.provider_quote as { amountDueMinor?: unknown } | null;
    if (!quote || quote.amountDueMinor !== proof.amountDueMinor) fail("plan_change_invoice_amount_mismatch");
    verifyAppliedUpgrade(r.change_snapshot as ChangePlan, proof);
    if (r.status === "verified") return r;
    // Deliberately not finalized and no grant: approved credit policy plus atomic current
    // binding/history transition is still required. This verification record cannot
    // independently enable higher-tier access.
    // Persist the verified new period end: the atomic transition extends paid-through to
    // exactly this provider-proven fact (never a guessed period).
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='verified',verified_period_end=to_timestamp(${proof.periodEnd}),updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function pinUpgradeQuote(
  userId: string,
  requestId: string,
  quote: import("./plan-change-provider.js").UpgradeQuote,
) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan | undefined;
    if (
      !r ||
      !c ||
      r.kind !== "upgrade" ||
      r.status !== "prepared" ||
      quote.subscriptionId !== r.subscription_id ||
      quote.targetPriceId !== c.target.priceId ||
      quote.prorationAt !== c.prorationAt ||
      quote.currency !== "usd" ||
      !Number.isSafeInteger(quote.amountDueMinor) ||
      quote.amountDueMinor < 0 ||
      (r.provider_quote && stable(r.provider_quote) !== stable(quote))
    )
      fail("plan_change_quote_binding_mismatch");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET provider_quote=${stable(quote)}::jsonb,updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function beginUpgradeProviderRequest(userId: string, requestId: string, now: number) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan | undefined;
    if (!r || !c || r.kind !== "upgrade" || r.status !== "prepared" || !r.provider_quote) fail("plan_change_not_ready");
    if (c.prorationAt === null || now < c.prorationAt || now - c.prorationAt > 180 || now >= c.current.periodEnd)
      fail("plan_change_quote_stale");
    const key = `plan-change:${r.id}`;
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='provider_pending',provider_idempotency_key=${key},provider_sent_at=${new Date(now * 1000).toISOString()}::timestamptz,updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function holdPlanChange(
  userId: string,
  requestId: string,
  reason: "provider_outcome_unknown" | "provider_conflict" | "renewal_boundary",
) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    if (!r || !["prepared", "provider_pending", "scheduled", "verified", "held"].includes(String(r.status)))
      fail("plan_change_request_conflict");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='held',hold_reason=${reason},updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function expireUnappliedUpgrade(
  userId: string,
  requestId: string,
  proof: {
    invoiceId: string;
    livemode: boolean;
    subscriptionId: string;
    customerId: string;
    priceId: string;
    invoiceVoid: boolean;
    pendingUpdate: boolean;
  },
) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE id=${requestId}::uuid AND user_id=${userId} FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan | undefined;
    if (
      !r ||
      !c ||
      !["provider_pending", "held", "expired"].includes(String(r.status)) ||
      !r.invoice_id ||
      r.invoice_id !== proof.invoiceId ||
      r.livemode !== proof.livemode ||
      r.subscription_id !== proof.subscriptionId ||
      c.current.customerId !== proof.customerId ||
      c.current.priceId !== proof.priceId ||
      !proof.invoiceVoid ||
      proof.pendingUpdate
    )
      fail("plan_change_expiry_unverified");
    if (r.status === "expired") return r;
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='expired',updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function getOwnedPlanChange(userId: string, requestId: string) {
  enabled();
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) fail("plan_change_not_found");
  const { db } = await import("../db/index.js");
  return (
    (
      await db.execute(sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid`)
    )[0] ?? null
  );
}

export async function findOwnedPlanChangeKey(userId: string, requestKey: string) {
  enabled();
  const { db } = await import("../db/index.js");
  return (
    (
      await db.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND request_key=${requestKey}`,
      )
    )[0] ?? null
  );
}

export async function recordProviderExpiry(userId: string, requestId: string, expiresAt: number) {
  enabled();
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) fail("plan_change_expiry_unverified");
  const { db } = await import("../db/index.js");
  return (
    (
      await db.execute(
        sql`UPDATE studio_plan_change_requests SET provider_expires_at=${new Date(expiresAt * 1000).toISOString()}::timestamptz,updated_at=now() WHERE user_id=${userId} AND id=${requestId}::uuid AND status IN ('provider_pending','held') RETURNING *`,
      )
    )[0] ?? null
  );
}

export async function abandonPreparedPlanChange(userId: string, requestId: string) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    if (
      !r ||
      r.status !== "prepared" ||
      r.provider_sent_at ||
      r.schedule_create_sent_at ||
      r.invoice_id ||
      r.schedule_id
    )
      fail("plan_change_cannot_abandon_sent");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='expired',updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function beginScheduleCreate(userId: string, requestId: string, now: number) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan;
    if (
      !r ||
      r.kind !== "downgrade" ||
      r.status !== "prepared" ||
      r.schedule_create_sent_at ||
      now >= c.current.periodEnd
    )
      fail("plan_change_not_ready");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='provider_pending',schedule_create_key=${"plan-change:" + requestId + ":schedule-create"},schedule_create_sent_at=${new Date(now * 1000).toISOString()}::timestamptz,updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function bindPlanChangeSchedule(userId: string, requestId: string, scheduleId: string) {
  enabled();
  if (!/^sub_sched_[A-Za-z0-9_]+$/.test(scheduleId)) fail("plan_change_schedule_invalid");
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    if (
      !r ||
      r.kind !== "downgrade" ||
      !r.schedule_create_sent_at ||
      !["provider_pending", "held"].includes(String(r.status)) ||
      (r.schedule_id && r.schedule_id !== scheduleId)
    )
      fail("plan_change_request_conflict");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET schedule_id=${scheduleId},updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function beginScheduleUpdate(
  userId: string,
  requestId: string,
  payload: import("./plan-change-schedule.js").SchedulePayload,
  now: number,
) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan;
    if (
      !r ||
      r.kind !== "downgrade" ||
      !r.schedule_id ||
      r.schedule_update_sent_at ||
      !["provider_pending", "held"].includes(String(r.status)) ||
      now >= c.current.periodEnd
    )
      fail("plan_change_not_ready");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='provider_pending',schedule_payload=${stable(payload)}::jsonb,schedule_update_key=${"plan-change:" + requestId + ":schedule-update"},schedule_update_sent_at=${new Date(now * 1000).toISOString()}::timestamptz,updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function recordScheduledDowngrade(userId: string, requestId: string, scheduleId: string) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    if (
      !r ||
      r.kind !== "downgrade" ||
      r.schedule_id !== scheduleId ||
      !r.schedule_payload ||
      !r.schedule_update_sent_at ||
      !["provider_pending", "held", "scheduled"].includes(String(r.status))
    )
      fail("plan_change_schedule_unverified");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='scheduled',updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

export async function expireReleasedDowngrade(
  userId: string,
  requestId: string,
  proof: {
    scheduleId: string;
    subscriptionId: string;
    customerId: string;
    livemode: boolean;
    released: boolean;
    unchangedPriceId: string;
    noSchedule: boolean;
    noPending: boolean;
  },
) {
  enabled();
  const { db } = await import("../db/index.js");
  return db.transaction(async (tx) => {
    const r = (
      await tx.execute(
        sql`SELECT * FROM studio_plan_change_requests WHERE user_id=${userId} AND id=${requestId}::uuid FOR UPDATE`,
      )
    )[0];
    const c = r?.change_snapshot as ChangePlan;
    if (
      !r ||
      r.kind !== "downgrade" ||
      !["scheduled", "held", "provider_pending", "expired"].includes(String(r.status)) ||
      r.schedule_id !== proof.scheduleId ||
      r.subscription_id !== proof.subscriptionId ||
      c.current.customerId !== proof.customerId ||
      r.livemode !== proof.livemode ||
      !proof.released ||
      !proof.noSchedule ||
      !proof.noPending ||
      c.current.priceId !== proof.unchangedPriceId
    )
      fail("plan_change_expiry_unverified");
    return (
      await tx.execute(
        sql`UPDATE studio_plan_change_requests SET status='expired',updated_at=now() WHERE id=${requestId}::uuid RETURNING *`,
      )
    )[0];
  });
}

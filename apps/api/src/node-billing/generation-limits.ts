import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { BillingError } from "./errors.js";
const setting = (name: string, fallback: number) => {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw new Error("invalid generation limit " + name);
  return n;
};

export function generationLimits() {
  return {
    quotes: setting("STUDIO_QUOTES_PER_MINUTE", 120),
    starts: setting("STUDIO_STARTS_PER_MINUTE", 12),
    active: setting("STUDIO_ACTIVE_GENERATIONS", 4),
  };
}

export class GenerationLimitError extends BillingError {
  constructor(
    public retryAfterSeconds: number,
    public dimension: string,
  ) {
    super("generation_rate_limited", `Generation limit reached (${dimension}). Retry in ${retryAfterSeconds}s.`, 429);
  }
}

export async function initializeGenerationLimits() {
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_generation_limits(user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,kind text NOT NULL,bucket timestamptz NOT NULL,count integer NOT NULL DEFAULT 0,PRIMARY KEY(user_id,kind))`,
  );
}

async function bucket(tx: any, userId: string, kind: string, limit: number) {
  const [clock] = await tx.execute(
    sql`SELECT date_trunc('minute',now()) AS bucket,greatest(1,ceil(extract(epoch FROM date_trunc('minute',now())+interval '1 minute'-now())))::int AS retry`,
  );
  const rows = await tx.execute(
    sql`INSERT INTO studio_generation_limits(user_id,kind,bucket,count) VALUES(${userId},${kind},${new Date(clock.bucket).toISOString()}::timestamptz,1) ON CONFLICT(user_id,kind) DO UPDATE SET bucket=excluded.bucket,count=CASE WHEN studio_generation_limits.bucket=excluded.bucket THEN studio_generation_limits.count+1 ELSE 1 END RETURNING count`,
  );
  if (Number(rows[0].count) > limit) throw new GenerationLimitError(Number(clock.retry), kind);
}

export async function limitGenerationQuote(userId: string) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId + ":generation-limits"}))`);
    await bucket(tx, userId, "quotes", generationLimits().quotes);
  });
}

// Caller holds this transaction through run insertion. Existing-key retries consume no slot.
export async function limitGenerationStart(tx: any, userId: string, idempotencyKey: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId + ":generation-limits"}))`);
  const replay = await tx.execute(
    sql`SELECT id FROM studio_node_runs WHERE idempotency_key=${idempotencyKey} AND user_id=${userId} LIMIT 1`,
  );
  if (replay.length) return;
  const active = await tx.execute(
    sql`SELECT count(*)::int AS n FROM studio_node_runs WHERE user_id=${userId} AND status IN('queued','running')`,
  );
  if (Number(active[0].n) >= generationLimits().active) throw new GenerationLimitError(5, "active");
  await bucket(tx, userId, "starts", generationLimits().starts);
}

import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { studioNodeRuns } from "../db/node-studio-schema.js";
import { StudioError } from "./types.js";
type Run = typeof studioNodeRuns.$inferSelect;

type Identity = {
  userId: string;
  workflowId: string;
  nodeId: string;
  source: { id: string; runId: string; assetId: string };
};

// Admission locks must not consume the shared DB pool while the normal run
// body obtains its own transactions (license, billing, insert and dispatch).
// A separate small pool also bounds concurrent action admissions locally;
// PostgreSQL advisory locks provide exclusion across API processes/devices.
let admissionPool: ReturnType<typeof postgres> | undefined;

function pool() {
  return (admissionPool ??= postgres(process.env.DATABASE_URL!, { max: 2, idle_timeout: 20, connect_timeout: 15 }));
}

export async function withResultActionAdmission(
  identity: Identity,
  idempotencyKey: string,
  start: () => Promise<Run>,
): Promise<Run> {
  const key = JSON.stringify([
    "studio-result-action",
    identity.userId,
    identity.workflowId,
    identity.nodeId,
    identity.source.id,
    identity.source.runId,
    identity.source.assetId,
  ]);
  try {
    return (await pool().begin(async (lock) => {
      await lock`SET LOCAL lock_timeout = '5s'`;
      await lock`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
      const [keyed] = await db
        .select({ id: studioNodeRuns.id })
        .from(studioNodeRuns)
        .where(eq(studioNodeRuns.idempotencyKey, idempotencyKey))
        .limit(1);
      if (keyed) return start(); // retain ordinary same-key binding/conflict checks
      const [active] = await db
        .select()
        .from(studioNodeRuns)
        .where(
          and(
            eq(studioNodeRuns.userId, identity.userId),
            eq(studioNodeRuns.workflowId, identity.workflowId),
            eq(studioNodeRuns.nodeId, identity.nodeId),
            sql`${studioNodeRuns.requestSnapshot}->'resultAction' = ${JSON.stringify(identity.source)}::jsonb`,
            sql`(${studioNodeRuns.status} IN ('queued','running') OR ${studioNodeRuns.reconcileBlocked} OR ${studioNodeRuns.usagePending} OR ${studioNodeRuns.billingStatus} IN ('authorized','reconcile','pending_usage'))`,
          ),
        )
        .limit(1);
      // Same-key retries still enter the ordinary full binding validation. A new
      // key while the exact source/action is active reuses that operation instead
      // of authorizing another ticket. Known settled/refunded terminal runs do
      // not match, so an intentional later rerun remains possible.
      if (active && active.idempotencyKey !== idempotencyKey) return active;
      return start();
    })) as Run;
  } catch (e: any) {
    if (e?.code === "55P03")
      throw new StudioError(
        409,
        "result_action_inflight",
        "同じ結果の操作を開始中です。しばらくしてから状態を確認してください。",
      );
    throw e;
  }
}

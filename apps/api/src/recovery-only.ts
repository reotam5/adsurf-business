import "./env.js";
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  assertRecoveryOnlyEnvironment,
  newRecoveryCounts,
  withRecoveryContext,
  type RecoveryContext,
} from "./recovery-context.js";
export async function runRecoveryOnlyPass(deps?: { billing: any; stripe: any }, cap = 10) {
  assertRecoveryOnlyEnvironment();
  if (!Number.isInteger(cap) || cap < 1 || cap > 10) throw new Error("recovery_cap_invalid");
  const { sql } = await import("./db/index.js");
  const [zone] = await sql`SELECT current_setting('TimeZone') AS zone`;
  if (zone.zone !== "UTC") throw new Error("recovery_timezone_refused");
  const context: RecoveryContext = {
    cap,
    lanes: { llm: newRecoveryCounts(), uncertain: newRecoveryCounts(), invoice: newRecoveryCounts() },
  };
  const { recoverOrphanedLlmRuns, reconcileUncertainStarts } = await import("./node-studio/execution.js");
  const { recoverPendingInvoicePaidOnce } = await import("./node-billing/webhook.js");
  const billing = deps?.billing ?? (await import("./node-billing/helpers.js"));
  const stripe = deps?.stripe;
  await withRecoveryContext(context, async () => {
    for (const [lane, fn] of [
      ["llm", () => recoverOrphanedLlmRuns({ billing })],
      ["uncertain", () => reconcileUncertainStarts({ billing })],
      ["invoice", () => recoverPendingInvoicePaidOnce(stripe)],
    ] as const) {
      try {
        await fn();
      } catch {
        context.lanes[lane].failed++;
      }
    }
  });
  // Counts are global durable state, not only this capped batch. No raw errors,
  // identity handles, workflow IDs or provider content leave this interface.
  const [llm] =
    await sql`SELECT count(*) FILTER(WHERE status='running')::int AS eligible,count(*) FILTER(WHERE status='recovery_required')::int AS retained,count(*) FILTER(WHERE reconcile_reason IN ('capability_receipt_conflict','capability_fence_recovery_required'))::int AS conflicts FROM studio_node_runs WHERE node_type='llm' AND kie_task_id IS NULL`;
  const [uncertain] =
    await sql`SELECT count(*) FILTER(WHERE status='queued' AND created_at<now()-interval '15 minutes' AND COALESCE(request_snapshot->'capability'->>'settlement','')<>'documented-free-provider-action')::int AS eligible,count(*) FILTER(WHERE status='failed' AND billing_status='pending_usage')::int AS retained,count(*) FILTER(WHERE reconcile_reason IN ('capability_receipt_conflict','capability_fence_recovery_required'))::int AS conflicts FROM studio_node_runs WHERE node_type NOT IN ('llm','preview') AND kie_task_id IS NULL`;
  const [invoice] =
    await sql`SELECT count(*) FILTER(WHERE state IN ('pending','replaying') AND EXISTS(SELECT 1 FROM studio_billing_checkout_intents i WHERE i.stripe_subscription_id=p.subscription_id))::int AS eligible,count(*) FILTER(WHERE state IN ('needs_review','rejected') OR (state IN ('pending','replaying') AND NOT EXISTS(SELECT 1 FROM studio_billing_checkout_intents i WHERE i.stripe_subscription_id=p.subscription_id)))::int AS retained FROM studio_billing_pending_events p`;
  for (const [lane, state] of [
    ["llm", llm],
    ["uncertain", uncertain],
    ["invoice", invoice],
  ] as const) {
    context.lanes[lane].remainingEligible = state.eligible;
    context.lanes[lane].unknownRetained = state.retained;
    context.lanes[lane].integrityConflicts += Number(state.conflicts ?? 0);
  }

  const blocked = Object.values(context.lanes).some(
    (c) => c.failed > 0 || c.integrityConflicts > 0 || c.remainingEligible > 0,
  );
  return {
    type: "adsurf_recovery_v1" as const,
    release: process.env.STUDIO_RELEASE_ID!,
    cap,
    lanes: context.lanes,
    blocked,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code = 1,
    gated = false;
  try {
    assertRecoveryOnlyEnvironment();
    gated = true;
    const result = await runRecoveryOnlyPass();
    writeSync(1, JSON.stringify(result) + "\n");
    code = result.blocked ? 1 : 0;
  } catch {
    writeSync(
      1,
      JSON.stringify({
        type: "adsurf_recovery_v1",
        release: /^[a-f0-9]{40}$/.test(process.env.STUDIO_RELEASE_ID ?? "") ? process.env.STUDIO_RELEASE_ID : null,
        blocked: true,
        error: "recovery_preflight_or_query_failed",
      }) + "\n",
    );
  } finally {
    if (gated)
      try {
        const { sql } = await import("./db/index.js");
        await sql.end({ timeout: 2 });
      } catch {}
  }

  process.exitCode = code;
}

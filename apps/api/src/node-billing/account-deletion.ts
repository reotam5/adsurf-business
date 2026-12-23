import { assertVedIncrementalSchemaReady } from "../node-studio/ved-schema-readiness.js";
import {
  prepareAndAssertPaymentCleanup,
  paymentRemovalAttempted,
  runPaymentCleanupForUser,
  sweepAccountPaymentCleanup,
} from "./payment-method-cleanup.js";
// Combined cancellation/account deletion with locked request identity,
// explicit financial retention and source-specific storage cleanup.
import { boundedProvider } from "./provider-boundary.js";
import { sweepBillingAuxiliary } from "./billing-auxiliary.js";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "../db/index.js";
import { users, sessions, accounts, verifications } from "../db/schema.js";
import { oauthAccessToken, oauthRefreshToken, oauthConsent, oauthClient } from "../db/oauth-plugin-schema.js";
import { studioBillingCustomers } from "../db/node-billing-schema.js";
import {
  studioWorkflows,
  studioNodeRuns,
  studioAssets,
  studioReports,
  studioUserSuspensions,
  studioWorkflowViews,
  studioVideoEditProjects,
  studioVedRenderJobs,
  studioVedFontContents,
  studioVedFontRefs,
  studioVedFontAcquireAttempts,
} from "../db/node-studio-schema.js";
import { deleteObject } from "../node-studio/storage.js";
import { BillingError } from "./errors.js";
import { getPlanState, getCreatorEarnings } from "./helpers.js";
import { getCreatorPayoutSummary, assertCreatorDeletionSettled } from "./creator-payouts.js";
import {
  ensureAccountDeletionFenceSchema,
  assertAccountDeletionTimezone,
  mintAccountDeletionConfirmToken,
  hashAccountDeletionConfirmToken,
} from "./account-deletion-fence.js";

// NOTE: studioVedFontPublicationPins and studioVedFontJobPins are
// intentionally NOT imported - neither has a userId column; the owner's rows
// cascade from publications/render jobs and the NOT EXISTS guards below
// reference them by SQL name.

// ---------------------------------------------------------------------------
// Pre-deletion facts read: display + blocker truth for the confirmation dialog
// and the route's own fail-closed checks. Every number comes from existing
// billing read surfaces; nothing is invented client- or server-side.
// ---------------------------------------------------------------------------
export type AccountDeletionFacts = {
  actionMode: "paid_period_end" | "local_period_end" | "verify_no_plan" | "blocked";
  deletion?: {
    requestId: string;
    state: string;
    effectiveAt: string | null;
    verificationDelayed: boolean;
    paymentCleanupStarted: boolean;
    withdrawEligible: boolean;
    schedulingStalled: boolean;
    renewalStopped: boolean;
    holdCode: string | null;
  };
  plan: { planKey: string | null; activeUntil: Date | null; cancelAtPeriodEnd: boolean };
  blockers: {
    planChangeInFlight: boolean; // studio_plan_change_requests not finalized/expired
    payoutInFlight: boolean; // studio_creator_payouts pending_commit|processing|unknown
    runsInFlight: boolean; // queued/running/recovery_required node runs
    renderJobsInFlight: boolean; // VED render jobs queued|leased|running|cancel_requested
    fontAcquisitionInFlight: boolean; // studio_ved_font_acquire_attempts status 'pending'
  };
  earnings: {
    payableUsdMicros: number | null; // null = unreadable (unknown, never zero)
    minimumUsdMicros: number | null; // owner policy; null = unset
    receivingAccountRegistered: boolean; // a bound account exists - NOT a readiness/payout promise
    payoutPolicyReady: boolean;
    deletionEligibility: "clear" | "unresolved" | "unverifiable";
  };
};

async function readDeletionBlockers(executor: any, userId: string): Promise<AccountDeletionFacts["blockers"]> {
  await assertVedIncrementalSchemaReady(executor);
  const planChange = (await executor.execute(sql`
    SELECT 1 AS one FROM studio_plan_change_requests
    WHERE user_id = ${userId} AND status NOT IN ('finalized','expired') LIMIT 1`)) as any[];
  const payoutFlight = (await executor.execute(sql`
    SELECT 1 AS one FROM studio_creator_payouts
    WHERE creator_id = ${userId} AND status IN ('pending_commit','processing','unknown') LIMIT 1`)) as any[];
  // Same in-flight guard as the workflow-delete route (workflows.ts
  // deleteWorkflow): unsettled/unknown-outcome runs keep results + records.
  const runsFlight = (await executor.execute(sql`
    SELECT 1 AS one FROM studio_node_runs
    WHERE user_id = ${userId} AND status IN ('queued','running','recovery_required') LIMIT 1`)) as any[];
  // VED render worker: a leased/running/cancel-requested job can still
  // publish outputs; purging beneath it would race the worker.
  const renderFlight = (await executor.execute(sql`
    SELECT 1 AS one FROM studio_ved_render_jobs
    WHERE user_id = ${userId} AND status IN ('queued','leased','running','cancel_requested') LIMIT 1`)) as any[];
  // A pending font acquisition commits (or aborts) asynchronously; its
  // object bytes and content row must not race the purge either.
  const fontFlight = (await executor.execute(sql`
    SELECT 1 AS one FROM studio_ved_font_acquire_attempts
    WHERE user_id = ${userId} AND status = 'pending' LIMIT 1`)) as any[];
  return {
    planChangeInFlight: planChange.length > 0,
    payoutInFlight: payoutFlight.length > 0,
    runsInFlight: runsFlight.length > 0,
    renderJobsInFlight: renderFlight.length > 0,
    fontAcquisitionInFlight: fontFlight.length > 0,
  };
}

function throwIfBlocked(blockers: AccountDeletionFacts["blockers"]): void {
  if (blockers.planChangeInFlight) {
    throw new BillingError(
      "delete_plan_change_in_progress",
      "プラン変更の処理中のため、現在アカウントを削除できません。処理完了後にもう一度お試しください。",
      409,
    );
  }

  if (blockers.payoutInFlight) {
    throw new BillingError("delete_payout_in_progress", "出金処理中のため、現在アカウントを削除できません。", 409);
  }

  if (blockers.runsInFlight) {
    throw new BillingError(
      "delete_runs_in_progress",
      "実行中の生成があるため、現在アカウントを削除できません。完了してから削除してください。",
      409,
    );
  }

  if (blockers.renderJobsInFlight) {
    throw new BillingError(
      "delete_render_jobs_in_progress",
      "動画の書き出し処理中のため、現在アカウントを削除できません。完了してから削除してください。",
      409,
    );
  }

  if (blockers.fontAcquisitionInFlight) {
    throw new BillingError(
      "delete_font_acquire_in_progress",
      "フォントの取得処理中のため、現在アカウントを削除できません。しばらくしてからもう一度お試しください。",
      409,
    );
  }
}

async function contentReadiness(tx: any, userId: string): Promise<boolean> {
  const table = (await tx.execute(sql`SELECT to_regclass('public.projects') AS t`)) as any[];
  if (table[0]?.t) {
    const old = (await tx.execute(
      sql`SELECT 1 FROM projects WHERE user_id=${userId} AND status<>'deleted' LIMIT 1`,
    )) as any[];
    if (old.length) return false;
  }

  const shared = (await tx.execute(sql`SELECT 1 FROM oauth_client c WHERE c.user_id=${userId}
   AND (EXISTS(SELECT 1 FROM oauth_access_token a WHERE a.client_id=c.client_id AND a.user_id IS DISTINCT FROM ${userId})
     OR EXISTS(SELECT 1 FROM oauth_refresh_token t WHERE t.client_id=c.client_id AND t.user_id<>${userId})
     OR EXISTS(SELECT 1 FROM oauth_consent o WHERE o.client_id=c.client_id AND o.user_id IS DISTINCT FROM ${userId})) LIMIT 1`)) as any[];
  return !shared.length;
}

export async function getAccountDeletionFacts(userId: string): Promise<AccountDeletionFacts> {
  await ensureAccountDeletionFenceSchema();
  const deletion = (await db.execute(
    sql`SELECT request_id,state,execute_after,last_error,hold_code,lease_owner,next_attempt_at,provider_post_started FROM studio_account_deletion_requests WHERE user_id=${userId}`,
  )) as any[];
  const cleanup = (await db.execute(
    sql`SELECT 1 FROM studio_account_payment_cleanup WHERE user_id=${userId} AND state IN ('pending','done','stalled') LIMIT 1`,
  )) as any[];
  const plan = await getPlanState(userId);
  const binding = await readBinding(db, userId);
  const blockers = await readDeletionBlockers(db, userId);
  const summary = await getCreatorPayoutSummary(userId).catch(() => null);
  const earnings = await getCreatorEarnings(userId).catch(() => null);
  let deletionEligibility: "clear" | "unresolved" | "unverifiable" = "unverifiable";
  try {
    await db.transaction((tx) =>
      assertCreatorDeletionSettled(
        (strings: TemplateStringsArray, ...params: any[]) => tx.execute(sql(strings, ...params)),
        userId,
        false,
      ),
    );
    deletionEligibility = "clear";
  } catch (error) {
    if (error instanceof BillingError && error.code === "delete_earnings_unresolved")
      deletionEligibility = "unresolved";
  }

  return {
    // Content readiness gates only deletion that can run now (no paid period).
    // A paid/local period-end request must stay available so renewal can be
    // stopped; readiness is re-checked at the effective purge (sweep) instead.
    actionMode: await readinessGatedMode(db, userId, binding),
    deletion: deletion[0]
      ? {
          requestId: String(deletion[0].request_id),
          state: String(deletion[0].state),
          effectiveAt: deletion[0].execute_after ? new Date(deletion[0].execute_after).toISOString() : null,
          verificationDelayed: !!deletion[0].last_error,
          holdCode: deletion[0].hold_code ? String(deletion[0].hold_code) : null,
          paymentCleanupStarted: cleanup.length > 0,
          // Scheduling exhaustion is its own truthful state: the retry
          // ladder set next_attempt_at NULL after 10 attempts, which means
          // operator review - never let the UI show generic 'scheduling' forever.
          schedulingStalled: String(deletion[0].state) === "scheduling" && !deletion[0].next_attempt_at,
          // Cancellation is VERIFIED only once the schedule is written
          // (pending_period_end): provider_post_started proves only that a
          // provider request was attempted, never its outcome.
          renewalStopped: String(deletion[0].state) === "pending_period_end" || String(deletion[0].state) === "done",
          // Single authoritative withdrawal predicate shared with the route's
          // conditional update: confirmed paid-period-end lineage, before the
          // verified server boundary, no execution claim/lease. Held or
          // verification-delayed requests in that window stay eligible; unknown
          // boundary or lease state fails closed.
          withdrawEligible:
            (String(deletion[0].state) === "pending_period_end" &&
              !!deletion[0].execute_after &&
              new Date(deletion[0].execute_after) > new Date() &&
              !deletion[0].lease_owner) ||
            (String(deletion[0].state) === "scheduling" && !deletion[0].next_attempt_at && !deletion[0].lease_owner),
        }
      : undefined,
    plan: {
      planKey: plan.planKey ?? null,
      activeUntil: plan.activeUntil ?? null,
      cancelAtPeriodEnd: plan.cancelAtPeriodEnd === true,
    },
    blockers,
    earnings: {
      payableUsdMicros: summary?.payableUsdMicros ?? null,
      minimumUsdMicros: summary?.minimumUsdMicros ?? null,
      receivingAccountRegistered: earnings?.connectAccountExists === true,
      payoutPolicyReady: summary?.policyReady === true,
      deletionEligibility,
    },
  };
}

// ---------------------------------------------------------------------------
// Durable object-deletion outbox lane for account deletion.
// The shared studio_value_storage_deletions retry worker
// (value-storage-eviction.ts retryValueStorageDeletions) early-returns unless
// STUDIO_PLAN_VALUE_ENABLED=1 and additionally skips every non-QA user, so it
// can never service these rows in flag-off production. This lane is therefore
// self-sufficient: rows are discriminated by the additive `source` column and
// retried by retryAccountDeletionStorageDeletions below, whose timer is
// registered in node-studio-app.ts gated on STUDIO_BACKGROUND_ENABLED only -
// the same narrow-outbox shape as the existing VAL lane, servicing ONLY
// account-deletion rows so no broader eviction behavior is activated.
// ---------------------------------------------------------------------------
let deletionPassRunning = false;

export async function retryAccountDeletionStorageDeletions(
  remove: (key: string) => Promise<void> = deleteObject,
): Promise<void> {
  if (deletionPassRunning) return;
  deletionPassRunning = true;
  try {
    await ensureAccountDeletionFenceSchema();
    const pending = (await db.execute(sql`
      SELECT id, object_key FROM studio_value_storage_deletions
      WHERE done_at IS NULL AND source = 'account_deletion'
      ORDER BY attempts, created_at, id LIMIT 100`)) as any[];
    for (const row of pending) {
      // Deleting an object is idempotent. No transaction spans storage IO.
      try {
        await remove(String(row.object_key));
        await db.execute(
          sql`UPDATE studio_value_storage_deletions SET done_at=now(),attempts=attempts+1,last_error=NULL WHERE id=${String(row.id)}::uuid AND done_at IS NULL`,
        );
      } catch (error) {
        await db.execute(
          sql`UPDATE studio_value_storage_deletions SET attempts=attempts+1,last_error=${String((error as Error).message).slice(0, 500)} WHERE id=${String(row.id)}::uuid AND done_at IS NULL`,
        );
      }
    }
  } finally {
    deletionPassRunning = false;
  }
}

async function outboxObjectKey(
  tx: any,
  userId: string,
  rowIdExpr: ReturnType<typeof sql>,
  objectKey: string,
): Promise<void> {
  // Raw SQL: the additive `source` discriminator is not in the shared drizzle
  // schema twin; SQL supplies the outbox discriminator directly.
  // asset_id carries no FK by design; it records the
  // owning row's id (asset, font content, acquire attempt, compose attempt),
  // or a deterministic md5 of the object key for key-addressed manifests
  // (studio_ved_object_attempts has no uuid id).
  await tx.execute(sql`
    INSERT INTO studio_value_storage_deletions(user_id, asset_id, object_key, source)
    VALUES (${userId}, ${rowIdExpr}, ${objectKey}, 'account_deletion')`);
}

// ---------------------------------------------------------------------------
// Content cleanup. Runs INSIDE the content transaction, after the fence lease
// is bound and blockers were re-checked under lock.
//
// ORDER IS LOAD-BEARING:
//   PHASE 1 captures EVERY object key (assets, compose outputs, VED render
//   outputs, font contents, font acquire attempts) BEFORE any delete,
//   because studio_assets.workflow_id cascades from workflows and
//   studio_compose_object_attempts.run_id is SET NULL by run deletion -
//   deleting first would lose or orphan the keys.
//   PHASE 2 deletes in dependency order: compose attempts (before runs),
//   font refs (RESTRICT), workflows (cascade publications + their font pins,
//   node runs, attached assets), render jobs (cascade font job pins), VED
//   outputs, projects, remaining runs, upload assets.
//   PHASE 3 deletes font contents guarded NOT EXISTS against all THREE
//   RESTRICT referencers (refs, publication pins, job pins); retained rows
//   tombstone and their bytes are KEPT (and their acquire-attempt keys
//   excluded from the outbox).
// Purge-only fail-closed gate (never part of renewal cancellation/scheduling).
// Unresolved legacy billing facts are the only record that a provider usage
// charge is still unsettled or unreconciled. Two independent signals are checked
// because the chat-image writers are NOT transactional and NOT marker-first on
// every path: credit_ledger markers generation_settlement_pending and
// generation_reconciliation_pending (no code resolves the latter - an operator
// does), and the durable workflow_generations.config flags needsReconciliation /
// usageUnknown. On the acceptance-unknown path the generation row is moved to
// 'failed' (with needsReconciliation) BEFORE its marker insert, and a crash
// between the two statements leaves a flagged row with no marker, so the marker
// check alone cannot be proven by writer ordering; the config flag closes that.
// Deleting the generation rows would erase the evidence needed to reconcile, so
// hold with the existing typed hold mechanics; the account stays live. No marker
// is edited or deleted and no resume is promised: the request retries on the
// normal capped backoff and proceeds only once an operator has resolved them.
async function assertNoUnresolvedLegacyBillingMarkers(tx: any, userId: string): Promise<void> {
  const t = (await tx.execute(sql`SELECT to_regclass('public.credit_ledger') AS t`)) as any[];
  if (!t[0]?.t) return;
  const pending = (await tx.execute(sql`SELECT 1 FROM credit_ledger WHERE user_id=${userId}
    AND kind IN ('generation_reconciliation_pending','generation_settlement_pending') LIMIT 1`)) as any[];
  if (pending.length) hold("delete_billing_reconciliation_pending");
}

// Serialize against the chat-image poller, which updates workflow_generations in
// autocommit statements WITHOUT any project/user lock. Row-lock the user's
// generation rows (after projects FOR UPDATE; ORDER BY id for a fixed order; the
// poller holds a row lock only for one statement and never holds one while
// waiting on the user row, so no cycle) and only then read the durable flags
// and, later, the live-work probe: the poller's next UPDATE on a locked row
// waits for this transaction, and a purge that commits has seen every committed
// state change. Scope is user_id OR own project, so a row whose user_id points
// here but whose project is another user's is still locked and checked.
async function lockAndCheckLegacyGenerations(tx: any, userId: string): Promise<void> {
  const t = (await tx.execute(sql`SELECT to_regclass('public.workflow_generations') AS t`)) as any[];
  if (!t[0]?.t) return;
  await tx.execute(sql`SELECT id FROM workflow_generations
    WHERE user_id=${userId} OR project_id IN (SELECT id FROM projects WHERE user_id=${userId}) ORDER BY id FOR UPDATE`);
  const flagged = (await tx.execute(sql`SELECT 1 FROM workflow_generations
    WHERE (user_id=${userId} OR project_id IN (SELECT id FROM projects WHERE user_id=${userId}))
      AND (config->>'needsReconciliation'='true' OR config->>'usageUnknown'='true') LIMIT 1`)) as any[];
  if (flagged.length) hold("delete_billing_reconciliation_pending");
}

// ---------------------------------------------------------------------------
// Old routes are not registered by node-studio-app, but that does not prove
// old tables empty. Preserve financial root identifiers, not their content.
async function purgeLegacyContent(tx: any, userId: string): Promise<void> {
  const exists = async (name: string) =>
    !!((await tx.execute(sql`SELECT to_regclass(${`public.${name}`}) AS t`)) as any[])[0]?.t;
  await assertNoUnresolvedLegacyBillingMarkers(tx, userId);
  if (!(await exists("projects"))) return;
  const projectRows = (await tx.execute(sql`SELECT id FROM projects WHERE user_id=${userId} FOR UPDATE`)) as any[];
  const ids = projectRows.map((r) => String(r.id));
  await lockAndCheckLegacyGenerations(tx, userId);
  if (ids.length) {
    // Unknown legacy worker state is not terminal. No new worker is started;
    // an old active writer must settle before deleting its captured keys.
    for (const table of ["jobs", "generations", "workflow_generations", "assemblies"]) {
      if (await exists(table)) {
        const live =
          (await tx.execute(sql`SELECT 1 FROM ${sql.raw(table)} WHERE (user_id=${userId} OR project_id IN (SELECT id FROM projects WHERE user_id=${userId}))
          AND state NOT IN ('succeeded','failed','cancelled','canceled','complete','completed','done') LIMIT 1`)) as any[];
        if (live.length) hold("delete_legacy_work_pending");
      }
    }

    // Re-check after the live-work probe (fresh READ COMMITTED snapshot). The
    // generation rows were locked and flag-checked above; writer ordering is NOT relied on.
    await assertNoUnresolvedLegacyBillingMarkers(tx, userId);
    for (const table of ["chat_files", "pending_file_deletions"])
      if (await exists(table)) {
        const oldFiles = (await tx.execute(
          sql`SELECT 1 FROM ${sql.raw(table)} WHERE project_id IN (SELECT id FROM projects WHERE user_id=${userId}) LIMIT 1`,
        )) as any[];
        if (oldFiles.length) hold("delete_legacy_storage_unverified");
      }
    const keys = new Set<string>();
    const capture = async (table: string, columns: string[]) => {
      if (!(await exists(table))) return;
      const rows = (await tx.execute(
        sql`SELECT ${sql.raw(columns.join(","))} FROM ${sql.raw(table)} WHERE project_id IN (SELECT id FROM projects WHERE user_id=${userId})`,
      )) as any[];
      for (const row of rows)
        for (const col of columns) if (typeof row[col] === "string" && row[col]) keys.add(row[col]);
    };
    await capture("assets", ["object_key"]);
    await capture("chat_files", ["storage_path"]);
    await capture("pending_file_deletions", ["storage_path"]);
    await capture("generations", [
      "output_key",
      "visual_output_key",
      "vo_output_key",
      "on_camera_audio_key",
      "thumbnail_key",
    ]);
    await capture("assemblies", ["output_key"]);
    // Legacy assemblies may hold opaque audio manifests not covered by the
    // current schema's scalar keys. Do not guess their shape and erase rows.
    if (await exists("assemblies")) {
      const manifest = (await tx.execute(
        sql`SELECT 1 FROM assemblies WHERE project_id IN (SELECT id FROM projects WHERE user_id=${userId}) AND audio_tasks IS NOT NULL AND audio_tasks<>'[]'::jsonb LIMIT 1`,
      )) as any[];
      if (manifest.length) hold("delete_legacy_manifest_unverified");
    }

    for (const key of keys) {
      const shared = (await tx.execute(
        sql`SELECT 1 FROM studio_assets WHERE object_key=${key} AND user_id<>${userId} LIMIT 1`,
      )) as any[];
      if (shared.length) hold("delete_assets_referenced");
      for (const table of ["assets", "chat_files"])
        if (await exists(table)) {
          const column = table === "assets" ? "object_key" : "storage_path";
          const other = (await tx.execute(
            sql`SELECT 1 FROM ${sql.raw(table)} WHERE ${sql.raw(column)}=${key} AND project_id NOT IN (SELECT id FROM projects WHERE user_id=${userId}) LIMIT 1`,
          )) as any[];
          if (other.length) hold("delete_assets_referenced");
        }
      await outboxObjectKey(tx, userId, sql`md5(${key})::uuid`, key);
    }

    for (const table of [
      "pending_file_deletions",
      "chat_files",
      "chat_memories",
      "chat_runs",
      "chat_branch_selections",
      "chat_nodes",
      "workflow_stories",
      "workflow_generations",
      "generations",
      "assemblies",
      "jobs",
      "assets",
      "shots",
      "briefs",
      "notebooks",
    ]) {
      if (await exists(table))
        await tx.execute(
          sql`DELETE FROM ${sql.raw(table)} WHERE project_id IN (SELECT id FROM projects WHERE user_id=${userId})`,
        );
    }

    // credit_ledger.project_id is ON DELETE SET NULL, so the project row is
    // tombstoned (never deleted) and the ledger keeps its project link.
    // credit_ledger.generation_id is also ON DELETE SET NULL: deleting
    // `generations` above nulls that column on any row that has one (the
    // chat-image writers never set it). Amounts, kind, bucket, expiry,
    // description, reservation and idempotency keys, ids and user_id are
    // retained unchanged; nothing else in credit_ledger is modified here.
    await tx.execute(sql`UPDATE projects SET name='Deleted project',business_url=NULL,maps_url=NULL,product_description=NULL,
      style='deleted',format='deleted',target_duration=0,notes=NULL,status='deleted',updated_at=now() WHERE user_id=${userId}`);
  }

  if (await exists("onboarding_responses"))
    await tx.execute(sql`DELETE FROM onboarding_responses WHERE user_id=${userId}`);
  // billing_settings contains provider identities and credit_ledger is money.
  // Keep them with other financial records; disable dormant reload intent.
  if (await exists("billing_settings"))
    await tx.execute(
      sql`UPDATE billing_settings SET auto_reload_enabled=false,auto_reload_armed=false WHERE user_id=${userId}`,
    );
}

async function deleteUserContentTx(tx: any, userId: string): Promise<string[]> {
  await purgeLegacyContent(tx, userId);
  const objectKeys: string[] = [];
  const queued = new Set<string>();
  const queueKey = async (rowIdExpr: ReturnType<typeof sql>, key: string) => {
    if (!key || queued.has(key)) return; // unique object keys; clean outbox
    queued.add(key);
    objectKeys.push(key);
    await outboxObjectKey(tx, userId, rowIdExpr, key);
  };
  const uuidId = (id: string) => sql`${id}::uuid`;
  const keyId = (key: string) => sql`md5(${key})::uuid`;

  // ---- PHASE 1: capture every key BEFORE any cascade ----
  const assets = (await tx.execute(sql`
    SELECT id, object_key FROM studio_assets WHERE user_id = ${userId}`)) as any[];
  const compose = (await tx.execute(sql`
    SELECT c.id, c.object_key FROM studio_compose_object_attempts c
    JOIN studio_node_runs r ON r.id = c.run_id
    WHERE r.user_id = ${userId}`)) as any[];
  const vedOutputs = (await tx.execute(sql`
    SELECT object_key FROM studio_ved_object_attempts WHERE user_id = ${userId}`)) as any[];
  const contents = (await tx.execute(sql`
    SELECT id, object_key FROM studio_ved_font_contents WHERE user_id = ${userId}`)) as any[];
  const attempts = (await tx.execute(sql`
    SELECT attempt_id, object_key FROM studio_ved_font_acquire_attempts WHERE user_id = ${userId}`)) as any[];

  // Defensive foreign-reference scan : buyer copies DUPLICATE bytes to
  // copier-owned keys and studio_assets.object_key is globally UNIQUE, so no
  // other user's row can carry this user's keys. Prove it in-tx and FAIL
  // CLOSED if any surviving row references these keys - nothing is deleted
  // rather than assuming all historical copies are safe.
  {
    const foreign = (await tx.execute(
      sql`SELECT 1 AS one FROM studio_assets a WHERE a.user_id <> ${userId} AND EXISTS (SELECT 1 FROM studio_assets mine WHERE mine.user_id = ${userId} AND mine.object_key = a.object_key) LIMIT 1`,
    )) as any[];
    const hit = Array.isArray(foreign) ? foreign[0] : (foreign as any)?.rows?.[0];
    if (hit)
      throw new BillingError(
        "delete_assets_referenced",
        "他ユーザーのコンテンツから参照されているため、現時点では削除できません。サポートにお問い合わせください。",
        409,
      );
  }

  // ---- PHASE 2: dependency-ordered row deletes ----
  // Compose attempts first: run deletion would SET NULL run_id and orphan
  // the attribution. Attempts already NULL are the sweep machinery's
  // orphans, not this flow's.
  for (const c of compose) await queueKey(uuidId(String(c.id)), String(c.object_key));
  if (compose.length) {
    await tx.execute(sql`
      DELETE FROM studio_compose_object_attempts
      WHERE run_id IN (SELECT id FROM studio_node_runs WHERE user_id = ${userId})`);
  }

  await tx.execute(sql`DELETE FROM studio_sound_favorites WHERE owner_id=${userId}`);
  // Font refs: content_id -> contents is RESTRICT; refs also cascade from
  // workflows - explicit delete keeps ordering deterministic.
  await tx.delete(studioVedFontRefs).where(eq(studioVedFontRefs.userId, userId));
  // Owned workflows: publications (and their font publication pins) cascade,
  // node runs cascade, attached asset rows cascade.
  await tx.delete(studioWorkflows).where(eq(studioWorkflows.ownerId, userId));
  // Render jobs: terminal-only (blockers); font job pins cascade from them.
  await tx.delete(studioVedRenderJobs).where(eq(studioVedRenderJobs.userId, userId));
  // VED render outputs: manifest rows carry R2 keys under an audit user_id
  // and are key-addressed (no uuid id) - deterministic md5 id in the outbox.
  for (const o of vedOutputs) await queueKey(keyId(String(o.object_key)), String(o.object_key));
  await tx.execute(sql`DELETE FROM studio_ved_object_attempts WHERE user_id = ${userId}`);
  await tx.delete(studioVideoEditProjects).where(eq(studioVideoEditProjects.ownerId, userId));
  await tx.delete(studioNodeRuns).where(eq(studioNodeRuns.userId, userId));
  // Polymorphic holds/pins have no resource FK: surviving foreign/orphan
  // references must refuse deletion before any owned asset key is queued.
  for (const a of assets) {
    const held = (await tx.execute(sql`SELECT 1 AS one WHERE
      EXISTS(SELECT 1 FROM studio_ved_history_holds WHERE kind='asset' AND ref_id=${a.id}::uuid)`)) as any[];
    if (held.length)
      throw new BillingError(
        "delete_assets_referenced",
        "保持中のコンテンツから参照されているため、現在アカウントを削除できません。",
        409,
      );
  }

  // Remaining assets: uploads (workflow_id NULL) survive the workflow
  // cascade; delete all owned rows explicitly.
  for (const a of assets) await queueKey(uuidId(String(a.id)), String(a.object_key));
  await tx.delete(studioAssets).where(eq(studioAssets.userId, userId));

  // ---- PHASE 3: font contents, ownership-safe, then acquire attempts ----
  const retainedContentKeys = new Set<string>();
  for (const c of contents) {
    const referenced = (await tx.execute(sql`
      SELECT
        (SELECT 1 FROM studio_ved_font_refs WHERE content_id = ${c.id}::uuid LIMIT 1) AS ref,
        (SELECT 1 FROM studio_ved_font_publication_pins WHERE content_id = ${c.id}::uuid LIMIT 1) AS pub_pin,
        (SELECT 1 FROM studio_ved_font_job_pins WHERE content_id = ${c.id}::uuid LIMIT 1) AS job_pin,
        (SELECT 1 FROM studio_ved_history_holds WHERE kind='font' AND ref_id=${c.id}::uuid LIMIT 1) AS history_pin`)) as any[];
    if (referenced[0]?.ref || referenced[0]?.pub_pin || referenced[0]?.job_pin || referenced[0]?.history_pin) {
      // Retained by a live reference: tombstone, KEEP the bytes, and exclude
      // this key from the acquire-attempt outbox below.
      await tx.execute(sql`UPDATE studio_ved_font_contents SET state = 'tombstoned' WHERE id = ${c.id}::uuid`);
      retainedContentKeys.add(String(c.object_key));
      continue;
    }

    await queueKey(uuidId(String(c.id)), String(c.object_key));
    await tx.execute(sql`DELETE FROM studio_ved_font_contents WHERE id = ${c.id}::uuid`);
  }

  for (const a of attempts) {
    // A committed attempt can share its key with a RETAINED content row;
    // destroying those bytes would corrupt the retained reference.
    if (retainedContentKeys.has(String(a.object_key))) continue;
    await queueKey(uuidId(String(a.attempt_id)), String(a.object_key));
  }

  await tx.delete(studioVedFontAcquireAttempts).where(eq(studioVedFontAcquireAttempts.userId, userId));

  // ---- PHASE 4: moderation/telemetry ----
  // The user's own suspension row is pointless after deletion; reports THEY
  // filed keep the moderation record with reporter link AND reporter IP
  // nulled (permissible minimization - the record itself is moderation
  // history, not a financial row). Their own view-history rows go; anonymous
  // views of their workflows cascaded with the workflow rows.
  await tx.delete(studioUserSuspensions).where(eq(studioUserSuspensions.userId, userId));
  await tx
    .update(studioReports)
    .set({ reporterUserId: null, reporterIp: null })
    .where(eq(studioReports.reporterUserId, userId));
  await tx.delete(studioWorkflowViews).where(eq(studioWorkflowViews.viewerId, userId));

  return objectKeys;
}

// Auth + MCP revocation and PII scrub. The user ROW stays for financial FK
// integrity; login becomes impossible and the email is freed for re-signup.
async function revokeAuthAndScrubTx(tx: any, userId: string, email: string): Promise<void> {
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  await tx.delete(accounts).where(eq(accounts.userId, userId));
  await tx.execute(sql`UPDATE studio_billing_auxiliary_operations SET payload=payload-'email' WHERE user_id=${userId}`);
  await tx.execute(sql`DELETE FROM verification WHERE lower(identifier)=${email.toLowerCase()}
    OR lower(identifier) IN (${`email-verification-otp-${email.toLowerCase()}`},${`sign-in-otp-${email.toLowerCase()}`},${`forget-password-otp-${email.toLowerCase()}`})
    OR left(lower(identifier),length(${`change-email-otp-${email.toLowerCase()}-`}))=${`change-email-otp-${email.toLowerCase()}-`}
    OR (identifier LIKE 'reset-password:%' AND value=${userId})
    OR (identifier LIKE 'delete-account-%' AND value=${userId})`);
  // MCP (configured plugin, oauth-plugin-schema.ts): revoke the user's
  // tokens/consent NOW - not at token expiry - so connected AI clients act
  // logged-out immediately. Unshared user-registered DCR clients go too
  // (oauth_client_resource cascades on clientId).
  await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
  await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId));
  await tx.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
  const sharedCredential = (await tx.execute(sql`SELECT 1 FROM oauth_client c WHERE c.user_id=${userId}
     AND (EXISTS(SELECT 1 FROM oauth_access_token a WHERE a.client_id=c.client_id AND a.user_id IS DISTINCT FROM ${userId})
      OR EXISTS(SELECT 1 FROM oauth_refresh_token r WHERE r.client_id=c.client_id AND r.user_id<>${userId})
      OR EXISTS(SELECT 1 FROM oauth_consent o WHERE o.client_id=c.client_id AND o.user_id IS DISTINCT FROM ${userId})) LIMIT 1`)) as any[];
  if (sharedCredential.length) hold("delete_shared_client_verification_required");
  // Do not delete another account's tokens/consents to remove a shared
  // registration. Unsupported shared registrations hold the whole purge.
  await tx.execute(sql`DELETE FROM oauth_client c WHERE c.user_id=${userId}
    AND NOT EXISTS(SELECT 1 FROM oauth_access_token a WHERE a.client_id=c.client_id)
    AND NOT EXISTS(SELECT 1 FROM oauth_refresh_token r WHERE r.client_id=c.client_id)
    AND NOT EXISTS(SELECT 1 FROM oauth_consent o WHERE o.client_id=c.client_id)`);
  // A remaining shared registration is unsupported, public or confidential.
  // Never silently leave an ownerless client or disable another user's access.
  const remaining = (await tx.execute(sql`SELECT 1 FROM oauth_client WHERE user_id=${userId} LIMIT 1`)) as any[];
  if (remaining.length) hold("delete_shared_client_verification_required");
  await tx.execute(sql`DELETE FROM oauth_consent_display WHERE user_id=${userId}`);
  await tx.execute(sql`DELETE FROM studio_onboarding_surveys WHERE user_id=${userId}`);
  await tx.execute(sql`DELETE FROM studio_value_account_zones WHERE user_id=${userId}`);
  await tx.execute(sql`DELETE FROM studio_admin_memberships WHERE user_id=${userId}`);
  await tx
    .update(users)
    .set({
      email: `deleted+${userId}@deleted.invalid`,
      name: "Deleted user",
      image: null,
      emailVerified: false,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

// Combined cancellation and deletion. Renewal is stopped by scheduling; the
// account stays usable until the verified paid period has ended. No immediate
// subscription cancel, refund, invoice deletion or settlement is performed.
export type SettlementDeps = {
  getClient: () => Promise<any>;
  expectedLivemode: () => Promise<boolean> | boolean;
};

function paidPeriodActive(current: any): boolean {
  return !!current.paidThrough && new Date(current.paidThrough) > new Date();
}

async function readinessGatedMode(tx: any, userId: string, current: any): Promise<AccountDeletionFacts["actionMode"]> {
  const mode = deletionActionMode(current);
  if (mode === "verify_no_plan" && !(await contentReadiness(tx, userId))) return "blocked";
  return mode;
}

function deletionActionMode(current: any): AccountDeletionFacts["actionMode"] {
  if (current.paidThrough && new Date(current.paidThrough) > new Date()) {
    if (current.subscriptionId && current.customerId) return "paid_period_end";
    if (!current.subscriptionId && !current.customerId && current.accessSource === "manual_admin")
      return "local_period_end";
    return "blocked";
  }

  return "verify_no_plan";
}

type RequestIdentity = { requestId: string; receiptHash: string };

const REQUEST_TIMEOUT = 2_000;

async function lockRequest(tx: any, userId: string): Promise<any> {
  await assertAccountDeletionTimezone(tx);
  const owner = (await tx.execute(sql`SELECT id,email FROM "user" WHERE id=${userId} FOR UPDATE`)) as any[];
  if (!owner[0]) throw new BillingError("delete_user_missing", "アカウントが見つかりません。", 404);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('studio_account_deletion'),hashtext(${userId}))`);
  const rows = (await tx.execute(
    sql`SELECT * FROM studio_account_deletion_requests WHERE user_id=${userId} FOR UPDATE`,
  )) as any[];
  return { owner: owner[0], row: rows[0] ?? null };
}

function matches(row: any, identity: RequestIdentity): boolean {
  return !!row && String(row.request_id) === identity.requestId && row.confirm_token_hash === identity.receiptHash;
}

function hold(code = "delete_verification_pending"): never {
  throw new BillingError(code, "削除予定を確認できませんでした。アカウントは削除されていません。", 409);
}

async function assertFinancialWorkSettled(tx: any, userId: string): Promise<void> {
  throwIfBlocked(await readDeletionBlockers(tx, userId));
  // Freeze owned opt-in roots while checking potential future attribution.
  // Publish/copy paths take the same workflow row locks; NOWAIT avoids lock
  // inversion with a copy that already owns its copier's user/admission locks.
  await tx.execute(sql`SELECT id FROM studio_workflows WHERE owner_id=${userId} ORDER BY id FOR UPDATE NOWAIT`);
  await assertCreatorDeletionSettled(
    (strings: TemplateStringsArray, ...params: any[]) => tx.execute(sql(strings, ...params)),
    userId,
  );
  const connect = (await tx.execute(
    sql`SELECT 1 FROM studio_creator_connect_intents WHERE creator_id=${userId} AND account_id IS NULL LIMIT 1`,
  )) as any[];
  if (connect.length) hold("delete_connect_creation_unverified");
  const aux = (await tx.execute(
    sql`SELECT 1 FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind='cancel' AND state<>'done' LIMIT 1`,
  )) as any[];
  if (aux.length) hold("delete_billing_operation_pending");
  const pending = (await tx.execute(
    sql`SELECT 1 FROM studio_billing_checkout_intents WHERE user_id=${userId} AND status='pending' LIMIT 1`,
  )) as any[];
  if (pending.length) hold("delete_checkout_in_progress");
}

// Scheduling gate: ONLY provider-state races may hold a verified renewal
// cancellation - an in-flight plan change, an unfinished auxiliary cancel,
// or a pending checkout could rebind or mutate the very subscription being
// canceled. Financial settlement (creator earnings, payout/run/render/font
// in flight, Connect verification) and obligations NEVER hold the cancel:
// they are checked after the verified cancel at schedule-write time, and
// obligations again at execution.
async function assertSchedulingSafe(tx: any, userId: string): Promise<void> {
  const planChange = (await tx.execute(
    sql`SELECT 1 FROM studio_plan_change_requests WHERE user_id=${userId} AND status NOT IN ('finalized','expired') LIMIT 1`,
  )) as any[];
  if (planChange.length) hold("delete_plan_change_in_progress");
  const aux = (await tx.execute(
    sql`SELECT 1 FROM studio_billing_auxiliary_operations WHERE user_id=${userId} AND kind='cancel' AND state<>'done' LIMIT 1`,
  )) as any[];
  if (aux.length) hold("delete_billing_operation_pending");
  const pending = (await tx.execute(
    sql`SELECT 1 FROM studio_billing_checkout_intents WHERE user_id=${userId} AND status='pending' LIMIT 1`,
  )) as any[];
  if (pending.length) hold("delete_checkout_in_progress");
}

// Financial deletion obligations gate EXECUTION (purge) only, never the
// verified renewal cancellation: a confirmed paid request must stop renewal
// even while obligations settle, so the user is never silently charged
// another period. Execution paths call this in addition to
// assertFinancialWorkSettled; the scheduled sweep re-checks on every pass and
// resumes automatically once obligations clear.
async function assertFinancialObligationsClear(tx: any, userId: string): Promise<void> {
  const obligations =
    (await tx.execute(sql`SELECT 1 FROM studio_billing_recovery_attempts WHERE user_id=${userId} AND status='pending'
    UNION ALL SELECT 1 FROM studio_money_orders WHERE (buyer_id=${userId} OR seller_id=${userId}) AND status IN ('pending','paid_reconcile') LIMIT 1`)) as any[];
  if (obligations.length) hold("delete_obligations_pending");
  const tickets = (await tx.execute(
    sql`SELECT 1 FROM studio_billing_tickets WHERE user_id=${userId} AND status IN ('open','pending_usage') LIMIT 1`,
  )) as any[];
  if (tickets.length) hold("delete_usage_unsettled");
  // Financial holds are POST-DELETION reconciliation records: they are
  // recorded only after the deletion completed (webhook late-paid events),
  // so no live path can ever be blocked by one and they are not checked
  // here. They are resolved through the audited operator queue with a
  // verified outcome class and evidence note.
}

export async function prepareAccountDeletion(
  userId: string,
): Promise<{ prepared: true; confirmToken: string; requestId: string }> {
  await ensureAccountDeletionFenceSchema();
  return db.transaction(async (tx) => {
    const { row } = await lockRequest(tx, userId);
    if (row && !["prepared", "withdrawn"].includes(String(row.state))) hold("delete_in_progress");
    const token = mintAccountDeletionConfirmToken();
    const rows = (await tx.execute(sql`
      INSERT INTO studio_account_deletion_requests(user_id,state,timing,confirm_token_hash)
      VALUES(${userId},'prepared','period_end',${hashAccountDeletionConfirmToken(token)})
      ON CONFLICT(user_id) DO UPDATE SET state='prepared',request_id=gen_random_uuid(),
        confirm_token_hash=${hashAccountDeletionConfirmToken(token)},timing='period_end',
        provider_binding=NULL,provider_post_started=false,
        confirmation_fence_id=NULL,confirmation_fence_until=NULL,
        execute_after=NULL,scheduled_subscription_id=NULL,scheduled_period_end=NULL,
        lease_owner=NULL,lease_expires_at=NULL,
        schedule_attempts=0,last_attempt_at=NULL,next_attempt_at=NULL,
        updated_at=now(),last_error=NULL,hold_code=NULL
      WHERE studio_account_deletion_requests.state IN ('prepared','withdrawn')
      RETURNING request_id`)) as any[];
    if (!rows[0]) hold("delete_in_progress");
    return { prepared: true as const, confirmToken: token, requestId: String(rows[0].request_id) };
  });
}

function verifyProvider(sub: any, binding: any, expected: boolean): { boundary: Date; terminal: boolean } {
  const customer = typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id;
  if (
    !binding.subscriptionId ||
    !binding.customerId ||
    sub?.id !== binding.subscriptionId ||
    customer !== binding.customerId ||
    typeof sub?.livemode !== "boolean" ||
    sub.livemode !== expected ||
    expected !== binding.livemode ||
    sub?.items?.has_more !== false ||
    !Array.isArray(sub?.items?.data) ||
    sub.items.data.length !== 1
  )
    hold();
  const terminal = ["canceled", "incomplete_expired"].includes(String(sub.status));
  const paid = binding.paidThrough ? new Date(binding.paidThrough).getTime() : 0;
  const ended = Number(sub.ended_at);
  const period = Number(sub.items.data[0].current_period_end);
  // Terminal service end is not the old item's billing-interval boundary.
  // Preserve this request's frozen paid entitlement, not an unrelated old
  // immediately-cancelled subscription's still-future period_end.
  const end = terminal
    ? Math.max(Number.isFinite(paid) ? paid : 0, Number.isSafeInteger(ended) && ended > 0 ? ended * 1000 : 0)
    : period * 1000;
  if (!Number.isFinite(end) || (!terminal && (!Number.isSafeInteger(period) || period <= 0))) hold();
  return { boundary: new Date(end), terminal };
}

async function readBinding(tx: any, userId: string): Promise<any> {
  const rows = (await tx.execute(
    sql`SELECT stripe_subscription_id,stripe_test_customer_id,plan_key,plan_current_period_end,access_source FROM studio_billing_customers WHERE user_id=${userId}`,
  )) as any[];
  const r = rows[0];
  return {
    subscriptionId: r?.stripe_subscription_id ?? null,
    customerId: r?.stripe_test_customer_id ?? null,
    planKey: r?.plan_key ?? null,
    accessSource: r?.access_source ?? null,
    paidThrough: r?.plan_current_period_end ? new Date(r.plan_current_period_end).toISOString() : null,
  };
}

function sameBinding(a: any, b: any): boolean {
  return (
    !!a && !!b && (a.subscriptionId === b.subscriptionId || a.subscriptionId === null) && a.customerId === b.customerId
  );
}

async function verifyNoPlan(tx: any, userId: string, client: any, expected: boolean): Promise<any> {
  await assertFinancialWorkSettled(tx, userId);
  await assertFinancialObligationsClear(tx, userId);
  const current = await readBinding(tx, userId);
  if (current.paidThrough && new Date(current.paidThrough) > new Date()) hold("delete_paid_period_unverified");
  const pending =
    (await tx.execute(sql`SELECT 1 FROM studio_billing_pending_events WHERE state IN ('pending','replaying')
   AND (subscription_id=${current.subscriptionId ?? ""} OR payload->'data'->'object'->>'customer'=${current.customerId ?? ""}
     OR payload->'data'->'object'->'metadata'->>'userId'=${userId}) LIMIT 1`)) as any[];
  if (pending.length) hold("delete_webhook_pending");
  if (!current.customerId) {
    // All customer/session creation starts from a durable checkout intent.
    // No association plus any historical intent is ambiguous, not none.
    const intent = (await tx.execute(
      sql`SELECT 1 FROM studio_billing_checkout_intents WHERE user_id=${userId} LIMIT 1`,
    )) as any[];
    if (
      intent.length ||
      current.subscriptionId ||
      ((current.planKey || current.paidThrough) && current.accessSource !== "manual_admin")
    )
      hold("delete_paid_period_unverified");
    return { ...current, livemode: expected, kind: "none" };
  }

  let startingAfter: string | undefined;
  let foundBound = !current.subscriptionId;
  for (let page = 0; page < 2; page++) {
    const list = await client.subscriptions.list(
      {
        customer: current.customerId,
        status: "all",
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      },
      { timeout: REQUEST_TIMEOUT },
    );
    if (!Array.isArray(list?.data) || typeof list.has_more !== "boolean") hold();
    for (const sub of list.data) {
      const facts = verifyProvider(
        sub,
        { customerId: current.customerId, subscriptionId: sub.id, livemode: expected },
        expected,
      );
      if (!facts.terminal || facts.boundary > new Date()) hold("delete_paid_period_unverified");
      if (sub.id === current.subscriptionId) foundBound = true;
    }

    if (!list.has_more) {
      if (!foundBound) hold();
      return { ...current, livemode: expected, kind: "none" };
    }

    if (!list.data.length) hold();
    startingAfter = list.data[list.data.length - 1].id;
  }

  hold();
}

async function assertProviderObligationsClear(client: any, customerId: string | null): Promise<void> {
  if (!customerId) return;
  const pending = await client.invoiceItems.list(
    { customer: customerId, pending: true, limit: 1 },
    { timeout: REQUEST_TIMEOUT },
  );
  if (!Array.isArray(pending?.data) || typeof pending.has_more !== "boolean" || pending.data.length || pending.has_more)
    hold("delete_obligations_pending");
  for (const status of ["open", "draft"]) {
    const invoices = await client.invoices.list(
      { customer: customerId, status, limit: 1 },
      { timeout: REQUEST_TIMEOUT },
    );
    if (
      !Array.isArray(invoices?.data) ||
      typeof invoices.has_more !== "boolean" ||
      invoices.data.length ||
      invoices.has_more
    )
      hold("delete_obligations_pending");
  }
}

// Purge must not run unless the attribution anchor trigger and
// its exact function identity are installed (migration applies before code).
// Fail closed in the same transaction; never purge attribution-bearing
// content while lineage capture is unverified.
async function assertAttributionAnchorReady(tx: any): Promise<void> {
  const ready = (await tx.execute(sql`SELECT 1 AS one FROM pg_trigger t
   JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   JOIN pg_proc p ON p.oid=t.tgfoid
   WHERE t.tgname='studio_workflows_anchor_write' AND c.relname='studio_workflows' AND n.nspname='public'
     AND NOT t.tgisinternal AND t.tgenabled='O' AND p.proname='del_anchor_capture_v1'
     AND EXISTS(SELECT 1 FROM studio_attribution_anchor_attestation a
       WHERE a.function_name='del_anchor_capture_v1' AND a.body_md5=md5(pg_get_functiondef(p.oid)))`)) as any[];
  if (!ready.length) hold("delete_attribution_anchor_unready");
}

async function purge(tx: any, userId: string, email: string): Promise<void> {
  await assertAttributionAnchorReady(tx);
  try {
    await prepareAndAssertPaymentCleanup(tx, userId);
  } catch {
    let partial = true;
    try {
      partial = await paymentRemovalAttempted(userId);
    } catch {
      /* unknown progress is never no-effect proof */
    }

    throw new BillingError(
      partial ? "delete_payment_cleanup_incomplete" : "delete_verification_pending",
      partial
        ? "アカウントの削除は完了していません。保存済みの支払い方法がすでに削除されている場合があります。"
        : "削除に必要な確認が完了していません。アカウントは削除されていません。",
      409,
    );
  }

  await tx.execute(
    sql`UPDATE studio_account_deletion_requests SET state='deleting',lease_owner=NULL,lease_expires_at=NULL,updated_at=now() WHERE user_id=${userId}`,
  );
  await deleteUserContentTx(tx, userId);
  await revokeAuthAndScrubTx(tx, userId, email);
  await tx.execute(
    sql`UPDATE studio_workflow_attribution_anchors SET owner_deleted_at=now(),updated_at=now() WHERE owner_id=${userId} AND owner_deleted_at IS NULL`,
  );
  // Record what this deletion retains and why:
  // transaction/payout/attribution records and the minimal fence itself.
  // purge_after stays NULL until the statutory period is confirmed and
  // configured; a legal hold row overrides any future purge.
  // Record only what is actually retained for THIS user: billing rows when
  // the user has any, payout/attribution retention when rewards, balances,
  // payouts, a bound Connect account or opted-in origin anchors exist, and
  // always the minimal deletion fence itself.
  await tx.execute(sql`INSERT INTO studio_account_deletion_retained_records(user_id,category)
   SELECT ${userId},'billing_records' WHERE EXISTS(SELECT 1 FROM studio_billing_tickets WHERE user_id=${userId} UNION ALL SELECT 1 FROM studio_money_orders WHERE buyer_id=${userId} OR seller_id=${userId})
   UNION ALL SELECT ${userId},'payout_attribution' WHERE EXISTS(
     SELECT 1 FROM studio_creator_usage_rewards WHERE creator_id=${userId}
     UNION ALL SELECT 1 FROM studio_creator_balances WHERE creator_id=${userId}
     UNION ALL SELECT 1 FROM studio_creator_payouts WHERE creator_id=${userId}
     UNION ALL SELECT 1 FROM studio_workflow_attribution_anchors WHERE owner_id=${userId} AND usage_reward=true)
   UNION ALL SELECT ${userId},'deletion_fence'
   ON CONFLICT(user_id,category) DO NOTHING`);
  await tx.execute(
    sql`UPDATE studio_account_deletion_requests SET state='done',updated_at=now() WHERE user_id=${userId}`,
  );
}

// Only this wrapper accepts a browser receipt. Internal recovery uses the
// immutable stored request identity and never manufactures a bearer receipt.
export async function requestPeriodEndDeletion(
  userId: string,
  deps: SettlementDeps,
  token: string,
  expectedMode: string,
): Promise<{ scheduled?: true; effectiveAt?: string; deleted?: true }> {
  const receiptHash = hashAccountDeletionConfirmToken(token),
    fenceId = randomUUID();
  await db.transaction(async (tx) => {
    const { row } = await lockRequest(tx, userId);
    if (!row || row.confirm_token_hash !== receiptHash) hold("delete_not_prepared");
    if (row.state === "prepared") {
      // A 'blocked' gate (unready immediate path) must stop here, BEFORE resume's
      // payment cleanup (detach/deleteSource) can run for a deletion that cannot proceed.
      const gated = await readinessGatedMode(tx, userId, await readBinding(tx, userId));
      if (expectedMode !== gated || gated === "blocked") hold("delete_mode_changed");
      if (row.confirmation_fence_until && new Date(row.confirmation_fence_until) > new Date())
        hold("delete_in_progress");
      await tx.execute(
        sql`UPDATE studio_account_deletion_requests SET confirmation_fence_id=${fenceId}::uuid,confirmation_fence_until=now()+interval '2 minutes' WHERE user_id=${userId}`,
      );
    }
  });
  try {
    const current = (await db.execute(
      sql`SELECT state FROM studio_account_deletion_requests WHERE user_id=${userId}`,
    )) as any[];
    // Free setup closure now happens only at the effective purge boundary,
    // together with SetupIntent terminal checks and saved-method cleanup.
    return await resumeAccountDeletion(userId, deps, { receiptHash, expectedMode, fenceId });
  } finally {
    await db.execute(
      sql`UPDATE studio_account_deletion_requests SET confirmation_fence_id=NULL,confirmation_fence_until=NULL WHERE user_id=${userId} AND confirmation_fence_id=${fenceId}::uuid`,
    );
  }
}

async function resumeAccountDeletion(
  userId: string,
  deps: SettlementDeps,
  proof: { receiptHash?: string; requestId?: string; expectedMode?: string; fenceId?: string },
): Promise<{ scheduled?: true; effectiveAt?: string; deleted?: true }> {
  await ensureAccountDeletionFenceSchema();
  const expected = await deps.expectedLivemode();
  const client = boundedProvider(await deps.getClient());
  // Provider cleanup runs OUTSIDE the claim/purge transaction (bounded leased
  // passes); the purge transaction only asserts journal completeness. Saved
  // methods are NEVER detached before the paid boundary: cleanup runs here
  // only for the immediate no-plan path; paid period-end requests clean up at
  // execution time with a verified terminal subscription.
  const preBinding = await readBinding(db, userId);
  if (!preBinding.paidThrough || new Date(preBinding.paidThrough) <= new Date())
    await runPaymentCleanupForUser(userId, client, expected);
  const claim = await db.transaction(async (tx) => {
    const { row } = await lockRequest(tx, userId);
    if (
      !row ||
      (proof.receiptHash ? row.confirm_token_hash !== proof.receiptHash : String(row.request_id) !== proof.requestId)
    )
      hold("delete_not_prepared");
    if (
      row.state === "prepared" &&
      (!proof.fenceId ||
        String(row.confirmation_fence_id) !== proof.fenceId ||
        !row.confirmation_fence_until ||
        new Date(row.confirmation_fence_until) <= new Date())
    )
      hold("delete_not_prepared");
    if (row.state === "done") return { deleted: true, row };
    if (row.state === "pending_period_end" && row.execute_after) return { complete: true, row };
    if (!["prepared", "scheduling"].includes(String(row.state))) hold("delete_in_progress");
    if (row.lease_expires_at && new Date(row.lease_expires_at) > new Date()) hold("delete_in_progress");
    await assertSchedulingSafe(tx, userId);
    const current = await readBinding(tx, userId);
    // Only the immediate (no paid period) path needs content readiness now.
    if (!paidPeriodActive(current) && !(await contentReadiness(tx, userId)))
      hold("delete_content_verification_required");
    if (row.state === "prepared" && proof.expectedMode !== deletionActionMode(current)) hold("delete_mode_changed");
    // Immediate intent has no durable scheduler state. On any verification
    // hold the transaction rolls back to prepared, requiring a fresh click.
    if (row.state === "prepared" && (!current.paidThrough || new Date(current.paidThrough) <= new Date())) {
      const none = await verifyNoPlan(tx, userId, client, expected);
      await assertProviderObligationsClear(client, none.customerId);
      await tx.execute(
        sql`UPDATE studio_account_deletion_requests SET timing='verified_no_plan',provider_binding=${JSON.stringify(none)}::jsonb WHERE user_id=${userId}`,
      );
      const owner = (await tx.execute(sql`SELECT email FROM "user" WHERE id=${userId}`)) as any[];
      await purge(tx, userId, String(owner[0].email));
      return { deleted: true, row };
    }

    // Local/admin access has no provider renewal to stop. Keep the account
    // live until its source-recorded access boundary, under the same user's
    // period-end request. No arbitrary missing binding is treated this way.
    if (
      row.state === "prepared" &&
      !current.subscriptionId &&
      !current.customerId &&
      current.accessSource === "manual_admin"
    ) {
      const binding = { ...current, livemode: expected, kind: "local_grant" };
      await tx.execute(sql`UPDATE studio_account_deletion_requests SET state='pending_period_end',provider_binding=${JSON.stringify(binding)}::jsonb,
        execute_after=${new Date(current.paidThrough).toISOString()}::timestamptz,scheduled_subscription_id='local_admin_grant',scheduled_period_end=${new Date(current.paidThrough).toISOString()}::timestamptz,updated_at=now()
        WHERE user_id=${userId}`);
      return { complete: true, row: { ...row, execute_after: current.paidThrough } };
    }

    if (row.state === "prepared") {
      if (!current.subscriptionId || !current.customerId) hold("delete_paid_period_unverified");
      const sub = await client.subscriptions.retrieve(current.subscriptionId, {}, { timeout: REQUEST_TIMEOUT });
      verifyProvider(sub, { ...current, livemode: expected }, expected);
      if (sub.pending_update || sub.schedule) hold("delete_plan_change_in_progress");
      if (!["active", "past_due", "unpaid", "trialing", "canceled"].includes(String(sub.status))) hold();
    }

    if (row.provider_binding && !sameBinding(current, row.provider_binding)) hold();
    const binding = row.provider_binding ?? { ...current, livemode: expected, kind: "verify" };
    if (binding.livemode !== expected) hold();
    const leaseOwner = randomUUID();
    await tx.execute(sql`UPDATE studio_account_deletion_requests SET state='scheduling',
      provider_binding=COALESCE(provider_binding,${JSON.stringify(binding)}::jsonb),
      lease_owner=${leaseOwner}::uuid,lease_expires_at=now()+interval '10 minutes',updated_at=now()
      WHERE user_id=${userId} AND request_id=${row.request_id}::uuid AND confirm_token_hash=${row.confirm_token_hash}`);
    return { complete: false, row: { ...row, provider_binding: binding }, leaseOwner };
  });
  if ("deleted" in claim) return { deleted: true };
  if (claim.complete) return { scheduled: true, effectiveAt: new Date(claim.row.execute_after).toISOString() };
  const identity = { requestId: String(claim.row.request_id), receiptHash: String(claim.row.confirm_token_hash) };
  const binding = claim.row.provider_binding;
  try {
    if (!binding.subscriptionId || !binding.customerId) hold("delete_paid_period_unverified");
    let sub = await client.subscriptions.retrieve(binding.subscriptionId, {}, { timeout: REQUEST_TIMEOUT });
    let facts = verifyProvider(sub, binding, expected);
    if (sub.pending_update || sub.schedule) hold("delete_plan_change_in_progress");
    if (!facts.terminal && !["active", "past_due", "unpaid", "trialing"].includes(String(sub.status))) hold();
    if (!facts.terminal && !sub.cancel_at_period_end) {
      // POST replay keys have finite retention. Always reconcile first; a
      // timeout is unknown, not evidence that the server stopped processing.
      await db.transaction(async (tx) => {
        const { row } = await lockRequest(tx, userId);
        if (!matches(row, identity) || String(row.lease_owner) !== claim.leaseOwner || row.state !== "scheduling")
          hold("delete_in_progress");
        await tx.execute(
          sql`UPDATE studio_account_deletion_requests SET provider_post_started=true,updated_at=now() WHERE user_id=${userId}`,
        );
      });
      sub = await client.subscriptions.update(
        binding.subscriptionId,
        { cancel_at_period_end: true },
        { idempotencyKey: `studio-delete-schedule:${identity.requestId}`, timeout: REQUEST_TIMEOUT },
      );
      facts = verifyProvider(sub, binding, expected);
    }

    if (!facts.terminal && sub.cancel_at_period_end !== true) hold();
    // Store the verified paid boundary even when already elapsed. The worker
    // still requires terminal state and repeats verification under its locks.
    await db.transaction(async (tx) => {
      const { row } = await lockRequest(tx, userId);
      if (!matches(row, identity) || String(row.lease_owner) !== claim.leaseOwner || row.state !== "scheduling")
        hold("delete_in_progress");
      // Renewal cancellation is already verified above, so the schedule is
      // written now. Settlement and obligations gate only the execution pass
      // (the due-row sweep re-checks them under its own locks), which keeps
      // the written schedule withdrawable and reachable instead of parking
      // the request in scheduling retries.
      await tx.execute(sql`UPDATE studio_account_deletion_requests SET state='pending_period_end',execute_after=${facts.boundary.toISOString()}::timestamptz,
        scheduled_subscription_id=${binding.subscriptionId},scheduled_period_end=${facts.boundary.toISOString()}::timestamptz,
        lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,hold_code=NULL,updated_at=now()
        WHERE user_id=${userId} AND request_id=${identity.requestId}::uuid`);
    });
    return { scheduled: true, effectiveAt: facts.boundary.toISOString() };
  } catch (error) {
    // Preserve immutable identity and the unknown provider outcome. No failed
    // reopening and no claim that this delay proves server-side completion.
    await db.transaction(async (tx) => {
      const { row } = await lockRequest(tx, userId);
      if (!matches(row, identity) || String(row.lease_owner) !== claim.leaseOwner || row.state !== "scheduling") return;
      if (!row.provider_post_started) {
        // No provider mutation could have been sent. A refused attempt does
        // not retain authority to delete later or block future purchases.
        await tx.execute(sql`UPDATE studio_account_deletion_requests SET state='prepared',provider_binding=NULL,
          lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,hold_code=NULL,updated_at=now() WHERE user_id=${userId}`);
      } else {
        const heldCode = error instanceof BillingError ? error.code : "verification_unavailable";
        // Cancellation is confirmed only by the verified provider state that
        // writes the schedule; a held scheduling row never claims it.
        // The creator earnings barrier is evaluated ONLY at execution
        // (purge), never on this cancel path: it protects purge alone, so
        // delete_earnings_unresolved cannot be thrown during scheduling and
        // deliberately has no parking branch here (its due-phase handling is
        // the slow 6-hour re-check).
        const heldMsg =
          heldCode === "delete_connect_creation_unverified"
            ? "Held for payout account verification; renewal cancellation not yet confirmed, scheduling resumes automatically"
            : heldCode === "delete_obligations_pending"
              ? "Held for outstanding payment obligations; renewal cancellation not yet confirmed, scheduling resumes automatically"
              : "Scheduling outcome needs verification";
        // Bounded retry: attempts persist with capped exponential backoff;
        // exhaustion leaves a truthful operator-visible stalled state, never
        // an endless 1-minute retry and never a silent abandonment.
        await tx.execute(sql`UPDATE studio_account_deletion_requests SET
          schedule_attempts=schedule_attempts+1,last_attempt_at=now(),hold_code=${heldCode},
          lease_expires_at=CASE WHEN schedule_attempts+1>=10 THEN NULL ELSE now()+(INTERVAL '1 minute'*least(power(2,schedule_attempts),60)) END,
          lease_owner=CASE WHEN schedule_attempts+1>=10 THEN NULL ELSE lease_owner END,
          last_error=CASE WHEN schedule_attempts+1>=10 THEN 'Deletion scheduling needs operator review; renewal cancellation not confirmed and account intact' ELSE ${heldMsg} END,
          next_attempt_at=CASE WHEN schedule_attempts+1>=10 THEN NULL ELSE now()+(INTERVAL '1 minute'*least(power(2,schedule_attempts),60)) END,
          updated_at=now() WHERE user_id=${userId}`);
      }
    });
    throw error;
  }
}

// Withdrawal of a confirmed paid-period-end request.
// Withdrawal contract: pre-boundary only, before any execution claim, one
// conditional transition under the SAME account/request lineage fence and
// locks as the worker claim - withdrawal wins or the claim wins, never a
// read/write race. No provider mutation and no renewal resume: the verified
// cancellation stays stopped. Binds to the exact request ID, so a stale or
// retried click cannot withdraw a newer request, and a withdrawn request
// cannot be reclaimed by held/auto-resume paths (they require
// 'scheduling'/'pending_period_end'). After the boundary, after an
// execution claim, and after the tombstone the conditional update matches
// nothing and fails closed with a truthful status.
export async function withdrawAccountDeletionRequest(
  userId: string,
  requestId: string,
): Promise<{ withdrawn: true; effectiveAt: string | null }> {
  await ensureAccountDeletionFenceSchema();
  return db.transaction(async (tx) => {
    const { row } = await lockRequest(tx, userId);
    if (!row || String(row.request_id) !== String(requestId)) hold("delete_withdraw_unavailable");
    const rows =
      (await tx.execute(sql`UPDATE studio_account_deletion_requests SET state='withdrawn',lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,hold_code=NULL,updated_at=now()
      WHERE user_id=${userId} AND request_id=${requestId}::uuid AND lease_owner IS NULL
        AND ((state='pending_period_end' AND execute_after>now())
          OR (state='scheduling' AND next_attempt_at IS NULL))
      RETURNING execute_after`)) as any[];
    if (!rows[0]) hold("delete_withdraw_unavailable");
    return {
      withdrawn: true as const,
      effectiveAt: rows[0].execute_after ? new Date(rows[0].execute_after).toISOString() : null,
    };
  });
}

// User retry of a stalled scheduling request. Stalled means the bounded
// ladder set next_attempt_at NULL after 10 attempts; a retry re-arms the SAME
// verified scheduling path (the sweep re-runs resumeAccountDeletion under its
// locks) - it never skips a verification and never mutates provider state
// directly. Conditional on the exact stalled shape, so a live ladder or an
// execution claim fails closed.
export async function retryStalledAccountDeletion(userId: string, requestId: string): Promise<{ scheduled: true }> {
  await ensureAccountDeletionFenceSchema();
  return db.transaction(async (tx) => {
    const { row } = await lockRequest(tx, userId);
    if (!row || String(row.request_id) !== String(requestId)) hold("delete_not_prepared");
    const rows =
      (await tx.execute(sql`UPDATE studio_account_deletion_requests SET schedule_attempts=0,next_attempt_at=now(),lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,hold_code=NULL,updated_at=now()
      WHERE user_id=${userId} AND request_id=${requestId}::uuid AND state='scheduling' AND next_attempt_at IS NULL AND lease_owner IS NULL
      RETURNING request_id`)) as any[];
    if (!rows[0]) hold("delete_in_progress");
    return { scheduled: true as const };
  });
}

// Retention executor: purges retained records
// whose CONFIGURED purge_after has passed and that carry no legal hold.
// Only the deletion-fence category has an implemented mapping today;
// financial categories fail closed until a reviewed purge mapping lands
// with the confirmed statutory configuration. A NULL purge_after (the
// unqualified default) never purges anything.
export async function releaseRetentionLegalHold(userId: string, category: string): Promise<void> {
  await ensureAccountDeletionFenceSchema();
  await db.execute(
    sql`UPDATE studio_account_deletion_retained_records SET legal_hold=false WHERE user_id=${userId} AND category=${category} AND purged_at IS NULL`,
  );
}

export async function sweepRetentionPurges(): Promise<void> {
  await ensureAccountDeletionFenceSchema();
  const due = (await db.execute(
    sql`SELECT id,user_id,category FROM studio_account_deletion_retained_records WHERE purged_at IS NULL AND legal_hold=false AND purge_after IS NOT NULL AND purge_after<=now() ORDER BY purge_after LIMIT 5`,
  )) as any[];
  for (const r of due) {
    if (String(r.category) === "deletion_fence") {
      // The fence has done its job; removing it cannot revive anything
      // because lineage tokens and provider bindings are already gone.
      await db.execute(
        sql`DELETE FROM studio_account_deletion_requests WHERE user_id=${String(r.user_id)} AND state IN ('done','withdrawn')`,
      );
      await db.execute(
        sql`UPDATE studio_account_deletion_retained_records SET purged_at=now() WHERE id=${String(r.id)}::uuid`,
      );
    }
    // billing_records/payout_attribution stay retained: no reviewed purge
    // mapping exists until the statutory period is confirmed and configured.
  }
}

let sweepDeps: SettlementDeps | null = null;
let sweepEnabled: (() => boolean) | null = null;
let sweepRunning = false;

export function registerAccountDeletionSweep(deps: SettlementDeps, enabled: () => boolean): void {
  sweepDeps = deps;
  sweepEnabled = enabled;
}

export async function sweepAccountDeletionWork(): Promise<void> {
  if (sweepRunning || !sweepDeps || !sweepEnabled?.()) return;
  sweepRunning = true;
  const deps = sweepDeps;
  try {
    await ensureAccountDeletionFenceSchema();
    await sweepBillingAuxiliary(deps);
    await sweepAccountPaymentCleanup({ ...deps, contentReady: (id: string) => contentReadiness(db, id) }).catch(() => {
      /* payment cleanup retries next pass */
    });
    await sweepRetentionPurges().catch(() => {
      /* retention sweep retries next pass */
    });
    // Lease-free means lease_expires_at NULL (the CHECK ties owner/expires
    // together); a user retry clears both, so NULL must be eligible here.
    // A NULL next_attempt_at is a PARKED row (stalled ladder or classified
    // permanent hold) and must never be auto-selected each pass; the only
    // eligible NULL rows are fresh ones with no attempts and no error yet.
    const stale = (await db.execute(sql`SELECT user_id,request_id FROM studio_account_deletion_requests
      WHERE state='scheduling' AND (lease_expires_at IS NULL OR lease_expires_at<=now())
        AND ((next_attempt_at IS NOT NULL AND next_attempt_at<=now()) OR (next_attempt_at IS NULL AND schedule_attempts=0 AND last_error IS NULL))
      ORDER BY COALESCE(last_attempt_at,'1970-01-01'::timestamptz) ASC, updated_at ASC LIMIT 5`)) as any[];
    for (const r of stale) {
      try {
        await resumeAccountDeletion(String(r.user_id), deps, { requestId: String(r.request_id) });
      } catch {
        /* durable state is preserved; a later pass reconciles again */
      }
    }

    const due = (await db.execute(sql`SELECT user_id FROM studio_account_deletion_requests
      WHERE state='pending_period_end' AND execute_after<=now() AND ((next_attempt_at IS NOT NULL AND next_attempt_at<=now()) OR (next_attempt_at IS NULL AND schedule_attempts=0 AND last_error IS NULL))
      ORDER BY COALESCE(last_attempt_at,'1970-01-01'::timestamptz) ASC, execute_after ASC LIMIT 5`)) as any[];
    for (const item of due) {
      const userId = String(item.user_id);
      try {
        const client = boundedProvider(await deps.getClient());
        const expected = await deps.expectedLivemode();
        // Bounded leased payment cleanup OUTSIDE the execution transaction;
        // purge inside asserts the journal is complete and fails closed.
        // Readiness before any irreversible payment cleanup: a permanently unready
        // account is parked intact, with its saved methods untouched.
        if (!(await contentReadiness(db, userId))) hold("delete_content_verification_required");
        await runPaymentCleanupForUser(userId, client, expected);
        await db.transaction(async (tx) => {
          const { owner, row } = await lockRequest(tx, userId);
          if (
            !row ||
            row.state !== "pending_period_end" ||
            !row.execute_after ||
            new Date(row.execute_after) > new Date()
          )
            return;
          await assertFinancialWorkSettled(tx, userId);
          await assertFinancialObligationsClear(tx, userId);
          if (!(await contentReadiness(tx, userId))) hold("delete_content_verification_required");
          const current = await readBinding(tx, userId);
          const binding = row.provider_binding;
          if (
            !binding ||
            current.customerId !== binding.customerId ||
            (current.subscriptionId !== null && current.subscriptionId !== binding.subscriptionId) ||
            (current.paidThrough && new Date(current.paidThrough) > new Date())
          )
            hold();
          if (binding.kind === "local_grant") {
            if (current.subscriptionId || current.customerId || current.accessSource !== "manual_admin") hold();
            await verifyNoPlan(tx, userId, client, expected);
            await purge(tx, userId, String(owner.email));
            return;
          }

          const sub = await client.subscriptions.retrieve(binding.subscriptionId, {}, { timeout: REQUEST_TIMEOUT });
          const facts = verifyProvider(sub, binding, expected);
          if (facts.boundary > new Date()) {
            await tx.execute(
              sql`UPDATE studio_account_deletion_requests SET execute_after=${facts.boundary.toISOString()}::timestamptz,scheduled_period_end=${facts.boundary.toISOString()}::timestamptz,updated_at=now() WHERE user_id=${userId}`,
            );
            return;
          }

          // Do not silently cancel a resumed/renewed subscription at due time.
          // Wait for verified terminal cancellation; no new provider mutation.
          if (!facts.terminal) hold("delete_subscription_not_ended");
          // A different provider subscription also prevents deletion even if
          // a late webhook has not associated it locally yet.
          await verifyNoPlan(tx, userId, client, expected);
          await assertProviderObligationsClear(client, binding.customerId);
          await purge(tx, userId, String(owner.email));
        });
      } catch (error) {
        // Rollback leaves the live account and durable scheduled request. No
        // private provider payloads or bearer receipts go into error logs.
        const heldCode = error instanceof BillingError ? error.code : "verification_unavailable";
        // Permanent verification failures (legacy content, shared OAuth
        // clients) can never clear by retrying: park with next_attempt_at
        // NULL. The temporary earnings hold instead re-checks on a slow
        // 6-hour cadence so a later settlement (rewards paid out, balance
        // cleared) resumes deletion automatically; every held row carries
        // its typed hold_code so the operator queue shows the real reason
        // instead of free text. No payout path exists today and this copy
        // does not promise one.
        const permanent =
          heldCode === "delete_content_verification_required" ||
          heldCode === "delete_shared_client_verification_required";
        const heldMsg =
          heldCode === "delete_earnings_unresolved"
            ? "Held for creator earnings settlement; account intact; re-checks automatically"
            : permanent
              ? "Deletion permanently held for a verification that cannot complete automatically; operator review required"
              : heldCode === "delete_obligations_pending"
                ? "Held for outstanding payment obligations; resumes automatically once settled"
                : heldCode === "delete_usage_unsettled"
                  ? "Held for usage settlement; resumes automatically once settled"
                  : heldCode === "delete_billing_reconciliation_pending"
                    ? "Held for unresolved billing reconciliation; account intact; operator review required, no automatic resolution"
                    : "Verification delayed; account intact";
        // Persist the attempt with capped backoff so a permanently-held
        // request can never starve the other due rows behind it.
        await db.execute(sql`UPDATE studio_account_deletion_requests SET last_error=${heldMsg},hold_code=${heldCode},
          schedule_attempts=schedule_attempts+1,last_attempt_at=now(),
          next_attempt_at=CASE WHEN ${permanent} THEN NULL WHEN ${heldCode === "delete_earnings_unresolved"} THEN now()+interval '6 hours' ELSE now()+(INTERVAL '1 minute'*least(power(2,schedule_attempts),60)) END,
          updated_at=now() WHERE user_id=${userId} AND state='pending_period_end'`);
        console.error("account deletion held", { userId, code: heldCode });
      }
    }
  } finally {
    sweepRunning = false;
  }
}

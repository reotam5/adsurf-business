HISTORICAL CANDIDATE NOTES. Current timeout, worker-only dispatch and recovery_required semantics supersede the old 120s/failed/150s descriptions below. See CURRENT-REVISION.md. Prior proof is not fresh qualification of this revision.

# Controlled cutover and blocked-run operations

No install permission is implied. Do not unblock/repair real tickets without separate authority.

## Before cutover

1. Verify adequate Docker VM and host disk margin first. Do not build under the current 1.1 GB VM margin. Coordinate any capacity cleanup; no broad prune or data/volume deletion.
2. Pause new paid dispatch using the existing paid gate, drain old API-owned chat calls, verify none remain running. No old/new API-worker dispatch overlap.
3. Forward-integrate the reviewed candidate against current shared source. routes.ts DTO hunk is separate from SAV/media-registration hunks. Explicitly replace worker.ts if whitespace causes patch mismatch. Do not reset shared HEAD.
4. Additive migrator includes rcv-claim-migration.sql. Docker studio-migrate target now explicitly copies it. Confirm its output before starting a dispatcher.
5. API keeps STUDIO_BACKGROUND_ENABLED=1, STUDIO_EXECUTION_LOOPS_ENABLED=0. Worker background=1, role=llm internally. Same Kie/R2/managed-secret decryption root and paid gate source as API. Set STUDIO_EXECUTOR_DIRECT_DATABASE_URL to the same direct PG server/database, not a transaction pooler. One-time preflight compares DB/server/port and fails before runner start. Error reports only sanitized exception name and actionable routing guidance, not raw errors or URLs.
6. Worker plain Node ESM process, no watch; 150-second graceful stop. API/frontend hot reload remains. Re-enable paid dispatch only under existing user testing rules.

## Blocked query (read-only)

```sql
SELECT id, workflow_id, node_id, status, billing_status, usage_pending,
       reconcile_attempts, reconcile_blocked, reconcile_reason,
       reconcile_next_at, updated_at,
       (output->>'providerTerminalState' = 'success') AS completed_receipt,
       llm_terminal_intent->>'outcome' AS terminal_intent
FROM studio_node_runs
WHERE reconcile_blocked = true
  AND reconcile_reason LIKE 'llm_finalization_blocked:%'
ORDER BY updated_at;
```

Run before cutover, after cutover and after every worker restart. Compare counts/IDs and reasons; inspect worker `STUDIO LLM FINALIZATION BLOCKED` markers. A nonzero count is operator work, not proof of refund, charge, completed publication or lost provider output.

## Truthful UI behavior

Internal blocked rows stay running so approved recovery can finalize preserved bytes/intent. API DTO projects only blocked LLM finalization as failed and supplies a billing-review message. Completed-receipt case explicitly says received result retained. Known refusal/no-receipt case does not claim a result exists. Existing UI stops generating/polling and enables explicit Run. It never auto-resends. Rerun is a new generation with possible cost and remains the user's explicit choice; agents do not use it as a recovery test.

Actual isolated pixels: workflow8c1072e4-edf1-4edb-add2-b0bd2156bb9a, run0d0f06f2-62be-4729-8a71-a51533a1ac50. The failed status, red retained-result/billing-review text and enabled Run button were observed. No spinner and no automatic run. DB receipt remained preserved; no money mutation made for the screenshot.

## Build/runtime evidence

Docker studio-api target exported image sha256:8ee1c92be238b58b5f6a924d03f6cac1738ddb6a9dded29a39e847aea20ab00b, then client cancellation was reported when stopping the disk-pressure build. Running that image with network none and missing direct URL imported ESM worker successfully and reached the intended preflight failure before dispatcher start. Do not label the cancellation as a clean full build exit. Docker COPY fix is present; a full new migration-image build was not rerun under low disk.

## Capacity incident

Docker VM filled during isolated build, shared PostgreSQL entered recovery. Own build/services were stopped. Exact owned unused nonshared npm-ci cache record q0sz5g3mv2z7jhi496sxnefjf (created05:30 UTC) was pruned by ID, reclaim584.1 MB. No user images/volumes/data or broad cache prune. VM margin increased339 MB to1.1 GB. Shared DB ready log05:36:58.731 UTC and later pg_isready accepted connections; main/HIS owns independent preview API recovery check. No own workloads remain running. No more heavy builds under current margin.

## Deletion and downstream guard

Blocked LLM runs retain internal running state. The existing workflow DELETE guard still rejects every queued/running row; it is not relaxed by DTO projection. For blocked finalization the error now truthfully says result/billing review is needed and records are retained, rather than implying generation is still active. Do not bypass the guard or cascade-delete the workflow to clear an operator queue.

Failed DTO output is not rendered as completed node output: editor hydration sets outputText only inside status=succeeded branch. Downstream execution resolves succeeded runs only, so a preserved blocked receipt is not consumed as a successful answer. The observed screenshot has failed/error text and no completed answer preview. Original input prompt remains editable, as before.

Capacity gate recommendation (engineering safety margin, not a measured worst-case guarantee): before any build/cutover require at least4 GB free in Docker VM and10 GiB host free, with no parallel heavy build. Prior full target created roughly1.4 GB npm layers plus export;1.1 GB is unsafe. Remaining proven own nonshared unused cache totals about882 MB across exact IDs listed to main. Even deleting all cannot meet4 GB, so broader capacity work must be separately owned/verified, not automatic prune.

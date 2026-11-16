HISTORICAL CANDIDATE NOTES. Current timeout, worker-only dispatch and recovery_required semantics supersede the old 120s/failed/150s descriptions below. See CURRENT-REVISION.md. Prior proof is not fresh qualification of this revision.

# Durable executor and ticketless reconciliation candidate

Not installed. Branch `rcv/durable-llm-executor` is isolated from the preview.

## Contract

The API enqueues; the worker receives completed chat responses across API reloads. The worker is not watch-reloaded. A stopped worker drains its current call before exiting; the orchestrator must allow 150 seconds. A forcibly killed executor does not silently resend paid calls. When no completed receipt survived, recovery records an unknown result and pending usage.

Provider capability limits still apply. Kie chat task-status lookup did not return original response bytes for the investigated run. A worker crash before receipt persistence can still lose its answer. Streaming partial text is never successful output. OpenAI-compatible responses require `finish_reason=stop`; the Responses adapter already requires completed terminal messages.

Completed response bytes and usage are persisted before settlement. A replacement worker can finalize that receipt without calling the provider again. Dispatch claims expire and cannot be revived after expiry. Money and publication are protected under the same workflow/run locking order and a valid owner claim; publication advances the normal output epoch. A reserved advisory-lock connection bounds execution ownership across simultaneous runner processes; per-run claims remain the correctness boundary for sync LLM calls.

REC classifies a failed run as never billed only with no quote, ticket, provider task, usage, charge, output, or linked ledger evidence. Missing-ticket ambiguity remains reconcile, backs off, and becomes durably blocked at six attempts. No synthetic refund or settlement is invented.

## Controlled cutover

1. Pause new paid dispatch using the existing run gate. Let API-owned running chat calls finish; verify no old-process call remains. Do not start a worker while a pre-migration API still owns a call.
2. Apply `apps/api/src/db/rcv-claim-migration.sql` once. It is additive and idempotent. No ledger/balance data migration.
3. Build API and worker from this same commit. Canonical compose sets `STUDIO_EXECUTION_LOOPS_ENABLED=0` on API, enables background execution on worker, requires `STUDIO_EXECUTOR_DIRECT_DATABASE_URL` (direct PostgreSQL, not a transaction pooler), and sets a 150-second graceful-stop window. Image/task polling, composition, ACK and cleanup stay in the API; the worker owns sync-chat dispatch/orphan/receipt recovery only.
4. Start the worker only after the updated API is installed. Confirm one runner owner, expected gates, storage/probe configuration and queue health. Re-enable paid dispatch only under the user's existing testing rules.
5. To update execution code later, drain/rebuild/restart the worker explicitly. API/frontend development can retain hot reload without killing the active provider request. Do not enable watch on the executor.

## Verification performed in isolated internal-only network

No preview data copied: only schema, synthetic users, workflows and mock accounting. The real Kie provider was replaced by the existing development-only mock registry. API/worker/DB containers had no provider/Stripe/email secrets and an internal-only Docker network. A disposable static frontend additionally used a loopback-only published port to inspect pixels; it proxied into that private network.

- TypeScript compile passes.
- Worker claimed a queued LLM; isolated API restart mid-call preserved its original completion and one settlement.
- Real auth sign-up/sign-in, workflow-create, quote, run, run-status and history HTTP routes repeated that proof. Synthetic email verification and credit/payment fixtures were local DB data; authentication used the normal sign-in endpoint, not minted sessions.
- Worker SIGKILL before receipt: claim expired, failed/pending_usage, zero mock charge, no resend.
- Forced claim expiry while worker remained alive: old completion fenced; no output published; recovery recorded unknown outcome.
- Worker SIGKILL after durable receipt but before settlement: new executor finalized the same receipt and one mock charge, no provider dispatch.
- SIGTERM while dispatched: worker drained, original receipt succeeded, then exited.
- REC full runner cycles: evidence-free failure became `none`; ambiguous fixture reached attempt 6 and durable blocked state. Separate quote-id, ticket-id, provider-task, usage-zero, existing-charge and ledger-evidence fixtures all stayed reconcile.

Proof helpers are in this directory. They require an isolated schema and `DATABASE_URL`; never use against preview or production. Host/container names and fixture commands are intentionally local to the disposable test stack. The HTTP helper creates disposable synthetic credentials in memory and does not print cookies/passwords.

## Review notes before controlled install

- Direct ownership backend termination passed after replacing pooled reserve/release with a dedicated max-one client. Original run completed once; worker stayed alive.
- Two simultaneous new workers dispatched exactly once and settled once.
- Confirm API media/task/compose paths remain present in cutover mode; no migration of their dependencies.
- Actual isolated mock UI output pixels inspected; normal sign-in, API restart, completed original answer rendered after reload.
- Final audit: completed receipts are persisted before billing; settlement, error writes and publication require a valid claim under workflow/run locks. Empty or nonterminal provider responses remain unknown, never auto-resend. No paid calls.
- Full additive schema-ensure wrapper passed on isolated DB.

Latest cutover-mode regression: API continued its existing task-poll/refund path while its LLM dispatch was disabled. The worker alone dispatched new sync-chat runs. Composition/storage topology is unchanged, rather than moved to the worker.

Final candidate verification (7702f74 plus terminal-matrix test): normal authenticated HTTP run 696fcef4-c780-4723-97a1-da502e8c68e3 survived API restart and returned succeeded/settled/usagePending=false, one mock credit, version 1. Two workers plus terminated ownership backend completed run f833cd98-c717-4469-b95a-b35c10fb4684 once, exactly one added dispatch, both workers stayed alive. UI workflow e48aab83-d298-4933-b876-a3ae8e7d2594 rendered final text with v2 selected and v1 available. Terminal adapter matrix passed completed chat and Responses, denied length/filter/tool/missing-finish chat and incomplete Responses.

Remaining caveats: no paid-provider test, no supported Kie chat-body refetch, no guarantee for worker death before durable receipt. Full media/composition success was not retested because those executors and dependencies stay in the API unchanged; only API task failure/refund continuation was exercised in cutover mode. Controlled installation still needs parent coordination and review, direct-URL environment setup, and old API dispatch drain.

Independent review fixes and additional actual fault proofs: see REVIEW-FIXES.md, faults.sql and contention.mjs. Earlier workflow/run-lock-during-settlement descriptions above are superseded by the per-run advisory settlement fence described there.

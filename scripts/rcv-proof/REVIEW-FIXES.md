HISTORICAL CANDIDATE NOTES. Current timeout, worker-only dispatch and recovery_required semantics supersede the old 120s/failed/150s descriptions below. See CURRENT-REVISION.md. Prior proof is not fresh qualification of this revision.

# Independent review follow-up

Not installed. Shared writes, preview migrations/reloads and paid calls remain prohibited.

## Durable known-failure intent

`llm_terminal_intent` stores a definite failed outcome and its user-visible error before calling settlement. Both invalid local requests (`StudioError`) and provider refusals (`isRejection`) use this path. Recovery honors this intent and calls failed settlement, never succeeded-with-unknown-usage. Completed response receipts remain separate in output.

Observed actual DB faults in the isolated mock stack:

- Invalid request: a ticket-update trigger raised during failed settlement. Run retained durable failed intent while running. Worker was SIGKILLed, trigger fault removed, claim expired, worker restarted. Result: failed/refunded/0 charge/usagePending=false, ticket refunded, no debit rows.
- Provider refusal: `[mock-refuse]` throws a mock-specific rejection. Same trigger, SIGKILL/restart and expiry sequence. Run `ed65b878-aec1-4ca6-ac98-3338a490022d` ended failed/refunded/0 charge/usagePending=false. The trigger fault was confirmed while intent existed before killing the worker.

## Settlement and lock order

Money no longer runs while holding workflow/run row locks on the caller connection. All LLM effect writers and expired-claim reclaim share a per-run transaction advisory fence keyed by `llm:<run-id>`.

Settlement acquires that fence, checks a live owner claim, reads committed receipt/terminal intent, then calls BillingService using its own transaction. No workflow/run/user/ticket row lock is held on the fence connection. BillingService returns and releases its ticket/user row locks before final publication acquires the normal workflow-then-run row locks. Publication revalidates the owner claim under the same advisory fence. A claim that expires between money and publish defers publication to recovery, which settles idempotently from the same durable intent/receipt.

Current admission trace: `guardAdmissionAssets` obtains a user advisory lock then workflow lock; quote authorization is a separate transaction taking the user row, and a later insertion transaction rechecks workflow/version. Billing settlement itself takes ticket then user row. The old cross-connection workflow/run row locks during settlement are removed.

Observed fault: publication trigger raised a real SQL error after BillingService had committed settlement. Run `71f79122-f941-48eb-b346-e5b7438a7c91` retained original receipt with ticket settled/1 mock credit while run remained running. After removing trigger, expiring claim and restarting, recovery published identical bytes, ticket remained 1 credit and exactly one debit ledger row existed.

Observed contention: `contention.mjs` runs actual sign-up/sign-in/create/quote/run HTTP paths, holds user row on another connection until original provider response is ready, then acquires workflow in reverse order while a second actual HTTP admission is in flight. No deadlock: USER_THEN_WORKFLOW_LOCK_PASS and CONCURRENT_HTTP_ADMISSION_PASS; original run `0f43c4a1-b8a5-446d-9809-a323a6bf21cb` succeeded/settled. Another attempt correctly returned workflow_changed after epoch publication; the helper handles that safe conflict by requoting/retrying rather than suppressing it.

## Missing workflow

Actual schema FK `studio_node_runs.workflow_id -> studio_workflows.id ON DELETE CASCADE` verified by isolated transaction: selecting an existing run, deleting its workflow, then querying retained orphan count returned 0. Transaction rolled back. No endless orphan-receipt reclaim exists under this schema.

## Operations

- Current API and idle worker environment comparison returned equal nonempty Kie API key, R2 account/endpoint/bucket/region/access and secret keys, DATABASE_URL and BETTER_AUTH_SECRET. Only boolean equality/presence was printed, no values. BETTER_AUTH_SECRET is required to decrypt managed provider secrets.
- STUDIO_RUNS_ENABLED is inherited from the same env file in both services and compared equal in the current containers. It still gates paid dispatch inside runLlmQueue; neither orphan nor receipt recovery silently dispatches.
- Canonical compose now explicitly preserves API STUDIO_BACKGROUND_ENABLED=1 with STUDIO_EXECUTION_LOOPS_ENABLED=0, enabling existing API task/compose/reconciliation/cleanup loops. Worker explicitly enables background loop and sets its sync-chat role internally.
- Direct session database is checked against the app connection via current_database(), inet_server_addr(), inet_server_port(); mismatch fails closed before execution ownership. Never log credential-bearing URLs. New STUDIO_EXECUTOR_DIRECT_DATABASE_URL must target direct PostgreSQL, not a transaction pooler.
- Drain old API-owned sync calls before applying additive migration and starting worker. Shared source may have advanced; rebase/reset is not authorized. Integration must forward-merge and explicitly replace worker.ts if whitespace prevents a patch from applying.
- Canonical idle-stub comments were replaced. No live deployment has changed.
- Full schema-ensure wrapper including llm_terminal_intent passed: STUDIO_ADDITIVE_SCHEMA_DONE. TypeScript and diff checks pass.

The original limitation remains: if the executor dies before a completed receipt is persisted, Kie chat has no supported API response-body refetch. Recovery records uncertainty, never silently regenerates and never publishes partial text.

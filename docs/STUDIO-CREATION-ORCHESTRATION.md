# Remaining story-driven production orchestration

## Current verified boundary

Existing ProjectChat is the creation surface. The assistant receives approved/stale nodes and can propose required materials from the story. It cannot execute generation. Each reviewed proposal is saved independently and each image/video is quoted/submitted independently. Results return for review. Scripted full-journey acceptance does not establish autonomous material planning or live model quality.

## Next implementation

1. Structured production plan, grounded in a selected story ID/version. Each material has a stable plan-local ID, kind, concrete description, purpose, dependencies, whether generation or an existing project asset is needed, and its review boundary. No assumption every story needs a person, outfit, prop or location.
2. Validate entire plan before application: unique IDs, supported kinds, graph acyclic, references resolvable, character sheet exactly face+outfit in order, source evidence owned by the project, scene videos dependent on approved storyboard. Do not permit model-authored approvals, prices or fabricated media IDs.
3. Atomic plan acceptance resolves local IDs into persistent node IDs. No partially applied inventory and no manual save for every proposed item. Preserve prior versions and unaffected branches. Selecting a different story does not delete the old branch.
4. Dependency-ready production batches. A batch quote binds story/version, plan hash, exact nodes/versions, reference hashes, provider price-card version, per-item maximum and aggregate maximum. No model or UI instruction can spend beyond the accepted quote. Re-quote only changed work, never quietly expand a batch.
5. Durable scheduler creates eligible tasks once with stable request IDs. Independent ready materials may run together within a bounded concurrency. Character sheet waits for approved face+outfit, storyboard for approved required resources, scene video for approved storyboard. Approval pauses are in chat; scheduling and generation mechanics are not customer homework.
6. Preserve source-role gap explicitly. Original prop/location sheet templates require one base image. A plan must identify an uploaded/product reference or a separately planned base-image generation. Never send a zero-reference sheet request or invent a source. A product image from existing project evidence can be proposed, but role/ownership must be validated.
7. Generation completion updates the durable batch and review cards without a new paid planning call merely to report status. Changed sources preserve output for reconciliation and pause affected dependents. Ambiguous submit is never retried as a new paid job.
8. After required scene results are reviewed, planner prepares a populated version-bound first cut. Preserve music-rights gates and editable overlays. Offer deliberate editor entry, never expose a manual wizard as a required step.

## Acceptance

- One story accepted leads to an explicit required-material inventory without the customer listing items.
- A single approved batch never runs unquoted work and never exceeds its maximum.
- Dependency chain, partial failure, reload, process restart, duplicate acceptance, source edits during work, a late provider completion and cancelled budget quote all tested using real database transactions and scripted providers.
- Actual provider behavior is validated only after a new case-specific budget approval, never inferred from these tests.

## Implemented source boundaries

- add0fd8: whole material inventory schema, graph validation, atomic graph acceptance, read-only readiness and chat plan acceptance. No production spend/task effects.
- Next local budget module signs exact inventory/node-version/content snapshot with canonical JSON hashing, item and aggregate caps from verified price card, tenant/request/expiry binding. Tampered token, changed content, changed tenant and changed rates reject. It is a pure budget calculation and verification module, not a reservation or scheduler. Does not authorize effects by itself.
- Local pure scheduler decision module binds an accepted reservation key, derives stable per-item request IDs, bounds concurrent ready work, requires reviewed internal results, checks result media/version/origin, pauses on story/reused-source changes and ambiguous provider state. It remains read-only. There is no claim of durable enqueue or billing until transaction-backed reservation/child-task creation and settlement integration exist.

## 2026-10-29 transaction-backed batch progress (source only)

- Whole-production acceptance verifies exact signed scope, snapshot, customer, request, revision and rate card under the project lock.
- Image-only versus full production is signed explicitly. A full plan cannot start while video capability is disabled. Worker claiming independently filters disabled image/video routes.
- All child allocations are reserved in one transaction using the existing per-account bucket-aware ledger. No additional parent debit exists. Insufficient balance rolls back every child/reservation. Stable child IDs replay without another debit.
- Durable children wait for dependencies. Scheduler creates explicit internal revisions for proven reviewed upstream generation results instead of rewriting historical revisions. Other edits pause the batch.
- Cancellation marks only never-submitted waiting/queued jobs cancelled under row locks, then idempotently refunds their original reservations. Running/uncertain jobs remain for reconciliation; cancellation never pretends those costs are zero.
- Not staged yet. Real provider rates/caps/model capabilities and cumulative development budget enforcement still need verification. Existing chat aggregate review/accept UI and result-review continuation are not complete. No paid execution is authorized by merely creating a batch.

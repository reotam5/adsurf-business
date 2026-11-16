# BillingService contract (node-studio revamp) - FINAL proposal for lead/backend agreement

Semantics grounded in original user messages (phoneconv-01M602RBTSBBS730VCPCSKGPHP):
- 2026-11-02 15:16:47 "better if we don't need to do reservations" -> no credit holds.
- 2026-11-02 15:40:18 "Negative allowed, they can't generate more from negative tho" ->
  charge actual usage even into negative; new generation blocked while balance < 0.
- 2026-11-02 15:47:10 concurrency-limit question UNANSWERED -> no cap implemented.
- Payout: real JPY, 80% of fixed pack value (1 credit = 7 JPY) regardless of subscription
  discount (2026-11-04 phonemsg-01M6KNW0K71GM38B39AT6G1Y8R / phonemsg-01M6KNY8NDV9DGHSE5YQ94WXBZ).

## Helpers (import from node-billing/helpers.ts; backend consumes via DI)

quoteGeneration({userId, workflowId, nodeId, modelId, providerCredits, parametersHash})  // binding fields REQUIRED
  -> {quote:{id, credits, kieCredits, expiresAt, modelId?}}
  Estimate only. credits = ceil(providerCredits/5), min 1. No balance effect. Quote TTL 15 min.

authorizeGeneration({userId, quoteId, idempotencyKey, workflowId, nodeId, modelId, parametersHash})  // binding fields REQUIRED
  -> {ticket:{id, quoteId, status:'open'}}
  Replay FIRST: an existing ticket for idempotencyKey returns before expiry/balance checks
  (safe retry, not a new execution); key owned by another user/quote -> 409 idempotency_key_conflict.
  New authorizations: 402 balance_blocked when total balance < 0; 404 quote_not_found;
  409 quote_expired. HOLDS NO CREDITS.
  QUOTE BINDING (enforced here): strict SYMMETRIC equality - the stored quote's
  workflowId/nodeId/modelId/parametersHash must equal the authorize input exactly
  (a quote missing a value never matches a run carrying it), else 409 quote_mismatch.
  INTEGRATION REQUIREMENT (backend): /quote derives providerCredits from the server-side
  model catalog only (never request body), and /run passes workflowId/nodeId/modelId/
  parametersHash from its own server-side run context - never from the client.
  Future signup giveaway is disabled; historical signup lots and ledger entries are retained.
  NOTE: does not bound concurrent-run exposure (user question open).

settleGeneration({ticketId, outcome:'succeeded'|'failed', actualKieCredits?, providerRunId?})
  -> {settlement:{ticketId, status, creditsCharged, balance}}
  succeeded: providerRunId REQUIRED (400 missing_provider_run_id) and UNIQUE across tickets
    (409 provider_run_already_charged); requires server-derived actualKieCredits (KIE per-task
    usage output); usage unknown -> status 'pending_usage', NO charge (never a guessed bill).
    FRACTIONAL actualKieCredits ACCEPTED (API v8 LLM token rates, e.g. 0.012): charge =
    ceil(actual/5) min 1 - the SAME conversion as quotes (ceil(ceil(x)/5)==ceil(x/5), no
    double-rounding drift); exact fractional value preserved in ledger entry metadata.
    The min-1 floor applies to actuals by the WRITTEN rule (PRD 6.1 single conversion governs
    all generation; security/main 2026-11-04 - not an open policy question): micro-usage and
    zero-usage successes charge 1 credit; negative/NaN usage -> pending_usage, never a bill.
    Charge = ceil(actual/5) min 1, idempotency base gen:<providerRunId>, may go negative.
  failed: full refund of anything debited (both candidate base keys), exactly once.
  Transitions: open -> settled|refunded|pending_usage; pending_usage -> settled|refunded;
  settled -> refunded once (late failure); refunded terminal.
  providerRunId binds on first settle that carries it; later mismatch -> 409 provider_run_mismatch.

hasWorkflowPurchase(userId, workflowId) -> boolean
getBalanceSummary(userId) -> {balance, lots:{pack,plan,signupBonus}, canGenerate, purchasableBalance, creditYen:7}
getPlanState(userId) -> {planKey, storageQuotaBytes, activeUntil, cancelAtPeriodEnd}
purchaseWorkflow({workflowId, buyerId, sellerId, priceCredits}) -> {purchase, alreadyOwned, balance}
  Replay FIRST (existing entitlement returns before balance checks). 402 balance_blocked when
  total balance < 0. Debits plan->pack lots only; when bonus would cover the shortfall and the
  eligibility policy is UNRESOLVED -> 402 policy_unresolved (fail closed, no silent fixed rule);
  otherwise 402 insufficient_credits. Creator earning EXACT: priceCredits*56 tenths JPY.
ensureSignupBonus(userId) -> no-op; future onboarding giveaway removed, historical balances retained. Previously called from
  getBalanceSummary and authorize paths. NO HTTP endpoint (internal token endpoint removed).

## Routes (registerNodeBillingRoutes(app, {lookupWorkflow}))

GET  /api/studio/billing/balance            -> {balance, plan}
GET /api/studio/billing/catalog           -> packs/plans + capability DTO (UI v10): purchasesEnabled = effects gate truth (checkout route gated on the SAME flag); top-level purchaseNote when disabled; per-item available + optional purchaseNote (plans also require planCreditsConfirmed && planCreditGrantModeConfirmed; creditsApproximate when unconfirmed). Server-computed only, no client-invented flags.
POST /api/studio/billing/checkout {item}    -> EFFECT route (gated OFF). resolveCheckoutSession (webhook.ts): durable intent row committed FIRST (no external call in any tx; intent id = Stripe idempotency key). A live pending intent is REUSED, never locally expired on a timer: same item -> continue the SAME open session (no duplicate charge path); different item -> old open session is EXPIRED on Stripe before a fresh intent is created; old session expired/complete verified via retrieve (plan + complete -> 409 plan_checkout_in_progress until webhook/reconcile settles). sessions.create timeout/5xx keeps the intent pending and retries with the SAME idempotency key (Stripe replays the original session); only StripeInvalidRequestError marks it failed. Active sub -> 409 plan_already_active. Plan checkout also gated on planCreditsConfirmed && planCreditGrantModeConfirmed. NOTE: a plan session somehow paid twice is recorded as skipped stale_subscription for reconcile; refunds are NOT implemented (no refund code anywhere, effects OFF - surface to user/lead if it ever occurs).
POST /api/studio/billing/webhook            -> Stripe webhook (rawBody required+verified, test secret, livemode rejected). GATE: STUDIO_BILLING_WEBHOOK_ENABLED=true required (default OFF; a configured secret alone does NOT open it). Processing in webhook.ts: no external Stripe call inside any DB transaction; every lifecycle write serialized per user under FOR NO KEY UPDATE lock with check+write in ONE transaction; canonical subscription state re-retrieved from Stripe for invoice.paid/subscription.updated/.deleted (event payload never trusted); events for a non-current subscription are recorded+skipped, never applied. invoice.paid binding: owned checkout-intent association + metadata userId/itemKey + customer match (sub+invoice vs stored) + catalog price id match on the actual line + exact amount_paid (NO amount_due fallback) + currency jpy + period ONLY from the verified line, bounded <=32d. Replay row (outcome processed|skipped + detail) written AFTER processing. Permanent validation/binding/staleness -> 200 skip + recorded for reconcile (checkout_not_paid, amount/currency/price_mismatch, unowned_subscription, subscription_binding_mismatch, stale_subscription(_event), unverifiable_period, missing_subscription, subscription_not_active). Unknown owned-intent/association -> 500 retry only while event < 1h old (commit-race window), then permanent skip. Transient/internal -> 500. No automatic grant, ever.
GET  /api/studio/billing/subscription       -> {subscription}
POST /api/studio/billing/subscription/cancel -> cancel at period end
POST /api/studio/billing/purchases {workflowId} -> buy with credits (needs lookupWorkflow dep; 501 workflow_lookup_unwired until wired). Moderation: lookupWorkflow must return status + sellerSuspended (backend injects from studio schema; billing never reads it directly); only explicit status 'active' is purchasable (canonical domain agreed with backend/security: active|suspended); missing/undefined/any other status or suspended seller -> 409 workflow_unavailable. isUserSuspended dep is REQUIRED (registration throws without it): suspended buyer -> 403 user_suspended (checked on purchases and checkout).
GET  /api/studio/billing/purchases          -> buyer's purchases
GET  /api/studio/billing/creator/earnings   -> {creator:{balanceTenthsJpy, entries}}
POST /api/studio/billing/creator/connect    -> Stripe Connect Express onboarding link (test)
POST /api/studio/billing/creator/payouts    -> 503 payouts_disabled_on_staging (always, staging)
(no internal bonus endpoint; lazy grant only)

## UNRESOLVED policies (BILLING_POLICY in catalog.ts) - fail closed, need user/main decision

1. marketplaceBonusEligible=false (unconfirmed): signup_bonus lot cannot buy paid workflows. Single flag flip when user decides.
2. planCreditsConfirmed=false: PRD shows 約165/500/1650; provisional exact values used, flagged in catalog response.
3. planCreditGrantMode='reset' (unconfirmed): provisional read of "毎月更新" (no rollover). Alternative 'accumulate' implemented.
4. Creator payout rounding/minimum/schedule: UNSET. Earnings stored exact (tenths JPY); payouts 503 on staging; no transfer ever.
5. Workflow purchase refunds: UNSET. No refund endpoint; no policy promise either way.
6. concurrentRunLimit=null: no cap; negative-block alone does not bound concurrent exposure. Gap kept visible.

## Hard guards

- Test-only Stripe: module refuses to init any client when NODE_ENV !== 'development'; livemode webhook events rejected; live secrets never read.
- Legacy credit_ledger / APP_CREDIT_YEN (0.5) never read; revamp ledger is separate, old balances not migrated or revalued.
- FKs have NO ON DELETE CASCADE: account deletion cannot wipe financial/history rows (retention policy unset; deletion is blocked while rows exist).
- Per-account serialization uses FOR NO KEY UPDATE on the user row (not FOR UPDATE): FK FOR KEY SHARE checks on buyer+seller references do not conflict, so opposing marketplace purchases cannot deadlock (verified with concurrent A->B/B->A rounds against real Postgres).
- Ledger lookups use exact idempotency keys (inArray over known lots), never LIKE - provider run ids containing _ or % cannot cross-match entries.
- Plan cycle grants always write an idempotency marker, even at delta 0: a replayed invoice.paid after the user spent credits cannot re-grant (verified).
- Concurrent settles of different users' tickets with the same providerRunId: exactly one wins, loser gets 409 provider_run_already_charged (unique index + pre-check + 23505 mapping; verified, no 500).
- Ledger append-only; idempotency keys UNIQUE; user-row FOR UPDATE serialization (legacy convention).

### Lifecycle schema notes (v4)
- studio_billing_checkout_intents: session_id now NULLABLE (row exists before the session), + status (pending|completed|expired|failed), stripe_customer_id, stripe_price_id, stripe_subscription_id (association persisted at checkout.session.completed; required by invoice.paid), expires_at, updated_at. migration.sql CREATE TABLEs edited in place - staging migrator has never run, so this is still a fresh apply, not an ALTER.
- studio_billing_stripe_events: + outcome (processed|skipped), detail (skip reason for reconcile).
- TZ CAVEAT for lead: all timestamp columns are timestamp-without-tz (legacy convention); JS Date roundtrips assume the API process runs with TZ=UTC. Either run staging API with TZ=UTC or switch columns to timestamptz (shared convention with studio schema - coordinate, not changed unilaterally).

## Verification status (v6.1 - comment/contract correction only, zero behavior change from v6)

- Full apps/api tsc --noEmit clean against base 4320fb6.
- 43/43 transactional flow checks PASS against real local Postgres (embedded-postgres in the
  worker sandbox; real migration.sql; no staging, no Stripe, no charges): bonus once/verified-only,
  quote/authorize replay + cross-key conflict, settle idempotency, negative overflow,
  balance-blocked, settled->refunded exactly once, providerRunId required/unique/race-409,
  pending_usage reconcile, policy_unresolved/insufficient/self/negative purchase gates,
  purchase replay alreadyOwned, exact tenths-JPY creator earnings, plan cycle reset/replay/
  delta-0 marker safety, 5x concurrent opposing purchases (no deadlock), quote binding 409s.
- NOT verified: live Stripe event stream, webhook signature path end-to-end (needs authorized
  test-mode setup), staging deployment, UI.

## Real-money workflow checkout (v7 addition, user 2026-11-04 18:30 verified message)

Workflow purchases use REAL MONEY, separate from generation credits. Generation credit
rules (KIE 5 -> app 1, roundup, min 1; no reservations; negative allowed) are UNCHANGED.

Tables (node-billing/money-migration.sql, additive):
- studio_money_orders: durable intent with advisory-lock idempotency, price/currency/
  version/title/seller snapshot binding, status pending|expired|paid|paid_reconcile|
  refunded|disputed, provider_checkout_session_id binding.
- studio_money_payment_events: provider_event_id PK + payload_sha256 replay binding;
  every verified event is recorded exactly once with a reconciliation_reason.
- studio_money_entitlements: UNIQUE(buyer_id, workflow_id) access grant. hasWorkflowPurchase
  checks this in addition to studio_workflow_purchases, so node-studio/access.ts (blur gate)
  needs NO change when cash grants start.

Flow: POST /api/studio/billing/workflow-checkout (auth + suspension + moderation +
self-purchase + already-owned gates) -> createMoneyIntent (core) -> dynamic-price Stripe
TEST-mode session (price_data from locked snapshot, idempotency key = order id) ->
checkout.session.completed webhook -> canonical session retrieve -> applyMoneyEvent.
charge.refunded / charge.dispute.created bind via provider_payment_id and mark the order
(refunded|disputed + access_policy_unresolved); access is NEVER auto-revoked (policy unset).

FAIL-CLOSED gates (all default OFF/unset, no env toggle supplies policy):
- Route: STUDIO_BILLING_EFFECTS_ENABLED + BILLING_POLICY.workflowCashPriceUnitConfirmed +
  workflowCashCurrencyConfirmed. Missing workflow priceJpy/version facts -> 409.
- Grant: valid paid events land in paid_reconcile (purchased_version_policy_unresolved).
  grantMoneyEntitlement() throws until moneyPurchasedVersionPolicyConfirmed = true.

OPEN USER DECISIONS (not implemented, surfaced for the user): cash price unit (seller-set
JPY vs ¥7/credit conversion), currency confirm (JPY provisional), creator cash share basis
(80/20 was credit-basis only), tax/fee handling, cash refunds, payout/KYC, migration of
existing priceCredits workflows + past credit purchases, purchased-version grant policy.

Test: node-billing/money-test.ts (37 checks against real Postgres; run with DATABASE_URL +
NODE_ENV=development tsx). Covers intent replay/binding/expiry, checkout session reuse,
webhook paid/duplicate/replay-mismatch/money-mismatch/refund arms, grant gate + idempotency,
and credit-path regressions.

## v7.1 security-review fixes (2026-11-04, review evidence kind: source; tests: real PG + fake provider)

1. Grant no longer trusts status alone: grantMoneyEntitlement(orderId, recheck) requires the
   durable reconcile reason to be exactly purchased_version_policy_unresolved (never
   late_payment / workflow_unavailable), requires NO refund/dispute event for the bound
   payment (even one recorded before the paid event), and rechecks live workflow
   moderation + buyer/seller suspension inside the grant transaction.
2. Negative payment state precedes grant: session creation sets order/user/workflow metadata
   on the payment intent, so charge.refunded / dispute events bind via the canonical PI even
   when they arrive BEFORE the paid event; the paid branch then flips the order to the
   terminal negative state (refund_or_dispute_precedes_payment), never paid_reconcile.
3. Complete/paid sessions reconcile in place (deterministic sync:<sessionId> event) and
   checkout returns 409 checkout_already_completed - the session binding is never overwritten
   and no second session is created. Expired/missing sessions expire the local order and a
   strict new intent is created (attempt-ordinal key). One session per order attempt;
   idempotency key studio-money:<orderId>.
4. Session expires_at is set from the order expiry (45-min TTL; Stripe Checkout minimum is
   30 min). Money timestamps are timestamptz.
5. Webhook paid arm: canonical metadata (kind/orderId/userId/workflowId), mode=payment and
   payment_intent are ALL verified before any write, including the null-binding heal.
6. Fractional cash prices are REFUSED (never floored).
7. Pre-migration compatibility: to_regclass probe (60s negative cache) keeps the blur-gate
   helper, webhook arms and checkout route 42P01-free while studio_money_* is absent; the
   route itself fails 503 money_schema_not_ready. The migration is applied by lead review,
   never automatically.
8. DTO: normalizeMoneyOrder maps both core (snake_case) and drizzle (camelCase) rows; the
   resume path works for both (lead qualification: original idempotency key likely prevented
   a proven double charge; this is a consistency fix + race coverage, not an inflated claim).

Stated bounds (explicit, not silent):
- Card-only: only checkout.session.completed is handled; async/delayed payment methods never
  land (a completed-but-unpaid session is a permanent skip).
- Partial refunds reconcile as money_mismatch and leave no marker on the order (fail-closed;
  refund policy is an open user decision anyway).
- Credits path (POST /purchases, currently gated OFF) does not check money orders; enabling
  both paths is an owner decision (migration question 7).
- access.ts blur gate keys on price_credits > 0 (backend-owned). A future cash-only workflow
  (price_jpy > 0, price_credits = 0) would be misclassified as free by the gate: dual-price
  blur/public-DTO review is a PRE-ACTIVATION requirement owned by lead/backend. Cash must
  never become free.
- Tests are evidence against real Postgres with a fake provider; they are unit/integration
  evidence, not user proof and not a live-Stripe run.

Test suites: money-test.ts (49 checks: core + adapter + grant + lifecycle + probe) and
route-test.ts (22 checks: Fastify + raw-body + real better-auth cookie auth + fake provider
via deps.getStripeClient/getWebhookSecret DI seams, which exist ONLY for tests).

## v7.2: grant/negative-event lock serialization (security review 2026-11-04)

grantMoneyEntitlement now takes the SAME advisory locks in the SAME order as
applyMoneyEvent before any negative-state read: advisory(buyer:workflow, 0) -> FOR UPDATE
order row -> advisory(providerPaymentId, 1). Honest guarantee: a refund/dispute event that
serialized BEFORE the grant is always visible to the grant's negative-state check, so no
grant can land after a serialized negative. A negative event that serializes AFTER a grant
is the explicit refund-after-grant policy gap (access is retained, never auto-revoked;
owner refund/revoke policy pending - pre-activation). Dispute reversal and async payment
methods remain unhandled fail-closed. Tests: T46 (committed negative blocks grant), T47
(grant serializes on the shared advisory lock).

## v7.3: schema compatibility guard (lead 2026-11-04)

The private audit fixture (media_fullworkflow_qualification) retains LEGACY studio_money_*
tables with an incompatible shape (provider_checkout_id not provider_checkout_session_id;
entitlements paid_order_id/status/revoked_at/granted_at; bigint columns). Those audit runs
are never mutated. DEV main has NO money tables.

- Runtime probe is tri-state: moneySchemaStatus() = "ready" | "absent" | "incompatible".
  "ready" requires all three tables AND the exact contract columns/types (orders 6
  discriminating columns incl. provider_checkout_session_id text + expires_at timestamptz;
  entitlements order_id uuid + workflow_version int; events payload_sha256). Any other
  combination fails closed EXACTLY like absence: blur-gate helper skips cash, webhook arms
  no-op, checkout 503 money_schema_not_ready. Positive cache forever; absent/incompatible
  60s (a reviewed apply needs no restart).
- money-migration.sql opens with a DO guard that RAISES on any legacy-shaped existing
  table instead of silently no-oping via IF NOT EXISTS. The migration is NOT a reconciler;
  a legacy shape needs an explicit human decision.
- Evidence: T45a-d + T45 - isolated legacy fixture (owned copy, audit DB untouched): probe
  incompatible, blur-gate read safe, checkout 503, migration refused with sentinel audit
  rows intact; fresh apply of the current migration -> ready.

## v7.4: full schema contract + not-ready event preservation (security 2026-11-04)

The v7.3 probe checked only 12 discriminating columns, so an exact-compatibility claim was
not true. v7.4 makes the WHOLE contract a single source of truth and closes the
not-ready acknowledgment gaps.

- money-schema-contract.ts is the single source: REQUIRED_COLUMNS (orders 18, events 12,
  entitlements 6, with information_schema data_type spellings; timestamptz = 'timestamp
  with time zone') and REQUIRED_UNIQUENESS (orders: PK id, (buyer_id,idempotency_key),
  provider_checkout_session_id; events: PK id, provider_event_id; entitlements: PK id,
  (buyer_id,workflow_id)). The runtime probe (two queries: information_schema.columns +
  pg_constraint p/u) and the money-migration.sql DO guard implement EXACTLY this list;
  update both together. A partial existing schema missing ANY required column, type, or
  uniqueness invariant now evaluates "incompatible" - fail closed, never silently lacking
  constraints (T48).
- Webhook not-ready semantics hardened: a money-CLAIMED event (session metadata
  kind=workflow_cash, or a PaymentIntent carrying money metadata, verified from the
  canonical server-retrieved PI BEFORE the probe) on an absent/incompatible schema is a
  transient error -> HTTP 500, NO stripe_events acknowledgment row, Stripe retries; it
  NEVER falls through into the pack/plan path (T43, T49, T50, W9, W11). A non-money event
  on a broken schema still processes/falls through normally (T51, W10, W12) - a legacy
  fixture never breaks credit pack delivery.
- Positive-cache regression bound is explicit: beginWorkflowCheckout, both webhook money
  arms, the grant path, and the blur-gate entitlement read all run inside schema-error
  boundaries that invalidate the probe cache on PG 42P01/42703 (cause-chain walk, drizzle
  wraps PG errors). A dropped column/table after a cached "ready" makes the first affected
  op fail truthfully and every later call re-probe to "incompatible" -> 503/500 fail
  closed; no stale-ready window beyond the op that discovers it (T52a-c).
- Evidence: T48 (missing uniqueness -> incompatible), T49/T50 (money-claimed completion/
  refund on absent schema -> transient), T51 (pack fall-through preserved), T52a-c
  (regression invalidation), W9-W12 (same over real HTTP: 500 webhook_failed + zero
  acknowledgment rows for money-claimed events; 200 for non-money). money-test.ts 63/63,
  route-test.ts 26/26, tsc clean. Real PG + fake provider, not live-Stripe proof.
  No live migrations, no activation, audit fixture untouched.

### v7.4 accepted bounds (security 2026-11-04, precision only - no code expansion)

- The contract is name/type/uniqueness, NOT exact schema: NOT NULL, column defaults,
  foreign keys, CHECK constraints, and the absence of extra columns are not verified.
  "Compatible" means the required names, types, and uniqueness invariants are present -
  nothing stronger.
- The webhook retry window is finite. If a not-ready money-claimed event outlasts
  Stripe's retries, the event is reconciled manually / from provider-side state
  (Stripe Dashboard or API re-pull); no automatic backstop exists pre-activation.
- The canonical PI retrieve on refund/dispute arms adds one extra provider call per
  negative event - including non-money events - and that call is itself subject to
  provider retry/failure behavior.
- Cache invalidation triggers only after the first actual missing-table/column failure
  (PG 42P01/42703 surfaced through an operation). A type change that does not error any
  current query is not detected until process restart (positive cache is held forever
  until an error invalidates it).

### v7.4 guard SQL fix (lead actualPG integration 2026-11-04)

The uniqueness CTE's VALUES array literals are explicitly ::text[] and the constraint
column aggregate casts attname::text (PG otherwise inferred text and array_to_string/
name[] comparison failed on ANY apply over existing tables). Verified under actual
Postgres: fresh apply PASS, immediate reapply over the correct existing schema PASS
(T53, idempotent - CTEs now execute on existing tables), legacy/incompatible shape
refusal unchanged (T45d, sentinel audit rows intact). money-test 64/64, route-test 26/26.

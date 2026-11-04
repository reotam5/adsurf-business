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
  Lazy verified-email signup bonus is granted inside authorizeGeneration and getBalanceSummary.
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
ensureSignupBonus(userId) -> lazy one-time 4 credits once emailVerified; called from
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

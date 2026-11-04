# node-studio (API worker scope)

Routes/module for the PRD revamp: React Flow node workflows, KIE execution,
publishing/marketplace/shared-link access, uploads, reports, moderation.

## Lead wiring (staging entry node-studio-server.ts)

```ts
import { registerNodeStudioRoutes, lookupStudioWorkflow } from "./node-studio/routes.js";
import * as nodeBilling from "./node-billing/helpers.js"; // payments worker module

registerNodeBillingRoutes(app, { lookupWorkflow: lookupStudioWorkflow }); // payments module, its own file
registerNodeStudioRoutes(app, { billing: nodeBilling });                  // this module
```

- `registerNodeStudioRoutes(app, { billing })` starts the studio runner loop
  (5s poll: KIE task polling, LLM queue, uncertain-start reconciliation,
  30-day media retention sweep).
- Migration: run node-billing/migration.sql first, then node-studio/migration.sql
  (lead wires both into scripts/ensure-schema.mjs; additive + idempotent only).
- Env: `STUDIO_RUNS_ENABLED=1` is REQUIRED to start runs (fail closed otherwise);
  shared `WORKFLOW_STARTS_ENABLED=0` maintenance switch also blocks. R2_* env for
  storage; KIE key via managed secret `kie-api-key` or KIE_API_KEY env;
  ADMIN_EMAILS for operator routes.

## Billing contract consumed (DI, matches node-billing/CONTRACT.md v3 FINAL)

quoteGeneration / authorizeGeneration / settleGeneration / hasWorkflowPurchase /
getPlanState. v3: authorizeGeneration takes {userId, quoteId, idempotencyKey,
workflowId, nodeId, modelId?, parametersHash} and payments enforces
409 quote_mismatch server-side; startNodeRun passes all binding fields from
server-side run context (never the client). Lead must ALSO wire
deps.isUserSuspended = access.ts isSuspended into registerNodeBillingRoutes
(buyer suspension guard) and lookupWorkflow = lookupStudioWorkflow, which now
returns status so payments fail closed on non-active workflows.

## Scope notes / honest limitations

- Executable models: image (image-models.ts registry), video Seedance 2.5,
  voice ElevenLabs TTS Turbo 2.5, sfx ElevenLabs sound-effect-v2 (schema
  corroborated across KIE openapi mirrors; canonical page is JS-rendered),
  bgm Suno via current canonical docs.kie.ai/suno-api/generate-music
  (unified jobs/createTask, model "ai-music-api/generate", input.model
  V6/V6_MINI/V6_WILD - V4/V5 discontinued), LLM (KIE OpenAI-compatible
  endpoint models only; codex-endpoint models disabled).
- STUDIO_RUNS_ENABLED gates EVERY paid dispatch path: HTTP run start AND the
  LLM runner queue. Reconcile/retention sweeps are read-only on billing and
  keep running while dispatch is disabled. Legacy data is never swept.
- Quotes require a verified server-side estimate: grok-imagine-image-to-image,
  TTS and LLM have none, so /quote returns estimate_unavailable for them until
  KIE pricing is verified (PRD requires pre-run cost display; no invented numbers).
- LLM runs settle with unknown usage -> pending_usage (never a guessed bill).
  A KIE token->credit mapping is needed for LLM charges; open policy item.
- Generated media for users without an active plan expires at 30 days (PRD 6.4).
  Plan lapse: assets with expiresAt=null get expiresAt = lapse-detection + 30
  days (prospective grace, never backdated, studio_assets only) - FLAGGED to
  lead/main for confirmation of grace semantics. Upload retention for free
  users is NOT specified in the PRD: uploads currently never expire (flagged).
- Uploads: actual byte-signature validation (mimetype alone rejected), storage
  quota enforced when getPlanState reports storageQuotaBytes > 0 (accounting
  over studio_assets; payments supplies the plan). 12MB multipart cap is lead's
  server.ts.
- Provider output downloads: https-only, public-IP DNS check, redirect
  re-validation (max 3), 512MB stream cap (SSRF/DoS guards).
- Public DTOs never serialize users.name. Public creator label is
  creator_display_name, set explicitly at publish (displayName param).
- Suspension (studio_user_suspensions) is enforced on studio mutations
  (run/upload/publish/copy). App-wide enforcement (auth hook) is lead glue.
- Signup anti-fraud (per-IP registration limit, disposable email block, PRD
  4/7.1) belongs in auth.ts (lead-owned). Proposal: Better Auth databaseHooks
  user.create.before -> check per-IP signup count (24h) against a new small
  table + disposable-domain list; lazy signup-bonus grant happens server-side
  there too (payments exposes grantSignupBonus; no public HTTP grant endpoint).

## v3 review fixes (2026-11-04, second pass)

- Copy arbitrary-asset leak closed at the source: create/save validate every
  graph assetId exists and is caller-owned (400 otherwise); copy hard-fails
  400 copy_refs_unavailable on missing refs and re-checks source ownership.
- Storage quota: withStorageQuota (per-user advisory lock + tx, array-shaped
  postgres-js result) wraps uploads, copy clones and generated-output inserts;
  unknown plan state fails CLOSED. Free users uncapped only on the gated-off
  upload path / paid-generation outputs pending policy.
- SSRF: download pinned to a DNS-verified public IP via https.request lookup
  (rebind TOCTOU closed); full reserved/multicast/CGNAT v4+v6 ranges; every
  resolved address checked; redirects re-verified (max 3); 512MB stream cap.
- LLM timeout/5xx = unknown acceptance: pending_usage, never refund-as-failed,
  never resend. Multi-output runs resume per-index; succeeded only when every
  output is stored.
- Whole background runner gated: STUDIO_BACKGROUND_ENABLED=1 required
  (default OFF for the first candidate). Paid dispatch additionally needs
  STUDIO_RUNS_ENABLED=1. Lapse sweep additionally needs
  STUDIO_PLAN_LAPSE_RETENTION_ENABLED=1 (user policy pending).
- Shared normalization (normalizeNode): catalog defaults applied before
  estimate/hash/provider payload so quote and run cannot diverge; parameters
  are never changed after quote. /quote response carries
  estimate:{providerCredits, exact, source} for UI 約-wording.
- Pricing qualification (owner pages via browser, 2026-11-04, no paid calls):
  QUALIFIED: Seedance 2.5 - owner product page kie.ai/seedance-2-5 publishes
  exact per-resolution rates (480p 17/28, 720p 38/63, 1080p 95/158 credits/s
  with/without reference-VIDEO input). We never send reference videos, so
  no-video rates apply; legacy server rates matched exactly (conflict
  resolved). Estimate = rate x duration, exact:false (beta pricing + actual
  usage settlement); duration=-1 -> estimate_unavailable.
  NOT QUALIFIED (estimate_unavailable, fail closed): voice TTS (pricing page
  family "from 6 credits/1k chars" over 2 unspecified rows; model page has
  no price; product slug unknown - kie.ai/elevenlabs-text-to-speech 404s),
  sfx (no published price; kie.ai/elevenlabs-sound-effect 404s), bgm (Suno
  family "from 0.4/request" across 20 model rows; playground-only detail),
  LLM (per-token rates published but pre-run usage unknowable), image
  (repo-registry "from" prices are the same unqualified family lower bound).
  Remaining qualification route: interactive per-row expansion on
  kie.ai/pricing (Music 31 / image tabs) or the KIE account dashboard.
- Run DTO carries billingStatus (camelCase) + storageBlocked for UI money
  labels; no faux refunded states. Storage-quota-blocked outputs: durable
  user-visible message, 15-min retry, no paid resend, no fake failure.

## v2 review fixes (2026-11-04)

Idempotent run replay validates owner/workflow/node/quote (409 idempotency_conflict);
atomic insert-claim: only the winner dispatches (no double paid tasks); settle
BEFORE terminal everywhere; billingStatus persisted (none|authorized|settled|
refunded|pending_usage|reconcile) with durable runner follow-through; upstream
inputs caller-scoped (no cross-buyer leaks); upload/text/LLM outputs propagate
downstream; copy remaps referenced assets into copier ownership; /runs/:id is
caller-or-admin only (no creator right to buyer outputs); suspension guards all
run/copy/publish/purchase paths.

## Proposed contract addition

GET /api/studio/workflows/:id/runs -> {runs: RunDto[]} (latest run per node) -
the editor needs past outputs when loading a canvas. Implemented here; flagged
to lead/UI. Non-owners see only their own runs.

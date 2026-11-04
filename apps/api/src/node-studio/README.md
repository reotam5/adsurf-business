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

## 合成プレビュー (local/ffmpeg-compose) — v12

Ticketless 0-credit local composition (payments ruling 2026-11-04: the PRD's
min-1 conversion applies only to provider-usage conversion; this path has no
provider usage, so it bypasses quoteGeneration/authorize/settle entirely and
billingStatus stays "none" for the run's whole life).

Contract (UI v11/v12 CompositionPreview):
- `clipOrder`: upstream node ids in composition order (UI-owned master order).
  Default when absent = the VISIBLE spatial order (top-to-bottom, then
  left-to-right), matching the UI's own default sort - never a hidden creation
  order. Unranked upstream nodes keep their spatial order after ranked ones.
- `clipVolume` / `clipMuted`: per-node-id volume 0..1 (default 1) / mute
  (default false). Applies to voice/SFX/BGM underlay clips AND to embedded
  video audio (lead ruling 2026-11-04).
- `audioMode`: "simultaneous" (default: all audio clips start at t=0, mixed
  under the video; audio-only outputs are a simultaneous mix) or "sequential"
  (opt-in concat). Visual output ends at the visual sum; audio is trimmed to it.
- `imageDurationSeconds` / `textDurationSeconds`: still/card duration, 0.5-60,
  default 3.
- Track mapping: video->video, image->image, voice/sfx/bgm->audio, text and
  llm (latest succeeded text output)->text title cards, upload->by asset kind.
- All inputs are caller-scoped (caller's own run outputs; uploads follow the
  same caller-or-workflow-owner ACL as resolveInputs) and re-validated at
  compose time (row exists, unstale, caller-owned, object key matches the
  start-time snapshot).

Deploy dependencies (lead):
- ffmpeg + ffprobe in the API image. The e71dec4 staging image has NEITHER;
  add verified static binaries before wiring. The server checks availability
  (`composeRuntimeAvailable`) and fails closed/honestly (503
  compose_unavailable at quote/run; queued runs wait) until present.
- `STUDIO_COMPOSE_FONT`: absolute path to a CJK-capable font file for
  drawtext title cards. Lead-verified on the disposable VPS (2026-11-04):
  /usr/share/fonts/noto/NotoSansCJK-Regular.ttc renders Japanese + newline +
  ASCII apostrophe + %{}[];:\ metacharacters ALL readable via textfile +
  expansion=none (user text is never rewritten or filter-escaped).
  Missing font + text inputs = honest compose failure, never dropped text.

Security (per 2026-11-04 review): ffmpeg/ffprobe only ever see LOCAL files
(pinned SSRF-guarded fetch into UUID names; `-protocol_whitelist file`);
container + codec allowlists reject playlists/remote delegates before ingest;
bounded inputs (count, bytes, duration, 2..8192 integer frame dims); one
compose per poll cycle, 2 threads, 30fps; wall clock = clamp(10min,
5s/output-second + 2min, 40min) with over-budget compositions rejected up
front; per-attempt temp cleanup in `finally` plus a janitor
(`sweepComposeOrphans`, studio-compose-* prefix only, 1h TTL).

### v13 review fixes (lead API12 + independent security, 2026-11-04)
- Caller-run resolution scoped to the SAME workflow (node ids repeat across workflows).
- Text is a VISUAL track end-to-end (title cards): text-only compositions produce .mp4 video, never audio-only m4a.
- Downloads: per-file cap 512MiB (kie MAX_OUTPUT_BYTES, aborts mid-stream); CUMULATIVE actual bytes counted after each download and rejected BEFORE write/probe at 2GiB.
- Disk headroom pre-check via statfs: metadata-bounded inputs + 512MiB output budget + 1GiB margin must fit tmpdir (VPS measured 5.99GB free); honest 503 otherwise. Output stat-capped at 512MiB BEFORE readFile into memory.
- Compose-time ACL mirrors start-time ACL (caller OR workflow owner) - no start-ok/compose-reject split.
- Nested preview nodes compose from their latest composed output (not silently ignored).
- mkdtemp moved inside try; a failed mkdtemp no longer strands a claimed run.
- Container magic sniff BEFORE ffprobe: playlist/delegate formats (m3u8/concat/sdp are text) never reach the parser - no local-file delegate reads during probe.
- Global render admission: pg_try_advisory_xact_lock + running-row semaphore = ONE concurrent composition across ALL API instances (not per process); crash recovery fails runs stuck "running" past wall-clock+5min.
- Backpressure (technical): max 3 queued+running compositions per user (429), so free idempotency-unique jobs cannot flood the queue.
- Idempotency loser branch binds user+workflow+node+quote(null), same shape as the paid path's replay check.
- drawtext verified against real ffmpeg: literal newline breaks the filtergraph (collapsed to spaces); ASCII apostrophe is unescapable through the option layers (mapped to ’); CJK/punctuation/%{}[];, all render literally (screenshot-verified).
- STUDIO_COMPOSE_ENABLED=1 is the LOCAL compose gate, separate from paid STUDIO_RUNS_ENABLED: authorized local testing never opens KIE-paid dispatch.

### v14 security closure (2026-11-04)
- Demuxer pinning: the magic sniff selects the ONE demuxer ffprobe/ffmpeg may
  use (`-f mov,mp4,...` forced on probe AND every `-i`), so a polyglot is never
  reinterpreted as a playlist/delegate format. Verified: local m3u8 and a
  text-renamed-.mp4 are both rejected at sniff BEFORE ffprobe runs.
- ffmpeg/ffprobe run with a SANITIZED environment (PATH/HOME/LC_ALL/
  FONTCONFIG_PATH only - process.env secrets never inherited) and cwd=workDir.
- openat-traced canary test (strace over a full compose): a canary file
  outside the workdir is NEVER opened (0 opens); no /etc/passwd, /etc/shadow
  or .env opens.
- OPEN RESIDUAL (not claimed closed): a hostile MOV with a RELATIVE external
  data reference (dref) could still resolve outside cwd on the host
  filesystem. Closing that class needs real filesystem isolation (unshare/
  nsjail bind-mount of the workdir) in the runtime image - lead dependency.
- Atomic per-user backpressure: advisory xact lock serializes inflight check
  + insert per user (max 3, 429 beyond); no check-then-insert race.
- Fenced lease: terminal updates are conditioned on status="running", so a
  crash-recovered run can never be flipped back by a late worker.
- Idempotency: replay AND loser branches bind user+workflow+node+quote+
  inputHash (current binding recomputed before replay) on BOTH the paid and
  preview paths.

### v15 fenced lease (2026-11-04, security round 3)
- Compose runs carry a LEASE TOKEN (UUID in kie_task_id, unused on this path).
  Claim writes it atomically inside the global admission tx.
- Heartbeats: every phase (per-input download/probe, post-encode, pre-upload)
  re-proves ownership (status="running" + token) and refreshes updatedAt, so
  the janitor only fences genuinely dead workers.
- Side effects are fenced, not just the terminal flip: lease gate immediately
  before putBytes; the asset row inserts inside the storage-quota tx with an
  in-transaction lease re-check; the uploaded object is deleted if the lease
  was lost mid-flight. Terminal flips bind id+status+token. A fenced-out
  worker takes the quiet ComposeLeaseLost path and touches nothing further.
- KNOWN RESIDUAL (lead dependency, not claimed closed): the heartbeat abort
  is COOPERATIVE (the worker kills its own children). An EXTERNAL janitor has
  no identity-verified kill-and-wait-before-lease-free path: before freeing
  the global lease, an external actor must kill the old process by verified
  identity and WAIT for its exit - runtime/process-manager territory
  (coordinate with lead; no runner architecture presumed approved).
  (Correction: SIGKILL DOES terminate even SIGSTOP-paused processes; the gap
  is external identity-verified kill/wait, not signal semantics.)

### v16 atomic fenced commit + explicit MOV anti-dref flags (2026-11-04)
- lead API15 race closed: the run row is taken FOR UPDATE inside the storage
  quota tx; asset insert + terminal success flip happen in the SAME tx while
  the row lock is held (janitor blocks behind it). Lease loss rolls back the
  asset row AND deletes the uploaded object. No asset-without-terminal split,
  no check-then-insert interleave.
- Periodic heartbeat (60s) spans the long encode so the janitor never fences
  a live worker; explicit lease gates remain between phases.
- MOV family: `-enable_drefs 0 -use_absolute_path 0` (canonical spellings,
  verified accepted by the actual ffmpeg/ffprobe binaries) are set EXPLICITLY
  before every MOV probe/render input - not assumed defaults.
- Fixture status, honestly: synthetic MOV dref fixtures (absolute + relative,
  external url entry + emptied mdat, crafted via atom surgery on a real mp4)
  never opened the canary EVEN WITH drefs enabled - no positive control, so
  the flags' effectiveness is NOT trace-proven. The MOV dref class remains
  OPEN pending lead's verified hostile fixtures or the locked runner.

### v17 CPU fence + demuxer-conditional flags (2026-11-04)
- AbortSignal threaded through probeInput/runCompose: children spawn DETACHED
  (own process group); on lease loss the heartbeat aborts and the WHOLE group
  is SIGKILLed. Verified on the actual binary: a 1.5s-mid-encode abort killed
  a 1080p encode immediately with ZERO lingering ffmpeg processes. The 60s
  heartbeat no longer swallows ComposeLeaseLost.
- putBytes bounded by a 120s timeout race; hung uploads cannot outlive the
  janitor window.
- Anti-dref flags are now conditional on the MOV demuxer family only - they
  are mov-demuxer AVOptions and other pinned demuxers (png_pipe, mp3, ...)
  reject them ("Option enable_drefs not found", caught in actual-flow
  retesting). Re-qualified on the actual binary: MP3 4.05s, PNG 800x600,
  MP4 2.0s probes OK; full 4-clip compose exact 7.0s.

## Operator runbook: stuck compose run recovery (INTERIM - guarded, not a blind SQL flip)

A "running" preview run older than the wall-clock budget + 5min margin BLOCKS
global compose admission (fail-closed). New quote/start requests return 503
compose_recovering (distinct from compose_unavailable) with an honest busy
message - users are never queued forever behind a dead worker.

Ownership attribution: argv alone is useless (the only path in the command
line is the workdir), so each compose run records composeHost / composePid /
composeWorkDir on its run row (internal only, stripped from the run DTO), and
the workdir name itself embeds the run id: studio-compose-<runId>-<uuid>.

Recovery procedure:
1. Read the run row: SELECT id, output->>'composeHost' AS host,
   output->>'composePid' AS pid, output->>'composeWorkDir' AS workdir
   FROM studio_node_runs WHERE id='<run-id>';
2. ON THAT HOST, verify the recorded pid is gone AND no ffmpeg/ffprobe
   process references the recorded workdir (pgrep -f studio-compose-<runId>).
   The compose worker kills its whole detached process group on abort, so a
   truly dead worker leaves zero processes. If ANY process is alive, STOP -
   the run is not stuck, admission is correctly blocking, do not touch the row.
3. Only after verified exit on the owning host:
   UPDATE studio_node_runs SET status='failed',
   error_message='compose worker lost: operator recovered after verified host/pid exit'
   WHERE id='<run-id>' AND status='running';
4. Orphaned objects under studio/<workflow>/<run>/composed.* are reclaimed by
   the aged terminal-state sweep (failed + >60min + no asset row). The sweep
   reconciles PERSISTENTLY: no pass is ever terminal, so an object that lands
   late (after any number of clean passes) is still deleted later. Clean
   passes grow the recheck cadence (60s doubling to 24h); failed deletes back
   off (30s doubling to 15min) and are retried fairly (least-recently-attempted
   first), so permanent failures can never starve new rows.

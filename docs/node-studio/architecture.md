# Node Studio architecture

Status: staging only (dev.adsurf.store), branch `revamp/node-integration`. Production
(adsurf.store) still runs the chat-led flow described in `docs/ARCHITECTURE.md`.
Route/response contract: `docs/node-studio/coordination.md`. Last verified against
source at commit d7e0228 (2026-11-06).

## What it is

Node Studio is a general-purpose, node-based AI video generation platform. Users
compose a graph of generation nodes (image, video, voice, sfx, BGM, LLM, local
composition preview, text, upload) on a canvas, run individual nodes against AI
providers, save outputs into a files library, and publish workflows to a
marketplace where other users can buy copies. Creators earn a revenue share on
sales. It is not an advertising-specific tool; the legacy ad-focused creation
flow remains in production only (see docs/ARCHITECTURE.md and the historical
docs/PRD.md).

Canonical API prefix: `/api/studio`. Auth is the existing Better Auth session
(`auth.api.getSession`); ownership and guards are enforced server-side.

## The graph

A workflow is `{ id, name, ownerId, version, graph: { nodes, edges }, visibility, priceCredits, ... }`
(`apps/api/src/node-studio/types.ts`). A node is `{ id, type, position, data }` with
`data = { label, kind, modelId?, prompt?, promptReferences?, parameters?, assetId? }`.
Edges persist `sourceHandle`/`targetHandle` — the target handle is the input *role*
on the downstream model, so connections survive model swaps. Saves use
`expectedVersion` optimistic concurrency (409 on conflict). Restricted
shared/marketplace responses never contain the graph, prompts, private URLs or run
outputs.

## Capability-driven ports (no per-model special cases)

`apps/api/src/node-studio/capabilities.ts` defines one machine-readable contract
(`CAPABILITY_CONTRACT_VERSION = 1`) consumed by socket rendering, connection
validation, contextual suggestions, persisted handle bindings and execution field
mapping. Each catalog model declares:

- `inputs`: named roles with accepted wire types (image/video/audio/text),
  min/max cardinality, required flag, ordered flag, and a machine-readable
  `mapping` to the provider field(s) the role feeds (`field`, `byCount`,
  `promptContext`, `composeClips`).
- `output`: exactly one output; utility kinds resolve per node state
  (`resolvable` from the uploaded asset or latest run).
- `exclusiveGroups` (e.g. Seedance frames XOR multimodal-reference scenarios) and
  `unsupportedModes` (documented provider modes the adapter does NOT implement;
  unsupported modes are rejected, never silently accepted).

On the web side, `apps/web/src/editor/node-definition.ts` is the OO base
(`abstract class NodeDefinition`): one subclass per node *kind*, registered in
`NODE_DEFINITIONS`. Definitions declare only kind-specific facts (label, icon,
media type, palette membership, creation hints); input ports, output type and
parameters all come from the selected model's server-declared capabilities via
`inputsFor`/`outputFor`. Unknown legacy kinds render through a generic fallback so
old graphs keep working. **Do not add branches keyed on a specific model id** —
that is the project's stated design rule.

## Catalog and providers

`catalog.ts` exposes `GET /api/studio/catalog` → `{ models, nodeTypes }`. Every
catalog entry is grounded in provider docs (citations in source comments) and
declares: kind, provider, execution mode (`kie-task`, `kie-chat`, `local-compose`,
`none`), parameter schema, capabilities and an optional estimate function. Models
with no verified price return no estimate; the quote route then answers
`estimate_unavailable` rather than inventing a number.

Current kinds/models (staging catalog): image (`gpt-4o-image`,
`grok-imagine-image-to-image` from `image-models.ts`), video
(`bytedance/seedance-2-5` plus edit/upscale/lip-sync entries), voice
(`elevenlabs/text-to-speech-turbo-2-5`), sfx (`elevenlabs/sound-effect-v2`), BGM
(`ai-music-api/generate`), LLM (`chat-models.ts`: deepseek-v4-1-flash, gpt-6.x
family), preview (`local/ffmpeg-compose`).

Node runs NEVER call a provider's wire API directly. They go through the
`GenerationProvider` interface (`providers/provider.ts`): task lifecycle
(create/poll/state/output URLs/guarded download), sync chat completions, and
usage-rate billing. Providers register in `providers/registry.ts`
(`registerProvider`); catalog models point at a provider id via
`StudioModel.provider`. Kie is the only registered provider today
(`providers/kie.ts`, unified `jobs/createTask` + `jobs/recordInfo`). A 5xx from
the provider is unknown acceptance and must throw a generic error — never
auto-resend. Unknown reported usage is never treated as 0 or guessed: settlement
goes `pending_usage`.

## Execution and runs

Per-node execution: `POST /api/studio/workflows/:id/nodes/:nodeId/quote` returns a
server-authoritative estimate (`{ quote: { id, credits, kieCredits, expiresAt } }`);
`POST .../run { quoteId, idempotencyKey }` starts the run. Runs are
`studio_node_runs` rows with status queued/running/succeeded/failed, output,
error, creditsCharged and honest billing status (`billingStatus`:
none/authorized/settled/refunded/pending_usage/reconcile — the UI labels real
money state, no faux refunds). `GET /api/studio/runs/:id` and
`GET /api/studio/workflows/:id/runs` expose status.

The local composition preview (`compose.ts`) is server-side ffmpeg over
already-produced assets: no provider calls, no quote, no charge. Inputs are
fetched server-side into UUID temp files; ffmpeg/ffprobe run with
`-protocol_whitelist file`, container/codec allowlists, `drawtext` with
`expansion=none`, validated bounded numbers, spawn without shell.

Paid dispatch is gated: `studioRunsEnabled()` requires `STUDIO_RUNS_ENABLED=1`
and `WORKFLOW_STARTS_ENABLED!=0`. Reconciliation/retention sweeps are read-only
on billing and keep running while dispatch is disabled. Agents never make paid
provider calls for testing.

## Assets, storage and the files library

Media lives in a private R2 bucket (`storage.ts`, S3-compatible client, short-lived
signed URLs; never make the bucket public). `studio_assets` rows carry provenance:
`source` (upload/generated), `acquisition_kind`, `copied_from`, run/workflow
linkage, staleness and `expires_at`. Output truth and downstream stale state are
distinct: editing a node marks downstream outputs stale rather than deleting them.

The files library lets a user keep a generated output permanently:
`POST /api/studio/assets/:id/save-to-files` copies the R2 object and inserts an
upload-shaped library row (`acquisition_kind='saved_output'`, same `expires_at`,
source row untouched, idempotent — a repeat save returns the same asset with
`deduplicated=true`). `POST /api/studio/assets/:id/reuse` feeds an existing asset
back into a graph. Admission is default-off behind env gates
(`STUDIO_FILES_LIBRARY_ENABLED` + `STUDIO_FILES_REUSE_ENABLED`,
`STUDIO_FILES_GENERATED_ONLY`); see `files-gates.ts`. The
`studio_assets_acquisition_shape_v3` check constraint (canonical
`node-studio/migration.sql`, applied by `scripts/ensure-studio-schema.mjs`)
defines the valid acquisition shapes; see the deploy runbook for the migration
discipline this requires.

## Billing (staging: Stripe TEST mode only)

`apps/api/src/node-billing` is a separate billing stack for studio workflows; its
tables use `studio_` prefixes and never collide with the legacy
`credit_ledger`/prod billing. Nominal rate 1 credit = ¥7; Kie provider credits
convert 5 → 1 app credit (ceil, min 1 applies to provider usage only). Fixed
packs: 100/300/1000 credits at ¥700/2,100/7,000. Monthly plans: 165/500/1650
credits at ¥980/2,980/9,800 with 10/30/100 GB storage. Failed generations get a
full refund; quoting is an estimate, never an upfront monetary hold; charge
actual verified provider usage once on completion; negative balance blocks new
generations but concurrent starts are not capped.

Routes: balance/catalog/checkout/webhook (`/api/studio/billing/webhook`, signed,
raw body), subscription + cancel, workflow-checkout, orders, purchases, creator
earnings/connect/payouts (Stripe Connect), admin refunds. Creator cash share:
credits × ¥7 × 80%; subscription discount is absorbed by the platform. Cash mode
requires an explicit non-null `price_jpy`; legacy credit-only prices are reported
as `legacy_credit` and never converted or presented as cash-buyable.

## Marketplace and moderation

Workflows publish with `POST /api/studio/workflows/:id/publish { visibility, priceCredits }`.
`studio_marketplace_publications` tracks listing id, published version and
fingerprint so `hasUnpublishedChanges` is honest. `GET /api/studio/marketplace`
lists publications; `GET /api/studio/shared/:id` returns restricted metadata plus
`access: anonymous | purchase_required | granted` (blur is client-side only;
content stays server-side). Reports: `POST /api/studio/shared/:id/report`
(public, rate-limited). Admin: `GET /api/studio/admin/reports`,
`POST /api/studio/admin/workflows/:id/unpublish`,
`POST /api/studio/admin/users/:id/suspend`. Public report/moderation access never
grants content access.

## Web app map

`apps/web/src/pages`: studio editor host, `explore.tsx` (marketplace), `shared.tsx`
(`/w/:id`), `library.tsx` (files), `billing.tsx`, `account.tsx`, `admin.tsx`,
`auth.tsx`, `legal.tsx`. `apps/web/src/editor`: React Flow canvas
(`editor.tsx`, `nodes.tsx`, `connection-edge.tsx`), `node-definition.ts`,
`model-ports.ts`, `model-picker.tsx`, `files-sidebar.tsx`,
`publish-dialog.tsx`, `generation-status-overlay.tsx`.

## Related

- [Extending nodes, models and providers](extending.md)
- [Staging deploy runbook](deploy-staging.md)
- [Coordination contract](coordination.md) — route/response shapes and rebuild rules

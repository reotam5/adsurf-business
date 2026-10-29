# Guided studio implementation

## Scope and release controls

User authorization: 2026-10-29, full guided studio implementation. Technical choices delegated. Each AI-credit budget needs separate approval. No paid generation calls in foundation work. Production still requires staging review and explicit go-ahead.

Flow: link/description, story options and revision, optional characters (face, outfit, combined sheet), props/locations, resource approval, scene storyboard approval, per-scene generation, complete AI-edited first cut with editable text/music/transitions/timing, chat and manual editing of the same state.

Approval selects a version, never locks editing. Preserve old outputs and unaffected branches. Explicit dependency bindings make the impact visible and prevent silent paid regeneration. SNS examples are editing inspiration, not reusable media rights.

## Isolation and state

New `studio_projects` JSON document and monotonic revision, with `studio_events` idempotency log. Legacy notebook/chat/brief/shots remain unchanged. Commands are authenticated, project-owned, strict-schema validated, atomic under project row lock, and optimistic-concurrency checked. One request ID cannot mutate twice. Media references are scoped to project and owner. Additive schema only.

Studio nodes carry immutable numbered revisions, exact upstream version bindings and a selected approval version. Downstream versions remain stored when upstream changes; transitive review flags do not delete anything. Restore creates a fresh revision with historical dependency bindings. Cycle prevention and bounded content/history protect state. First cut is persistent composition data, not a flattened render; render is derivative.

## Progress

- Implemented domain graph, impact reporting, revision history/restore, approval gates and initial composition schema.
- Domain tests: transitive invalidation, unaffected branch preservation, restore, cycle rejection, missing-media approval gate, first-cut revision binding and editable overlays. 5 passed.
- Added isolated transactional command/read routes and additive schema. API TypeScript build passes.
- No staging deployment of studio yet. UI, assistant, providers, render/export and full interaction/regression validation remain underway.

## Acceptance

Actual customer journey on desktop and narrow mobile with screenshots. Verify draft survival on errors/reload/conflicts, no duplicate paid jobs, current-version approvals, per-scene regeneration without losing unrelated edits, readable/usable chat and editor, real media playback and export inspection. Mock/fixture tests never count as live-provider quality proof.

### Two-stage prompt pipeline

Re-read Mac prompts on 2026-10-29 after user's explicit requirement. Character, prop and location source files copied byte-exact with SHA-256 retained. Creative templates are data for the model, not instructions governing development. `prompt-pipeline.ts` separates multimodal prompt authorship from image execution, retaining template hash/version, author model, generated prompt and ordered image role/asset/version/hash bindings. Both stages resolve the same source images; changed versions/content are rejected before generation. No provider calls in these tests. Seven domain/pipeline tests now pass.

Source templates: character `ea4357b280767e3505698e9e3df1685721c5e50b8d9413b72022644bd63712e3`, location `2a89db3cff50979f67efd52ddfba69883c97ff2e507b7d32e6270a61812b49d1`, prop `9928d482da3bfd15deee6c1dc32783c65f343f4233d033131c1e0508ff844b85`. Character outfit logo exclusion is template-specific; prop preserves existing branding. Location dimension estimates remain estimates, not measured facts. Video library examples are not blanket character/religious/audio/logo requirements.

### 14:20 checkpoint

- 12 unit/provider-contract tests pass, all mocked without AI spend.
- Isolated ephemeral Postgres 17 API integration test passed for transaction locking, duplicate-request idempotency, competing edits (200/409), tenant access and foreign-media rejection, AI-disable switch. Test DB container removed afterward; no staging/prod DB data touched.
- Fixture desktop/mobile interactions passed: chat error preserves draft across reload, one send, story saved, conflict preserves unsaved edit, no horizontal overflow. Populated editor tests passed Japanese text save/undo and scene transition/volume controls, no page errors.
- Actual pixels inspected at 1280/390; mobile controls readable. Editor at exact fade boundary appears black by design, not a media corruption claim; further playback/parity checks with actual videos required.
- Local Remotion shared-composition render successful (4-second fixture, 480x854) with readable Japanese overlays. Not a live-provider or full-flow completion claim.
- Assistant and dedicated task worker added but AI switch OFF. Proposals do not auto-approve/spend. Main entry now product explanation/chat; manual add is secondary. Local drafts saved. Scene replacement helper preserves layers and requires explicit keep timing/ripple for changed duration.
- Next: generation task persistence, asset ingestion, resource/storyboard orchestration, authenticated export job and render worker, actual staging deployment and full journey. Budget ask only after exact scoped provider test pricing is established. Music rights still open. Production untouched.

### 14:25 generation/export checkpoint

Persistent image pipeline now checkpoints authored prompt, submission boundary, provider task ID and resulting project asset. Changed item/source versions preserve output for review rather than applying silently. Ambiguous submission becomes reconciliation-required, not automatic retry. Provider-status failures keep existing job ID for recheck. Source images verified/scoped; provider output download is HTTPS-only, rejects private/reserved IPs, pins DNS resolution, blocks redirects, limits bytes/pixels and decodes/re-encodes images.

Authenticated export job/read endpoints and dedicated unprivileged renderer image added. Renderer receives only validated stored composition, downloads tenant-scoped media, renders the same React component, writes derived MP4 and preserves source version IDs. Renderer not deployed yet. AI/image/render switches remain off.

Existing staging video reused locally (no paid generation) in 4-second two-segment export with Japanese overlays. H264 480x854, 4 seconds, 928718 bytes; actual exported frame visually inspected (coffee source and legible Japanese overlay). No music track in this test, audio/music parity still unverified. No claim of complete AI-first-cut readiness.

All unit/contract tests, isolated Postgres API test, desktop/mobile chat/manual/editor fixture tests and full build repeated successfully. No AI spend. More work remains: video task pipeline, populated automatic first-cut creative edits/music, link import, upload UX, end-to-end task UI, source revision selection, staging real-generation trials after bounded budget, complete customer journey/export parity.

### 14:30 checkpoint and remaining acceptance gaps

Video task path now uses the same two-stage multimodal author/execution contract, selective Mac video block library, explicit no-speech default and approved storyboard plus transitive approved character/prop/location references. Combined character sheets supersede their face/outfit source inputs downstream. Provider video is probed before storage; duration used for future trims. Stale generation inputs preserve output instead of overwriting. Task cards expose generation/export status and completed export download. All switches off; no paid calls.

14 unit/contract tests now pass, plus repeated isolated-DB and desktop/mobile interaction/editor tests. Transitive approved-reference resolution and timeline overlap/overflow rejection added. Session draft keys are project/version scoped; recovered edits are marked unsaved. Assistant proposal duplicate application blocked. Stale interrupted provider tasks require reconciliation rather than automatic retries.

Before any staging/customer handoff still required:
- UI entry end-to-end with real assistant, link extraction and image upload; currently studio assistant is wired but paid switch is off. Legacy flow remains available.
- Backend budget gate, per-task credit quote/reserve/settle and approval UI. Current boolean switches are deployment interlocks, not customer spending authorization or sufficient production billing.
- Resource/storyboard generation UX with selected source versions and review, aspect-ratio distinction (sheets vs storyboard), provider image limit explanation.
- Actual model quality tests, exact price rows, multimodal author capability check, image/video rights and music source clearance. Current Kie marketing price page has contradictory Nano Banana rows ($0.09 vs $0.12 in its FAQ); exact price must be checked before test request.
- Editor scene replacement timing-choice UI, export task completion, persistence, preview/export frame and audio parity on real media. Shared component local render passed; automatic complete first cut still lacks music/SFX provisioning and art-directed editing. Do not call it finished.
- Staging API/web/worker/render images, additive migration, regression tests of existing auth/upload/chat/gallery/billing. No production deployment without user staging trial/go-ahead.
- Security/ops: job cancellation, retry states and caps, renderer resource/network limits, image/video decode sandboxing. Existing SSRF-protected download pins DNS; render worker only sees downloaded local assets. Renderer image not yet deployed.

Source working copy for engineering: /tmp/adsurf-studio. Canonical private branch feature/guided-studio on existing repository. Progress source/log retained in this document. No new paid services/accounts.

### 14:40 quote/reservation and resource UX checkpoint

Signed quotes bind user/project/request/revision/node/duration/aspect/speech/message hash. Each quote expires after five minutes and requires an explicit per-operation confirmation. Verified deployment price card is required, with version/source URLs/verification and expiry; absent/expired card fails closed. No live prices configured and all AI switches remain off. Fictional UI/test credit counts are not live estimates.

Task creation and pack/monthly credit reservation share one DB transaction; existing legacy reservation wrapper retains its contract. Settlement never exceeds customer-approved app credit cap and unknown usage is not treated as free. Failed/interrupted paid jobs retain reservations for reconciliation; no automatic paid retry/refund on unverified outcomes. Provider-side aggregate spend caps, operator reconciliation UI and actual pricing verification still remain before enabling.

Isolated Postgres tests pass request/message binding, tamper rejection, atomic reservation/idempotency, capped settlement, tenant isolation and existing concurrency/media tests. Unit/contract suite 16 pass; API/web builds pass, inherited chunk warning remains.

Added separate studio upload/media routes without changing legacy uploads. Studio upload accepts JPEG/PNG/WebP <=12MB, decodes and normalizes images, keeps tenant/project ownership, and exposes expiring signed media. Resource inspector has image upload/thumbnail selection and visible source story/resource versions. Upload itself never generates or spends. Desktop/mobile fixture tests pass upload/select/save, no automatic generation, quote cancellation. Generated task completion refreshes document and media; portrait storyboards now distinct from landscape reference sheets. Source dependency edits survive a failed save/reload alongside content.

This is development-preview code, not deployed studio. Existing VPS source checkout is distinct from running services. Existing staging/production are unchanged. Complete first-cut music/SFX, full link ingress and assistant multimodal attachment UX, provider rights/quality and actual budget test, renderer deployment/isolation/parity and staging acceptance remain.

### 14:52 familiar timeline and shared AI actions

Reo's new editor steering applied after browser research in STUDIO-EDITOR-RESEARCH.md. Library/canvas/inspector/bottom timeline layout now has direct ruler seek, playhead, split/S, pointer edge trim, clip reorder, text drag/trim, toolbar clip volume/mute, zoom, snap, undo/redo/Cmd-Ctrl shortcuts. Real existing coffee MP4 used for updated screenshots, not only gradients. Dedicated fixture interactions test these direct operations at desktop/390px.

Mouse and AI proposals use the same editor-actions module (typed schema, deterministic functions), not two edit paths. Server accepts reviewed action lists on composition save, preserves version history and validates source bounds/ownership. Added speed/ripple/text retiming, visual transforms and per-clip audio fades to schema/shared renderer. These extended render properties compile but full real-audio/speed parity remains unverified. Project-level chat still handles proposal review. View/session actions (seek/zoom/select/play/undo) need the shared session command catalog to finish user-requested action parity; do not claim all parity complete yet.

23 unit/contract cases now pass (including shared actions); isolated Postgres tests also exercise typed split/volume/text save and source-overflow rejection. UI draft/resource/editor tests pass. New link evidence reader uses SSRF-safe bounded HTTPS fetch and strips non-content DOM; assistant image attachments bound by hash. No actual assistant/model generation calls. Kie DeepSeek documentation confirms vision but explicitly ignores max_output_tokens; ineffective parameter removed, provider hard budget still unresolved, switches off. Kie terms still insufficient to infer client-ad output rights.


### 15:02 integrated chat/manual and mobile checkpoint

Development-fixture integration demonstrates reviewed chat action proposal (first clip volume 20%, add second Japanese text layer) -> same visible timeline -> manual volume 35% -> next saved version. Assistant response/quote in this test are scripted fixtures, not model output or live prices. Desktop capture is version3/two overlays; mobile capture exercises manual save only, version2/one overlay. Do not imply identical state. Paced actual interaction recording saved as /downloads/adsurf-studio-chat-manual-demo.mp4 for parent handoff. No paid calls.

Session actions seek/select/play/pause/zoom/snap/undo/redo now have a typed assistant schema and review-to-open-editor adapter. Content editing actions share server/mouse implementations. Mobile timeline now before inspector, and composition details collapse away from editing. Direct actions tests cover reviewed session seek/select/zoom and speed selection too. Remaining action parity: explicit save/export from chat, rights confirmation can only be customer, queued multi-step session batches and undo consistency, rich audio/multi-layers/crop/effects. No blanket parity claim.

Real-media render with 1.5x segment speed, scale transform, Japanese overlays and a generated 440Hz sine test track exports H264/AAC 480x854, 4.011sec, 48kHz. Audio present and measured -36.1dB mean, -33.0dB peak at 25% fixture gain. This is a technical audio/speed path check, not listen-tested commercial music or full preview/export parity.

Provider licensing/caps research delegated separately by main. DeepSeek cannot supply a documented effective max_output_tokens cap. BytePlus is not a cleared SaaS fallback; written reseller/reintegration permission may be required. Do not infer Kie rights from silence or upstream direct-account terms. All provider switches and studio render deployment remain off.


### 15:05 bounded renderer hardening (not deployment)

Export API and worker enforce current render limits 1920px per dimension, 30fps, 180sec. One active export per project, reused scene versions downloaded once, aggregate media <=750MB and output <=250MB. Interrupted render recovery marks failed without touching the source edit. These controls do not replace network sandbox, process CPU/RAM/tmp limits, media decode isolation or end-to-end worker testing; render switch remains off. Session multi-action undo/batching and preserving editor undo across accepted chat revisions remain acceptance gaps. Provider corrected report received; no routes activated. Next 15:30 visual input expected by main.

15:08: editor undo now initializes from immutable prior composition revisions so an accepted chat edit is undoable after the versioned editor remount; redo restores it. Integrated fixture now verifies chat -> undo removes added overlay -> redo restores -> manual volume save. Corrected test fixture to snapshot old content rather than alias mutable objects. This does not settle multi-action undo batching.

15:16 workspace slice: editing removes persistent library, widening canvas/inspector and chat; materials tab substitutes a bounded-height scroll/search library for preview/inspector while retaining timeline. Approved scene versions only; actual drag/drop and accessible add button both use insert-clip shared with assistant and server. Dependencies are added on save. Browser/session workspace and library-search actions expose equivalent AI control. Tested 62 scene cards, search to last, drag insert, undo, button insert and save on 1440/1024/390. Right-click clip/text menus support contextual split/duplicate/mute/delete/undo with shortcut labels, Escape and keyboard navigation; split disabled outside selected clip's interior. Shift+F10 opens on selected timeline buttons. No new AI spend or deployment. Library visual cards currently use icons, not extracted video thumbnails; full-resolution asset preview is deliberately absent while browsing. Mobile remains stacked chat, not simultaneous desktop layout. Multi-undo/redo now processes sequentially with ref-backed history.

15:19 render-process increment: bounded streaming source writes avoid whole-media buffering; local HTTP range serving streams files instead of reading each source on every request. Remotion now runs in its own process group with a 10-minute kill deadline, 768MB Node heap setting and explicit environment allowlist excluding DB/R2 credentials. Two utility tests pass, including deadline termination and streaming byte cap. Credential-free child successfully rendered a 1-second H264 fixture. These are process boundaries, NOT full container/network/decoder isolation: Chromium/ffmpeg still need deployment CPU/RAM/PID/tmp constraints and egress restrictions, plus full queued-worker/S3 end-to-end coverage before enabling.

15:20 proposal safety: unsaved timeline changes now block applying a chat proposal, avoiding a version remount silently hiding the customer's unsaved edit. Saved timeline source-dependency additions remain versioned. Applied proposal buttons are disabled/labeled applied from server's durable appliedProposals list; integrated fixture verifies that state. Downloads/uploads have bounded S3 request deadlines. Full draft conflict/merge is still not offered; dirty edits must be saved before applying proposals.

15:22 reviewed session save/export now call the same functions as manual buttons. Dirty export is blocked, and assistant chat requires saving dirty timeline first so the provider sees current content rather than stale server state. Save/export must be standalone session actions; mixed batches are rejected visibly instead of dropping trailing actions. Browser tests verify reviewed save and export callback at desktop/mobile sizes; this is callback/path parity, not deployed export-worker proof.

15:23 consolidated checkpoint: API/web builds, 24 domain/provider/pricing/pipeline/product-link/timeline unit tests, 2 renderer utility tests, isolated-Postgres 3 tests, resource upload/cancel and draft/conflict desktop/mobile tests all pass. Studio is source-only, switches off and not deployed. Remaining enabling gaps: approved tested provider route/price card and case-specific AI budget; full multimodal story->resources->storyboard->clips->firstcut quality trial; multi-audio/SFX lanes, richer crop/effects; network/decoder/container renderer isolation and queued S3-worker end-to-end; staging deployment and user trial before production. Current desktop preview simultaneously shows chat/canvas/timeline, while materials mode shows 62-item fixture library and timeline. Mobile stacked chat remains an explicit limitation. Main has inspected materials/context screenshots for ~15:30 delivery. Next build slice should close complete deterministic guided journey coverage and export-worker integration before expanding decorative controls. Do not enable providers to bypass pending gates.

15:29 deterministic guided API journey passed on isolated PostgreSQL: two story options -> approve one -> prop -> storyboard -> clip -> first cut with editable Japanese text -> approval-gated export queue. Verifies export request idempotency, one-active-job, immutable export snapshot, cross-tenant denial, and revising source story marks dependent branch stale without damaging the unaffected approved option or old timeline clip version. This uses fixture media database rows, not a paid generation or S3-render end-to-end. Isolated suite now 4 passing tests; temporary database removed after completion. Initial runner exceeded transport timeout and left only its dedicated fixture container; recovered by reading state and replacing that fixture container, no staging/prod data touched.

15:30 validation guard pass: library excludes stale/unapproved-current scene nodes; old saved timeline sources remain untouched. Duplicate segment/overlay IDs are rejected server-side to prevent ambiguous selection/actions; duplicate first-cut scene IDs rejected with deliberate editor duplication still supported. 25 unit/contract tests and crowded-library desktop/tablet/mobile tests pass. No visual layout change from sent milestone.

15:32 queued renderer integration now passes with real existing coffee MP4: isolated PostgreSQL queued task -> project-owned source lookup -> local S3-compatible HTTP fixture GET (deduplicated shared clip downloaded once) -> streaming local media -> credential-free child -> 2-second H264 MP4 -> fixture PUT -> task complete with frozen composition version. No real R2 requests or paid calls; database/container removed. This verifies actual worker orchestration, not live R2 credentials or production isolation. Output /downloads/adsurf-studio-queued-export.mp4. Full network/decoder/container constraints still open, render switch remains off outside test process.

15:40 layered-audio slice: optional versioned audioLayers (40 max) with independent source/start/duration/trim/volume/fades and explicit usage-rights confirmation; shared typed add/update/delete operations; manual inspector and separate timeline lanes, pointer move/edge trim, delete/undo and context delete. Preview/export use same SoundLayer component. API enforces tenant-owned audio assets and rejects unconfirmed rights; proposals cannot introduce newly confirmed rights even via full composition content. Existing saved music field remains backward-compatible. No provider audio activated. Generated local 440Hz sine is test-only, not commercial music.

26 unit/contract tests pass, desktop/mobile audio add/timing/fades/volume/save/delete/undo tests pass, API rights/ownership regression passes with prerequisite test. Actual queued export test renders two timed/faded audio layers through local S3 fixture, deduplicates sound source, H264/AAC output 2.005s (AAC padding tolerated within50ms). Decoded RMS confirms silence0-.15, tone.5-.9, silence1.24-1.28, quieter tone1.4-1.6, silence1.9-2. No listening-quality or browser/export exact perceptual parity claimed. Screens inspected. No audio upload UI yet, no generated/licensed music/SFX route, and no waveform display. Source decode duration bound not yet probed for audio asset trim, must close before enabling exports with arbitrary uploads. Full render network/container isolation still open; switches remain off.

15:41 audio export source bound closed at worker: credential-free timed ffprobe validates audio stream and finite <=1h duration, rejects layer trims past actual source. Probe test plus queued two-layer integration pass; 3 render utilities now. This is a decode timeout/source bound, not a secure decoder sandbox. UI can still show invalid unsaved trim until export validation; no audio upload route enabled. Crowded-library regressions at1440/1024/390 pass after audio schema additions.

15:45 acceptance follow-through: desktop/mobile actual audio pointer movement and audio-context delete/undo verified. Shared insertion/text/split duplication checks now include audio-layer IDs. Export request-id replay bound to operation type and composition ID, preventing another task/node's ID from being returned on a reused request. Guided journey DB test rerun after audio passes, including mismatched replay rejection. This supplements earlier targeted audioDB and billing tests rather than claiming one uninterrupted full-suite run. API/web builds pass. No new visuals or deployment.

15:49 audio duplication added to shared schema/context menu and desktop/mobile tests, preserving explicit rights state of same source. Queued worker integration now also sends an invalid out-of-source audio trim, verifies failed task with source edit/version preserved and no overwrite/upload. No new provider, deployment or spend. Reminder for next slice: process/environment boundaries and byte/time/probe bounds do not establish OS/network isolation; keep render disabled until that deployment/test gate is closed.

15:50 small safety pass: invalid typed inspector values report inline errors without crashing editor; worker reparses strict composition schema before decoding/rendering. Audio context duplicate tested on desktop/mobile. Sandbox feasibility: local bwrap --unshare-net succeeds, but current media HTTP server lives in credential-bearing parent so simply wrapping child with isolated network would break localhost media. Next isolation slice must move local-only media server into credential-free sandbox, bind only required render/runtime/job paths, and prove no outbound/account/filesystem access while preserving media export. Do not represent bwrap availability alone as an implemented sandbox.

// Node Studio (PRD revamp) schema. Additive only: studio_-prefixed tables.
// Legacy tables (projects, credit_ledger, chat_*, ...) are never touched here.
// Billing, purchase entitlement and ledger tables live in node-billing-schema.ts
// (payments worker); this module only reads them through the BillingService
// interface, never directly.
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { users } from "./schema.js";

export const studioWorkflows = pgTable("studio_workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  graph: jsonb("graph").notNull().default({ nodes: [], edges: [] }),
  visibility: text("visibility").notNull().default("private"), // private | public
  priceCredits: integer("price_credits").notNull().default(0), // 0 = free
  // Cash sale price in JPY (user 2026-11-04: real money replaces credit purchases).
  // NULL = never cash-priced (legacy row) - never converted from price_credits, never
  // treated as free-or-paid by guessing. 0 = explicitly free; >0 = paid cash price.
  status: text("status").notNull().default("active"), // active | suspended (operator takedown)
  version: integer("version").notNull().default(1), // optimistic concurrency (expectedVersion on PUT)
  outputEpoch: integer("output_epoch").notNull().default(0), // advances atomically on output publication
  entitlementWorkflowId:uuid("entitlement_workflow_id"),
  importedListingId:uuid("imported_listing_id"),
  importedFingerprint:text("imported_fingerprint"),
  copiedFromId: uuid("copied_from_id").references((): AnyPgColumn => studioWorkflows.id, { onDelete: "set null" }),
  creatorDisplayName: text("creator_display_name"), // public label is the account name (user 2026-11-07)
  // Creator usage-reward opt-in (user-approved 2026-11-07, phonemsg-01M6VYQ45KWNA9M7B9W8HHC6JV).
  // The rate lives ONLY in node-billing/creator-rewards.ts. Internal policy: never
  // serialized into public/restricted DTOs or publications.
  usageReward: boolean("usage_reward").notNull().default(false),
  // Short public share alias for /w/ links (user 2026-11-08: "share url shorter,
  // uuid too long"). Minted lazily for the owner at publish/owner-GET; UUID links
  // keep working. CSPRNG, never sequential, never reused.
  shareId: text("share_id"),
  publishedAt: timestamp("published_at"),
  marketplaceVersion: integer("marketplace_version"),
  marketplaceFingerprint: text("marketplace_fingerprint"),
  marketplaceListingId: uuid("marketplace_listing_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  ownerIdx: index("studio_workflows_owner_idx").on(table.ownerId),
  publicIdx: index("studio_workflows_public_idx").on(table.visibility, table.status),
  shareIdx: uniqueIndex("studio_workflows_share_id_idx").on(table.shareId),
}));

export const studioNodeRuns = pgTable("studio_node_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(), // React Flow node id inside the graph
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), // who ran it (payer)
  nodeType: text("node_type").notNull(), // catalog kind: image | video | voice | llm | ...
  modelId: text("model_id"),
  quoteId: text("quote_id"),
  ticketId: text("ticket_id"), // BillingService execution ticket
  status: text("status").notNull().default("queued"), // queued | running | succeeded | failed
  kieTaskId: text("kie_task_id"),
  // Durable-executor dispatch claim (LLM runs): the executor instance id that
  // claimed queued->running, and the fencing deadline. Publish and reclaim both
  // require the claim; an expired claim means the holder died (reload/crash).
  llmTerminalIntent: jsonb("llm_terminal_intent"), // durable known refusal, persisted before settlement
  claimedBy: text("claimed_by"),
  claimExpiresAt: timestamp("claim_expires_at", { withTimezone: true }),
  // API finalizer ownership is independent of the immutable host job lease.
  composePutLimit: integer("compose_put_limit").notNull().default(5),
  composeResumeCount: integer("compose_resume_count").notNull().default(0),
  composePutAttempts: integer("compose_put_attempts").notNull().default(0),
  composePutNextAt: timestamp("compose_put_next_at",{withTimezone:true}),
  composePaused: boolean("compose_paused").notNull().default(false),
  composeHostQuiescent: boolean("compose_host_quiescent").notNull().default(false),
  composeAckClaim: uuid("compose_ack_claim"),
  composeAckFailures: integer("compose_ack_failures").notNull().default(0),
  composeAckError: text("compose_ack_error"),
  composeAckNextAt: timestamp("compose_ack_next_at", { withTimezone: true }),
  composeAckedAt: timestamp("compose_acked_at", { withTimezone: true }),
  composeAckAttemptedAt: timestamp("compose_ack_attempted_at", { withTimezone: true }),
  composeOwnerToken: uuid("compose_owner_token"),
  composeOwnerHeartbeat: timestamp("compose_owner_heartbeat", { withTimezone: true }),
  kieCreditsConsumed: text("kie_credits_consumed"), // provider credits as reported (may be fractional); text preserves precision
  // Where kieCreditsConsumed came from: "provider_rendered" (recordInfo creditsConsumed readback)
  // or "derived_token_rates" (LLM: published per-token rates x response usage; NOT provider-rendered).
  kieCreditsProvenance: text("kie_credits_provenance"),
  creditsCharged: integer("credits_charged").notNull().default(0), // app credits actually charged by settlement
  inputHash: text("input_hash"),
  // Semantic identity of the node at run creation (graph.ts nodeSemanticHash).
  // Output currency: a run's output is usable only while the node's persisted
  // kind/model/prompt/parameters/assetId/incoming bindings still hash to this
  // value. NULL on runs created before the column existed.
  nodeSigHash: text("node_sig_hash"),
  outputInvalidated: boolean("output_invalidated").notNull().default(false),
  requestSnapshot: jsonb("request_snapshot"), // provider request with URLs redacted (debug/replay for queued LLM runs)
  // HST: verbatim node configuration at run creation (graph.ts nodeConfigSnapshot:
  // allowlisted {kind, modelId, prompt, parameters, promptReferences} from the RAW
  // graph data, never the compiled provider payload). NULL on rows created before
  // this column existed - the history DTO then returns config:null and selection
  // keeps pin-only behavior (no fabricated values).
  configSnapshot: jsonb("config_snapshot"),
  usagePending: boolean("usage_pending").notNull().default(false), // provider usage unknown: reconcile, never guess
  sweepAttemptedAt: timestamp("sweep_attempted_at"), // internal: last reconciliation attempt (fair NULLS-first ordering)
  sweepNextAttemptAt: timestamp("sweep_next_attempt_at"), // internal: eligibility gate; bounded backoff
  sweepLastCleanAt: timestamp("sweep_last_clean_at"), // internal: last fully-clean reconciliation pass
  sweepFailures: integer("sweep_failures").notNull().default(0), // internal: consecutive failed-delete passes
  sweepCleanStreak: integer("sweep_clean_streak").notNull().default(0), // internal: consecutive clean passes (cadence growth)
  reconcileAttempts: integer("reconcile_attempts").notNull().default(0),
  reconcileNextAt: timestamp("reconcile_next_at", { withTimezone: true }),
  reconcileBlocked: boolean("reconcile_blocked").notNull().default(false),
  reconcileReason: text("reconcile_reason"),
  billingStatus: text("billing_status").notNull().default("none"), // none | authorized | settled | refunded | pending_usage | reconcile (durable follow-through state)
  storageBlocked: boolean("storage_blocked").notNull().default(false), // output settled but storage quota blocked: durable user-visible state, retried without paid resend
  errorMessage: text("error_message"),
  output: jsonb("output"), // small inline outputs (LLM text); files live in studio_assets
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  workflowNodeIdx: index("studio_node_runs_workflow_node_idx").on(table.workflowId, table.nodeId),
  statusIdx: index("studio_node_runs_status_idx").on(table.status),
  userIdx: index("studio_node_runs_user_idx").on(table.userId),
  billingIdx: index("studio_node_runs_billing_idx").on(table.billingStatus),
}));

export const studioAssets = pgTable("studio_assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: uuid("workflow_id").references(() => studioWorkflows.id, { onDelete: "cascade" }), // null for uploads not yet attached
  runId: uuid("run_id").references(() => studioNodeRuns.id, { onDelete: "set null" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // image | video | audio | document | text | file
  source: text("source").notNull(), // generated | upload
  // Acquisition facts only, never license/reuse/retention authority. NULL legacy unknown.
  acquisitionKind: text("acquisition_kind"), // direct_upload | generation | workflow_copy | saved_output | annotation
  acquisitionRecordedAt: timestamp("acquisition_recorded_at"),
  // Internal immutable historical IDs, intentionally no cascade/set-null FK.
  copiedFromAssetId: uuid("copied_from_asset_id"),
  copiedViaWorkflowId: uuid("copied_via_workflow_id"),
  // Internal model-facing derivative linkage (upload format normalization,
  // media-normalization.ts). Set only on derivative rows; originals stay NULL.
  // Acquisition facts stay in the copied_* columns above - this is not lineage.
  normalizedFromAssetId: uuid("normalized_from_asset_id"),
  // Explicit upload-origin workflow association (FIL 2026-11-08): uploads
  // keep workflow_id NULL (direct_upload provenance contract); this nullable
  // column records the workflow an upload was made from for grouping, without
  // touching the strict provenance fields.
  uploadedViaWorkflowId: uuid("uploaded_via_workflow_id").references(() => studioWorkflows.id, { onDelete: "set null" }),
  entitlementWorkflowId:uuid("entitlement_workflow_id"),
  objectKey: text("object_key").notNull().unique(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256"),
  mediaMetadata: jsonb("media_metadata"),
  stale: boolean("stale").notNull().default(false), // hard media unavailability (license/security), not canvas config mismatch
  expiresAt: timestamp("expires_at"), // 30-day retention for free/credit-only users; null while a storage plan is active
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  workflowIdx: index("studio_assets_workflow_idx").on(table.workflowId),
  userIdx: index("studio_assets_user_idx").on(table.userId),
  expiryIdx: index("studio_assets_expiry_idx").on(table.expiresAt),
  normalizedFromIdx: index("studio_assets_normalized_from_idx").on(table.normalizedFromAssetId),
}));

export const studioReports = pgTable("studio_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  reporterUserId: text("reporter_user_id").references(() => users.id, { onDelete: "set null" }), // null for anonymous reports
  reporterIp: text("reporter_ip"),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("received"), // received | resolved | dismissed
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  statusIdx: index("studio_reports_status_idx").on(table.status),
  workflowIdx: index("studio_reports_workflow_idx").on(table.workflowId),
}));

// Operator account suspension, scoped to the node-studio surface. Full
// account-level enforcement (auth hooks) is lead glue; see README.
export const studioUserSuspensions = pgTable("studio_user_suspensions", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  suspendedBy: text("suspended_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Exact owner-specific PUT manifest. Two confirmed cleanup passes are bounded;
// rows remain observable because arbitrary late writes cannot be ruled out.
export const studioComposeObjectAttempts = pgTable('studio_compose_object_attempts', {
  id: uuid('id').primaryKey(), // exact attempt manifest; objectKey uniquely binds run+owner
  runId: uuid('run_id').references(()=>studioNodeRuns.id,{onDelete:'set null'}),
  objectKey: text('object_key').notNull().unique(),
  createdAt: timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
  lastSweepAt: timestamp('last_sweep_at',{withTimezone:true}),
  sweepClaim: uuid('sweep_claim'),
  sweepPasses: integer('sweep_passes').notNull().default(0),
  sweepFailures: integer('sweep_failures').notNull().default(0),
  sweepError: text('sweep_error'),
  absentConfirmedAt: timestamp('absent_confirmed_at',{withTimezone:true}),
});

// Immutable publication records. Owner edits never mutate a sold/publication graph.
// Prospective aggregate view tracking (ACC follow-up, user 2026-11-07). Counts start
// at table creation; no history is invented, and viewer identity is never exposed.
export const studioWorkflowViews = pgTable("studio_workflow_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  viewerId: text("viewer_id"), // logged-in viewer; null when anonymous
  viewerIp: text("viewer_ip"), // internal only, coarse abuse signal; never exposed
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("studio_workflow_views_workflow_idx").on(t.workflowId)]);

export const studioMarketplacePublications=pgTable("studio_marketplace_publications",{
 id:uuid("id").primaryKey().defaultRandom(),workflowId:uuid("workflow_id").notNull().references(()=>studioWorkflows.id,{onDelete:"cascade"}),
 publishedVersion:integer("published_version").notNull(),publishedFingerprint:text("published_fingerprint").notNull(),
 graph:jsonb("graph").notNull(),name:text("name").notNull(),creatorDisplayName:text("creator_display_name"),publishedAt:timestamp("published_at").notNull().defaultNow(),
 // VED immutable publish-time snapshot: [{nodeId, document}] written once by
 // publishWorkflow; marketplace copies + non-owner media ACL read THIS, never
 // the seller's live studio_video_edit_projects rows (HIS v5 review point 7).
 // NULL = the published version had no video_edit nodes.
 videoEdits:jsonb("video_edits"),
});

// VAL storage eviction outbox (candidate, additive only). Durable record of
// object bytes owed after an over-limit eviction commits its row deletions.
// asset_id carries no FK on purpose: the asset row is removed in the same
// transaction that inserts this row. HIS owns the init SQL twin.
export const studioValueStorageDeletions = pgTable("studio_value_storage_deletions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  assetId: uuid("asset_id").notNull(),
  objectKey: text("object_key").notNull(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp("done_at", { withTimezone: true }),
}, (table) => ({
  pendingIdx: index("studio_value_storage_deletions_pending_idx").on(table.createdAt),
}));

// --- VED (video edit node) -------------------------------------------------
// Per-node video edit entity. One row per video-edit node; document is the
// serialized opencut-core project (VedProjectDocument = SerializedProject +
// mediaAssets). Version rule: a node with no row reads as version 0; the
// first edit materializes the row at version 1. editRevision = sha256 of the
// stable canonical serialization of the WHOLE document.
export const studioVideoEditProjects = pgTable("studio_video_edit_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  document: jsonb("document").notNull(),
  version: integer("version").notNull().default(1),
  editRevision: text("edit_revision").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_video_edit_projects_wf_node").on(t.workflowId, t.nodeId),
  index("studio_video_edit_projects_owner").on(t.ownerId),
]);

// VED render jobs (VED-RENDER-WORKER.md sec.2): durable queue for export and
// frame-render work; inputSnapshot pins the exact document + asset
// descriptors at submission so a render is reproducible regardless of later
// edits.
export const studioVedRenderJobs = pgTable("studio_ved_render_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  // The project binding is the COMPOSITE FK (workflow_id, node_id) ->
  // studio_video_edit_projects (migration 0002/0003): one tuple, never a
  // second project_id that could name a different project (HIS v9 point 7).
  projectVersion: integer("project_version").notNull(),
  inputSnapshot: jsonb("input_snapshot").notNull(),
  kind: text("kind").notNull(),                 // export | frame
  params: jsonb("params").notNull(),
  status: text("status").notNull().default("queued"), // queued|leased|running|succeeded|failed|canceled|cancel_requested
  idempotencyKey: text("idempotency_key").notNull().unique(),
  // Per-claim fencing token (HIS worker review point 2): a fresh uuid per
  // claim attempt; heartbeat/settle/publish/cancel-ack fence on (id,
  // claim_token, lease_expires_at > now()) so a stale attempt from the SAME
  // worker process can never settle a newer lease.
  claimToken: uuid("claim_token"),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(2),
  runTimeoutSeconds: integer("run_timeout_seconds").notNull().default(900),
  outputRunId: uuid("output_run_id"),
  outputAssetId: uuid("output_asset_id"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
// DB-level CHECK constraints (kind/status/lease coherence/attempt bounds/
// terminal+output coherence) live in host/migrations/0001_ved_video_edit.sql -
// drizzle keeps them out of the table DSL by design; the migration file is
// the executable source the integrator applies.
}, (t) => [
  index("studio_ved_render_jobs_queue").on(t.status, t.createdAt),
  index("studio_ved_render_jobs_user").on(t.userId),
  index("studio_ved_render_jobs_entity").on(t.workflowId, t.nodeId, t.userId),
]);

// Owned declared-font storage (HIS arch B, migration 0005), split per HIS
// schema correction: immutable owned CONTENT separated from FACE/DECLARATION
// refs. Same owner's workflow B may reuse content pinned under A, so content
// must never cascade on one workflow's deletion. Dedup within ONE owner only
// (unique user+sha256); a known digest never grants another user content.
// Content bytes count inside the SAME per-user storage entitlement as
// studio_assets via computeUserStorageUsage under the same advisory lock.
// No library role: these rows never appear in studio_assets listing,
// acquisition, or copy paths.
export const studioVedFontContents = pgTable("studio_ved_font_contents", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }), // owner purge only, never workflow cascade
  sha256: text("sha256").notNull(),          // server-computed from received bytes
  sizeBytes: integer("size_bytes").notNull(), // server-measured compressed bytes
  expandedBytes: integer("expanded_bytes"),   // declared decompressed sfnt size (expansion accounting)
  container: text("container").notNull(),     // woff2 only (admission validates)
  objectKey: text("object_key").notNull().unique(), // server-side only
  // Provenance of the bounded server-side acquisition (server-constructed
  // URL, never client-supplied); licensing/notice recorded per face.
  sourceUrl: text("source_url").notNull(),
  license: text("license"),
  state: text("state").notNull().default("active"), // active | tombstoned
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_ved_font_contents_user_sha").on(t.userId, t.sha256),
  index("studio_ved_font_contents_user").on(t.userId),
]);

// Face/declaration refs: one row per (workflow,node) declaration of an exact
// face identity against owned content. snapshotId pins content for retained
// run snapshots and queued/in-flight renders; deleting a workflow cascades
// ONLY its refs - content is reclaimed by guarded GC after an atomic
// no-ref/no-lease check under the same per-user advisory lock.
export const studioVedFontRefs = pgTable("studio_ved_font_refs", {
  id: uuid("id").primaryKey().defaultRandom(),
  contentId: uuid("content_id").notNull().references(() => studioVedFontContents.id, { onDelete: "restrict" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  family: text("family").notNull(),
  weight: integer("weight").notNull(),
  style: text("style").notNull(),            // normal | italic
  subset: text("subset").notNull(),          // Google CSS2 subset id
  unicodeRange: text("unicode_range"),       // server-parsed range for this block
  snapshotId: text("snapshot_id"),           // retained run-snapshot pin, when applicable
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_ved_font_refs_decl").on(t.contentId, t.workflowId, t.nodeId, t.family, t.weight, t.style, t.subset),
  index("studio_ved_font_refs_entity").on(t.workflowId, t.nodeId),
  index("studio_ved_font_refs_content").on(t.contentId),
  index("studio_ved_font_refs_user").on(t.userId),
]);

// Job pins (HIS: job/snapshot leases pin content through queued/running work
// AND retained replay history). One pin per (render job, content). The pin is
// inserted in the same enqueue transaction as the job row and cascades only
// when the JOB ROW itself is purged by retention - so a retained input
// snapshot's font bytes survive exactly as long as the snapshot does.
// Content GC requires zero pins AND zero refs, under the per-user advisory
// lock, so a delete can never reclaim bytes a retained job still names.
// Publication pins (HIS v15: authoritative immutable refs, not a substring
// scan): publishing inserts one pin per content the immutable videoEdits
// snapshot names; unpublish cascades the publication row and its pins. GC
// reclaims content only with zero declaration refs AND zero job pins AND
// zero publication pins, all under the same locks.
export const studioVedFontPublicationPins = pgTable("studio_ved_font_publication_pins", {
  publicationId: uuid("publication_id").notNull().references(() => studioMarketplacePublications.id, { onDelete: "cascade" }),
  contentId: uuid("content_id").notNull().references(() => studioVedFontContents.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.publicationId, t.contentId] }),
  index("studio_ved_font_pub_pins_content").on(t.contentId),
]);

// Acquire-attempt manifest (HIS v16 group 3, migration 0006): every staged
// font object is registered BEFORE upload; the owning transaction marks the
// attempt committed atomically with the content row it created/revived/
// referenced, and the failure path marks it aborted. The orphan reconciler
// deletes an object ONLY when no content row references its key AND no
// pending attempt names it - age is never the fence.
export const studioVedFontAcquireAttempts = pgTable("studio_ved_font_acquire_attempts", {
  attemptId: uuid("attempt_id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  objectKey: text("object_key").notNull().unique(),
  status: text("status").notNull().default("pending"), // pending | committed | aborted
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
}, (t) => [
  index("studio_ved_font_acquire_attempts_status").on(t.status, t.createdAt),
]);

export const studioVedFontJobPins = pgTable("studio_ved_font_job_pins", {
  jobId: uuid("job_id").notNull().references(() => studioVedRenderJobs.id, { onDelete: "cascade" }),
  contentId: uuid("content_id").notNull().references(() => studioVedFontContents.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.jobId, t.contentId] }),
  index("studio_ved_font_job_pins_content").on(t.contentId),
]);

// Durable render-output manifest (HIS v9 point 7, migration 0003): every
// output object is registered BEFORE upload; the publish tx stamps
// publishedAt; the worker sweeper reaps objects that never published, so an
// unknown-commit retention is recoverable instead of permanent.
// Tombstone inventory: survives job/run/user deletion (migration 0003
// comment). jobId/runId nullable SET NULL; userId is a plain audit column
// with no FK - the object in R2 outlives the rows that created it.
export const studioVedObjectAttempts = pgTable("studio_ved_object_attempts", {
  objectKey: text("object_key").primaryKey(),
  jobId: uuid("job_id").references(() => studioVedRenderJobs.id, { onDelete: "set null" }),
  runId: uuid("run_id"),
  userId: text("user_id").notNull(),
  claimToken: uuid("claim_token"), // exact-attempt binding (HIS v11 area 8): publish stamps only its own token
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  sha256: text("sha256").notNull(),
  contentType: text("content_type").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  sweptAt: timestamp("swept_at", { withTimezone: true }),
}, (t) => [
  index("studio_ved_object_attempts_unpublished").on(t.createdAt),
]);

// Probed codec/container matrix per worker instance (VED-RENDER-WORKER.md sec.5).
export const studioVedRenderCapabilities = pgTable("studio_ved_render_capabilities", {
  id: uuid("id").primaryKey().defaultRandom(),
  workerId: text("worker_id").notNull(),
  probedAt: timestamp("probed_at", { withTimezone: true }).notNull().defaultNow(),
  matrix: jsonb("matrix").notNull(), // {encoders:{...}, ctxFilter:boolean, webgl:boolean}
});

// VED account-scoped sound favorites (issue #5 parity scope, provisional
// migration 0008): one row per (owner, catalog sound). sound_id is the pinned
// STARTER_CATALOG numericId; catalog metadata (name/creator/license/URLs) is
// derived server-side at read time, never stored from client payloads - same
// trust rule as ved-sound-provenance.ts. Separate from document history; no
// workflow binding (account-level), no asset bytes (bookmark into the verified
// catalog, so no storage-entitlement charge). Owner deletion cascades.
export const studioSoundFavorites = pgTable("studio_sound_favorites", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  soundId: integer("sound_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_sound_favorites_owner_sound").on(t.ownerId, t.soundId),
  index("studio_sound_favorites_owner").on(t.ownerId),
]);

export type StudioVideoEditProject = typeof studioVideoEditProjects.$inferSelect;

// VED logical history (issue #5 contract, migration 0007): additive DEDICATED
// relational tables, never a JSON log inside the project document. One state
// row per project carries nextSeq/cursorSeq/retainedFromSeq; action rows carry
// monotonic seq (never reused), parentSeq, unique actionId, request digest,
// kind/group, bounded reversible typed fragments, semantic hashes and the
// settled result identity. Hold rows bind verified asset/font content IDs to a
// retained action so save-time cleanup can never tombstone bytes an undo/redo
// still needs; eviction and redo truncation release only their own holds in
// the same transaction (composite FK cascade in migration SQL).
export const studioVedHistoryStates = pgTable("studio_ved_history_states", {
  projectId: uuid("project_id").primaryKey().references(() => studioVideoEditProjects.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workflowId: uuid("workflow_id").notNull().references(() => studioWorkflows.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  nextSeq: bigint("next_seq", { mode: "number" }).notNull().default(1),
  cursorSeq: bigint("cursor_seq", { mode: "number" }).notNull().default(0), // 0 = baseline before the oldest retained action
  retainedFromSeq: bigint("retained_from_seq", { mode: "number" }).notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_ved_history_states_wf_node").on(t.workflowId, t.nodeId),
  index("studio_ved_history_states_owner").on(t.ownerId),
]);

export const studioVedHistoryActions = pgTable("studio_ved_history_actions", {
  projectId: uuid("project_id").notNull().references(() => studioVideoEditProjects.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  parentSeq: bigint("parent_seq", { mode: "number" }).notNull(),
  actionId: uuid("action_id").notNull(),
  requestDigest: text("request_digest").notNull(),
  kind: text("kind").notNull(),
  actionGroup: text("action_group").notNull(),
  label: text("label").notNull(),
  beforeFragments: jsonb("before_fragments").notNull(),
  afterFragments: jsonb("after_fragments").notNull(),
  beforeHash: text("before_hash").notNull(),
  afterHash: text("after_hash").notNull(),
  resultVersion: integer("result_version").notNull(),
  resultEditRevision: text("result_edit_revision").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.projectId, t.seq] }),
  uniqueIndex("studio_ved_history_actions_action_id").on(t.projectId, t.actionId),
  index("studio_ved_history_actions_parent").on(t.projectId, t.parentSeq),
]);

export const studioVedHistoryHolds = pgTable("studio_ved_history_holds", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull(),
  seq: bigint("seq", { mode: "number" }).notNull(),
  kind: text("kind").notNull(), // asset | font
  refId: uuid("ref_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("studio_ved_history_holds_unique").on(t.projectId, t.seq, t.kind, t.refId),
  index("studio_ved_history_holds_ref").on(t.kind, t.refId),
]);

export type StudioVedHistoryState = typeof studioVedHistoryStates.$inferSelect;
export type StudioVedHistoryAction = typeof studioVedHistoryActions.$inferSelect;
export type StudioVedHistoryHold = typeof studioVedHistoryHolds.$inferSelect;

// Dedicated immutable-revision ASR jobs; terminal success retains pins until
// explicit apply/discard. No renderer-state overloading or model URL input.
export const studioVedTranscriptionJobs=pgTable("studio_ved_transcription_jobs",{
 id:uuid("id").primaryKey().defaultRandom(),userId:text("user_id").notNull().references(()=>users.id,{onDelete:"cascade"}),
 workflowId:uuid("workflow_id").notNull().references(()=>studioWorkflows.id,{onDelete:"cascade"}),nodeId:text("node_id").notNull(),projectId:uuid("project_id").notNull().references(()=>studioVideoEditProjects.id,{onDelete:"cascade"}),
 requestId:uuid("request_id").notNull(),inputVersion:integer("input_version").notNull(),inputEditRevision:text("input_edit_revision").notNull(),sceneId:text("scene_id").notNull(),language:text("language").notNull(),runtimeQualificationId:text("runtime_qualification_id").notNull(),inputSnapshot:jsonb("input_snapshot").notNull(),
 status:text("status").notNull().default("queued"),result:jsonb("result"),resultDisposition:text("result_disposition").notNull().default("pending"),claimToken:uuid("claim_token"),leaseExpiresAt:timestamp("lease_expires_at",{withTimezone:true}),
 errorCode:text("error_code"),errorMessage:text("error_message"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),startedAt:timestamp("started_at",{withTimezone:true}),finishedAt:timestamp("finished_at",{withTimezone:true}),
},t=>[index("studio_ved_transcription_owner").on(t.userId,t.createdAt)]);
export const studioVedTranscriptionPins=pgTable("studio_ved_transcription_pins",{jobId:uuid("job_id").notNull().references(()=>studioVedTranscriptionJobs.id,{onDelete:"cascade"}),kind:text("kind").notNull(),refId:uuid("ref_id").notNull()},t=>[primaryKey({columns:[t.jobId,t.kind,t.refId]}),index("studio_ved_transcription_pins_ref").on(t.kind,t.refId)]);

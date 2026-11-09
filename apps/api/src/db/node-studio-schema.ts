// Node Studio (PRD revamp) schema. Additive only: studio_-prefixed tables.
// Legacy tables (projects, credit_ledger, chat_*, ...) are never touched here.
// Billing, purchase entitlement and ledger tables live in node-billing-schema.ts
// (payments worker); this module only reads them through the BillingService
// interface, never directly.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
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
  priceJpy: integer("price_jpy"),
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
  usagePending: boolean("usage_pending").notNull().default(false), // provider usage unknown: reconcile, never guess
  sweepAttemptedAt: timestamp("sweep_attempted_at"), // internal: last reconciliation attempt (fair NULLS-first ordering)
  sweepNextAttemptAt: timestamp("sweep_next_attempt_at"), // internal: eligibility gate; bounded backoff
  sweepLastCleanAt: timestamp("sweep_last_clean_at"), // internal: last fully-clean reconciliation pass
  sweepFailures: integer("sweep_failures").notNull().default(0), // internal: consecutive failed-delete passes
  sweepCleanStreak: integer("sweep_clean_streak").notNull().default(0), // internal: consecutive clean passes (cadence growth)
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
  kind: text("kind").notNull(), // image | video | audio | text | file
  source: text("source").notNull(), // generated | upload
  // Acquisition facts only, never license/reuse/retention authority. NULL legacy unknown.
  acquisitionKind: text("acquisition_kind"), // direct_upload | generation | workflow_copy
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
  stale: boolean("stale").notNull().default(false), // downstream of a re-run; output is kept, never overwritten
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
 graph:jsonb("graph").notNull(),name:text("name").notNull(),priceJpy:integer("price_jpy"),creatorDisplayName:text("creator_display_name"),publishedAt:timestamp("published_at").notNull().defaultNow(),
});

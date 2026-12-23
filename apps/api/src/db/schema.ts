import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const users = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const sessions = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
});

export const accounts = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verifications = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  businessUrl: text("business_url"),
  mapsUrl: text("maps_url"),
  productDescription: text("product_description"),
  style: text("style").notNull(),
  format: text("format").notNull(),
  targetDuration: integer("target_duration").notNull(),
  notes: text("notes"),
  status: text("status").notNull().default("draft"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const assets = pgTable("assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  objectKey: text("object_key").notNull().unique(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  favorite: boolean("favorite").notNull().default(false),
  // "upload" (user-provided) or "generated" (produced by a workflow generation)
  kind: text("kind").notNull().default("upload"),
  sourceWorkflowGenerationId: uuid("source_workflow_generation_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const notebooks = pgTable("notebooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" })
    .unique(),
  status: text("status").notNull().default("idle"),
  entries: jsonb("entries").notNull().default([]),
  summary: text("summary"),
  openQuestions: jsonb("open_questions").notNull().default([]),
  chatMessages: jsonb("chat_messages").notNull().default([]),
  projectContext: jsonb("project_context").notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const briefs = pgTable(
  "briefs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    content: jsonb("content").notNull(),
    promptSetVersion: integer("prompt_set_version").notNull().default(1),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({ projectVersion: uniqueIndex("brief_project_version_idx").on(table.projectId, table.version) }),
);

export const shots = pgTable("shots", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  briefId: uuid("brief_id")
    .notNull()
    .references(() => briefs.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  title: text("title").notNull(),
  shotType: text("shot_type").notNull(),
  cameraAngle: text("camera_angle").notNull(),
  duration: integer("duration").notNull(),
  dialogue: text("dialogue").notNull().default(""),
  voLine: text("vo_line").notNull().default(""),
  voReading: text("vo_reading").notNull().default(""),
  onCameraLine: text("on_camera_line").notNull().default(""),
  onCameraReading: text("on_camera_reading").notNull().default(""),
  keyframeRef: text("keyframe_ref"),
  audioDirection: text("audio_direction").notNull().default(""),
  sfxPrompt: text("sfx_prompt").notNull().default(""),
  transition: text("transition").notNull().default(""),
  onScreenText: text("on_screen_text").notNull().default(""),
  prompt: text("prompt").notNull(),
  state: text("state").notNull().default("planned"),
  activeGenerationId: uuid("active_generation_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const generations = pgTable("generations", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  shotId: uuid("shot_id")
    .notNull()
    .references(() => shots.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull().default("kie"),
  model: text("model").notNull(),
  resolution: text("resolution").notNull().default("480p"),
  providerTaskId: text("provider_task_id"),
  providerState: text("provider_state"),
  progress: integer("progress").notNull().default(0),
  prompt: text("prompt").notNull(),
  editNote: text("edit_note"),
  state: text("state").notNull().default("queued"),
  outputKey: text("output_key"),
  visualOutputKey: text("visual_output_key"),
  voOutputKey: text("vo_output_key"),
  onCameraAudioKey: text("on_camera_audio_key"),
  voTaskId: text("vo_task_id"),
  onCameraTaskId: text("on_camera_task_id"),
  lipSyncTaskId: text("lip_sync_task_id"),
  thumbnailKey: text("thumbnail_key"),
  creditsReserved: integer("credits_reserved").notNull().default(0),
  providerCostUsd: text("provider_cost_usd"),
  priceCardVersion: text("price_card_version").notNull(),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Asset-producing generations from the three generation workflows
// (character sheet, prop sheet, video scenes). Separate from `generations`,
// which is tied to the existing shot/ad pipeline (shots.id NOT NULL there).
export const workflowGenerations = pgTable("workflow_generations", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // "character_sheet" | "prop_sheet" | "video_scene"
  type: text("type").notNull(),
  provider: text("provider").notNull().default("kie"),
  model: text("model").notNull(),
  prompt: text("prompt").notNull(),
  inputAssetIds: jsonb("input_asset_ids").notNull().default([]),
  config: jsonb("config").notNull().default({}),
  state: text("state").notNull().default("queued"),
  providerTaskId: text("provider_task_id"),
  progress: integer("progress").notNull().default(0),
  outputAssetId: uuid("output_asset_id"),
  creditsReserved: integer("credits_reserved").notNull().default(0),
  providerCostUsd: text("provider_cost_usd"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Video tab: user writes one full story; the system drafts one Shotcaller-format
// prompt per scene. Each scene is independent: its own prompt, references,
// settings, edits and generation state - editing one never rewrites the others.
export const workflowStories = pgTable("workflow_stories", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  story: text("story").notNull(),
  videoModel: text("video_model").notNull(),
  config: jsonb("config").notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const workflowScenes = pgTable("workflow_scenes", {
  id: uuid("id").primaryKey().defaultRandom(),
  storyId: uuid("story_id")
    .notNull()
    .references(() => workflowStories.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  title: text("title").notNull().default(""),
  prompt: text("prompt").notNull().default(""),
  promptVersions: jsonb("prompt_versions").notNull().default([]),
  refAssetIds: jsonb("ref_asset_ids").notNull().default([]),
  config: jsonb("config").notNull().default({}),
  state: text("state").notNull().default("draft"),
  latestGenerationId: uuid("latest_generation_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Shared, content-free TTS calibration. Samples are pooled across accounts;
// they contain only an opaque idempotency key and aggregate speech measurements.
export const speechCalibrationSamples = pgTable(
  "speech_calibration_samples",
  {
    sampleKey: text("sample_key").primaryKey(),
    model: text("model").notNull(),
    voiceCohort: text("voice_cohort").notNull(),
    pace: text("pace").notNull(),
    speechUnits: integer("speech_units").notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({ lookup: index("speech_calibration_lookup_idx").on(table.model, table.pace, table.createdAt) }),
);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    generationId: uuid("generation_id").references(() => generations.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    kind: text("kind").notNull(),
    creditBucket: text("credit_bucket"),
    expiresAt: timestamp("expires_at"),
    reservationKey: text("reservation_key"),
    description: text("description").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    bucketExpiry: index("credit_ledger_bucket_expiry_idx").on(table.userId, table.creditBucket, table.expiresAt),
  }),
);

export const billingSettings = pgTable("billing_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeTestCustomerId: text("stripe_test_customer_id").unique(),
  stripeMode: text("stripe_mode").notNull().default("live"),
  autoReloadEnabled: boolean("auto_reload_enabled").notNull().default(false),
  autoReloadArmed: boolean("auto_reload_armed").notNull().default(false),
  reloadThreshold: integer("reload_threshold").notNull().default(500),
  reloadPriceId: text("reload_price_id"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const onboardingResponses = pgTable("onboarding_responses", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  discoverySource: text("discovery_source"),
  aiVideoExperience: text("ai_video_experience"),
  businessType: text("business_type"),
  completedAt: timestamp("completed_at"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const adminSecrets = pgTable("admin_secrets", {
  name: text("name").primaryKey(),
  ciphertext: text("ciphertext").notNull(),
  iv: text("iv").notNull(),
  authTag: text("auth_tag").notNull(),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const jobs = pgTable("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  state: text("state").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  lockedAt: timestamp("locked_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const assemblies = pgTable("assemblies", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  state: text("state").notNull().default("queued"),
  outputKey: text("output_key"),
  audioTasks: jsonb("audio_tasks").notNull().default([]),
  creditsReserved: integer("credits_reserved").notNull().default(0),
  providerCostUsd: text("provider_cost_usd"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Project chat: tree of conversation nodes with branch selections, attachments, and memory.
export const chatNodes = pgTable(
  "chat_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    role: text("role").notNull(),
    modelId: text("model_id"),
    parts: jsonb("parts").notNull().default([]),
    status: text("status").notNull().default("complete"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("chat_nodes_project_idx").on(t.projectId, t.parentId)],
);

export const chatBranchSelections = pgTable(
  "chat_branch_selections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    selectedChildId: uuid("selected_child_id").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("chat_branch_selections_uniq").on(t.projectId, t.parentId)],
);

export const chatFiles = pgTable(
  "chat_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: uuid("node_id"),
    storagePath: text("storage_path").notNull(),
    url: text("url").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    // Tombstone for permanent deletes: set before the object is removed; the row
    // itself is hard-deleted only after the object is confirmed gone.
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("chat_files_project_idx").on(t.projectId)],
);

// Permanent-delete outbox: one row per chat_files tombstone until its storage
// object is confirmed deleted (durable retry across restarts).
export const pendingFileDeletions = pgTable(
  "pending_file_deletions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fileId: uuid("file_id").notNull(),
    storagePath: text("storage_path").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("pending_file_deletions_created_idx").on(t.createdAt)],
);

export const chatMemories = pgTable(
  "chat_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    memory: text("memory").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("chat_memories_project_idx").on(t.projectId)],
);

// Durable ownership binding for workflow stream reconnects.
export const chatRuns = pgTable("chat_runs", {
  runId: text("run_id").primaryKey(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  loadedSkills: jsonb("loaded_skills").$type<string[]>().notNull().default([]),
});

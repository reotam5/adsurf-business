import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) throw new Error("DATABASE_URL is required");

const sql = postgres(databaseUrl, { max: 1 });

try {
  await sql.unsafe(`CREATE TABLE IF NOT EXISTS chat_runs (
    run_id text PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_at timestamp NOT NULL DEFAULT now()
  )`);
  await sql.unsafe(
    `ALTER TABLE IF EXISTS chat_runs ADD COLUMN IF NOT EXISTS loaded_skills jsonb NOT NULL DEFAULT '[]'::jsonb`,
  );
  // Additive, idempotent fields for persisted production chat context.
  // IF EXISTS keeps a fresh database bootstrap safe; the normal initial schema
  // setup still creates the tables before the app is used.
  await sql.unsafe(`
    ALTER TABLE IF EXISTS notebooks
      ADD COLUMN IF NOT EXISTS chat_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS project_context jsonb NOT NULL DEFAULT '{}'::jsonb
  `);
  await sql.unsafe(`
    ALTER TABLE IF EXISTS generations
      ADD COLUMN IF NOT EXISTS provider_state text,
      ADD COLUMN IF NOT EXISTS resolution text NOT NULL DEFAULT '480p',
      ADD COLUMN IF NOT EXISTS progress integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS visual_output_key text,
      ADD COLUMN IF NOT EXISTS vo_output_key text,
      ADD COLUMN IF NOT EXISTS on_camera_audio_key text,
      ADD COLUMN IF NOT EXISTS vo_task_id text,
      ADD COLUMN IF NOT EXISTS on_camera_task_id text,
      ADD COLUMN IF NOT EXISTS lip_sync_task_id text
  `);
  await sql.unsafe(`
    ALTER TABLE IF EXISTS shots
      ADD COLUMN IF NOT EXISTS vo_line text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS vo_reading text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS on_camera_line text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS on_camera_reading text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS keyframe_ref text,
      ADD COLUMN IF NOT EXISTS audio_direction text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS transition text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS sfx_prompt text NOT NULL DEFAULT ''
  `);
  await sql.unsafe(`
    ALTER TABLE IF EXISTS assemblies
      ADD COLUMN IF NOT EXISTS audio_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS credits_reserved integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS provider_cost_usd text
  `);
  await sql.unsafe(`
    ALTER TABLE IF EXISTS billing_settings
      ADD COLUMN IF NOT EXISTS auto_reload_armed boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS stripe_test_customer_id text,
      ADD COLUMN IF NOT EXISTS stripe_mode text NOT NULL DEFAULT 'live'
  `);
  await sql.unsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS billing_settings_stripe_test_customer_id_unique ON billing_settings (stripe_test_customer_id) WHERE stripe_test_customer_id IS NOT NULL`,
  );
  await sql.unsafe(`
    ALTER TABLE IF EXISTS credit_ledger
      ADD COLUMN IF NOT EXISTS credit_bucket text,
      ADD COLUMN IF NOT EXISTS expires_at timestamp,
      ADD COLUMN IF NOT EXISTS reservation_key text
  `);
  await sql.unsafe(`
    UPDATE credit_ledger
    SET credit_bucket = CASE
          WHEN kind = 'monthly_grant' THEN 'monthly'
          WHEN kind IN ('purchase', 'auto_reload', 'admin_grant') THEN 'pack'
          ELSE 'legacy'
        END,
        expires_at = CASE WHEN kind = 'monthly_grant' THEN created_at ELSE expires_at END,
        reservation_key = CASE WHEN amount < 0 AND right(kind, 8) = '_reserve' THEN idempotency_key ELSE reservation_key END
    WHERE credit_bucket IS NULL
       OR (amount < 0 AND right(kind, 8) = '_reserve' AND reservation_key IS NULL)
       OR (kind = 'monthly_grant' AND expires_at IS NULL)
  `);
  await sql.unsafe(`
    CREATE INDEX IF NOT EXISTS credit_ledger_bucket_expiry_idx
      ON credit_ledger (user_id, credit_bucket, expires_at)
  `);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS admin_secrets (
      name text PRIMARY KEY,
      ciphertext text NOT NULL,
      iv text NOT NULL,
      auth_tag text NOT NULL,
      updated_by text REFERENCES "user"(id) ON DELETE SET NULL,
      updated_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS speech_calibration_samples (
      sample_key text PRIMARY KEY,
      model text NOT NULL,
      voice_cohort text NOT NULL,
      pace text NOT NULL,
      speech_units integer NOT NULL,
      duration_ms integer NOT NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(`
    CREATE INDEX IF NOT EXISTS speech_calibration_lookup_idx
      ON speech_calibration_samples (model, pace, created_at DESC)
  `);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS chat_nodes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id uuid,
      role text NOT NULL,
      model_id text,
      parts jsonb NOT NULL DEFAULT '[]',
      status text NOT NULL DEFAULT 'complete',
      error_message text,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(`CREATE INDEX IF NOT EXISTS chat_nodes_project_idx ON chat_nodes (project_id, parent_id)`);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS chat_branch_selections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id uuid,
      selected_child_id uuid NOT NULL,
      updated_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS chat_branch_selections_uniq ON chat_branch_selections (project_id, parent_id)`,
  );
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS chat_files (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      node_id uuid,
      storage_path text NOT NULL,
      url text NOT NULL,
      filename text NOT NULL,
      mime_type text NOT NULL,
      byte_size integer NOT NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(`CREATE INDEX IF NOT EXISTS chat_files_project_idx ON chat_files (project_id)`);
  await sql.unsafe(`ALTER TABLE chat_files ADD COLUMN IF NOT EXISTS deleted_at timestamp`);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS pending_file_deletions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      file_id uuid NOT NULL,
      storage_path text NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      last_error text,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(
    `CREATE INDEX IF NOT EXISTS pending_file_deletions_created_idx ON pending_file_deletions (created_at)`,
  );
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS chat_memories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      memory text NOT NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await sql.unsafe(`CREATE INDEX IF NOT EXISTS chat_memories_project_idx ON chat_memories (project_id)`);
} finally {
  await sql.end();
}

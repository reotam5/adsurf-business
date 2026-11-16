-- VED (video edit node) schema - additive only.
-- Author: VED task agent (detached packet). HIS reviews/applies; renumber to
-- the next free migration id at apply time. Matches host/db/node-studio-schema.ts.
--
-- Auth FK: references the quoted "user" table - per HIS v7 point 7 the auth
-- schema's `users` drizzle symbol is backed by the quoted "user" table
-- (better-auth 1.7.11 default table name, confirmed in apps/api/package.json
-- dependencies; HIS cited the earlier actual DDL). NOT unquoted users(id).

BEGIN;

CREATE TABLE IF NOT EXISTS studio_video_edit_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  document jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  edit_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_video_edit_projects_wf_node
  ON studio_video_edit_projects (workflow_id, node_id);
CREATE INDEX IF NOT EXISTS studio_video_edit_projects_owner
  ON studio_video_edit_projects (owner_id);

CREATE TABLE IF NOT EXISTS studio_ved_render_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  project_id uuid NOT NULL REFERENCES studio_video_edit_projects(id) ON DELETE CASCADE,
  project_version integer NOT NULL,
  input_snapshot jsonb NOT NULL,
  kind text NOT NULL,
  params jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  idempotency_key text NOT NULL UNIQUE,
  lease_owner text,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 2,
  run_timeout_seconds integer NOT NULL DEFAULT 900,
  output_run_id uuid,
  output_asset_id uuid,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  -- State machine (HIS v7 point 7: DB-level coherence, not source-only).
  CONSTRAINT studio_ved_render_jobs_kind_check
    CHECK (kind IN ('export', 'frame')),
  CONSTRAINT studio_ved_render_jobs_status_check
    CHECK (status IN ('queued', 'leased', 'running', 'succeeded', 'failed', 'canceled', 'cancel_requested')),
  -- Lease coherence: a lease owner is present exactly while leased/running/
  -- cancel_requested, and a lease always has an expiry.
  CONSTRAINT studio_ved_render_jobs_lease_check
    CHECK (
      (status IN ('leased', 'running', 'cancel_requested')
        AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (status IN ('queued', 'succeeded', 'failed', 'canceled')
        AND lease_owner IS NULL)
    ),
  -- Attempt/timeout bounds.
  CONSTRAINT studio_ved_render_jobs_attempts_check
    CHECK (attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts),
  CONSTRAINT studio_ved_render_jobs_timeout_check
    CHECK (run_timeout_seconds BETWEEN 1 AND 7200),
  -- Terminal rows carry a finished_at; success carries an output asset.
  CONSTRAINT studio_ved_render_jobs_terminal_check
    CHECK (
      (status IN ('succeeded', 'failed', 'canceled') AND finished_at IS NOT NULL)
      OR (status IN ('queued', 'leased', 'running', 'cancel_requested'))
    ),
  CONSTRAINT studio_ved_render_jobs_output_check
    CHECK (status <> 'succeeded' OR output_asset_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS studio_ved_render_jobs_queue
  ON studio_ved_render_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS studio_ved_render_jobs_user
  ON studio_ved_render_jobs (user_id);
-- Owner carrier binding: the entity tuple a job was enqueued against; reads
-- fence on (id, user_id, workflow_id, node_id) together.
CREATE INDEX IF NOT EXISTS studio_ved_render_jobs_entity
  ON studio_ved_render_jobs (workflow_id, node_id, user_id);

CREATE TABLE IF NOT EXISTS studio_ved_render_capabilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id text NOT NULL,
  probed_at timestamptz NOT NULL DEFAULT now(),
  matrix jsonb NOT NULL
);

-- VED immutable publish-time document snapshot (HIS v5 review point 7).
-- NULL = the published version had no video_edit nodes.
ALTER TABLE studio_marketplace_publications
  ADD COLUMN IF NOT EXISTS video_edits jsonb;

COMMIT;

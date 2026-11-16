-- DEV only: apply through ON_ERROR_STOP inside one transaction before API code.
-- BEFORE applying: inspect result below. Any existing duplicate is a blocker,
-- never silently delete historical assets or pick a winner.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM studio_assets WHERE run_id IS NOT NULL AND file_name LIKE 'preview-%' GROUP BY run_id HAVING count(*)>1) THEN
  RAISE EXCEPTION 'duplicate preview assets: abort migration, never pick a winner';
 END IF;
END $$;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_owner_token uuid;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_owner_heartbeat timestamptz;
-- Every compose run publishes at most one output. Keep historical non-preview
-- runs unchanged. Existing duplicate preview assets require operator inspection.
CREATE UNIQUE INDEX IF NOT EXISTS studio_preview_one_asset_per_run
ON studio_assets (run_id) WHERE run_id IS NOT NULL AND file_name LIKE 'preview-%';
CREATE TABLE IF NOT EXISTS studio_compose_object_attempts (
 id uuid PRIMARY KEY,
 run_id uuid REFERENCES studio_node_runs(id) ON DELETE SET NULL,
 object_key text NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_sweep_at timestamptz
);

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_acked_at timestamptz;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_ack_attempted_at timestamptz;
CREATE INDEX IF NOT EXISTS studio_compose_pending_ack ON studio_node_runs(compose_ack_attempted_at) WHERE node_type='preview' AND status='succeeded' AND kie_task_id IS NOT NULL AND compose_acked_at IS NULL;

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_ack_failures integer NOT NULL DEFAULT 0;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_ack_error text;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_ack_next_at timestamptz;

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_ack_claim uuid;

ALTER TABLE studio_compose_object_attempts ADD COLUMN IF NOT EXISTS sweep_claim uuid;
ALTER TABLE studio_compose_object_attempts ADD COLUMN IF NOT EXISTS sweep_passes integer NOT NULL DEFAULT 0;
ALTER TABLE studio_compose_object_attempts ADD COLUMN IF NOT EXISTS sweep_failures integer NOT NULL DEFAULT 0;
ALTER TABLE studio_compose_object_attempts ADD COLUMN IF NOT EXISTS sweep_error text;
ALTER TABLE studio_compose_object_attempts ADD COLUMN IF NOT EXISTS absent_confirmed_at timestamptz;

CREATE TABLE IF NOT EXISTS studio_compose_operator_alerts (
 attempt_id uuid PRIMARY KEY REFERENCES studio_compose_object_attempts(id) ON DELETE CASCADE,
 kind text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz
);

CREATE TABLE IF NOT EXISTS studio_compose_operator_actions (
 id uuid PRIMARY KEY,
 attempt_id uuid NOT NULL REFERENCES studio_compose_object_attempts(id) ON DELETE CASCADE,
 action text NOT NULL,
 actor text NOT NULL,
 evidence text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE studio_compose_object_attempts ALTER COLUMN run_id DROP NOT NULL;
ALTER TABLE studio_compose_object_attempts DROP CONSTRAINT IF EXISTS studio_compose_object_attempts_run_id_fkey;
ALTER TABLE studio_compose_object_attempts ADD CONSTRAINT studio_compose_object_attempts_run_id_fkey FOREIGN KEY(run_id) REFERENCES studio_node_runs(id) ON DELETE SET NULL;

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_put_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_put_next_at timestamptz;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_paused boolean NOT NULL DEFAULT false;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_host_quiescent boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS studio_compose_run_alerts (
 run_id uuid PRIMARY KEY REFERENCES studio_node_runs(id) ON DELETE CASCADE,
 kind text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz
);

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_put_limit integer NOT NULL DEFAULT 5 CHECK(compose_put_limit IN(5,6));
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS compose_resume_count integer NOT NULL DEFAULT 0 CHECK(compose_resume_count BETWEEN 0 AND 1);
CREATE TABLE IF NOT EXISTS studio_compose_run_actions (
 id uuid PRIMARY KEY,
 run_id uuid NOT NULL REFERENCES studio_node_runs(id) ON DELETE CASCADE,
 action text NOT NULL,
 actor text NOT NULL,
 old_api_incarnation text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE studio_compose_run_actions ADD COLUMN IF NOT EXISTS original_run_id uuid;
UPDATE studio_compose_run_actions SET original_run_id=run_id WHERE original_run_id IS NULL;
ALTER TABLE studio_compose_run_actions ALTER COLUMN original_run_id SET NOT NULL;
ALTER TABLE studio_compose_run_actions ALTER COLUMN run_id DROP NOT NULL;
ALTER TABLE studio_compose_run_actions DROP CONSTRAINT IF EXISTS studio_compose_run_actions_run_id_fkey;
ALTER TABLE studio_compose_run_actions ADD CONSTRAINT studio_compose_run_actions_run_id_fkey FOREIGN KEY(run_id) REFERENCES studio_node_runs(id) ON DELETE SET NULL;

ALTER TABLE studio_compose_run_actions ADD COLUMN IF NOT EXISTS resolution_reason text;

-- Minimal unresolved alert evidence survives run deletion; no user details.
ALTER TABLE studio_compose_run_alerts ADD COLUMN IF NOT EXISTS original_run_id uuid;
UPDATE studio_compose_run_alerts SET original_run_id=run_id WHERE original_run_id IS NULL;
-- Compatibility with old gated API INSERT(run_id,kind) during rollout.
CREATE OR REPLACE FUNCTION studio_compose_alert_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 NEW.original_run_id=COALESCE(NEW.original_run_id,NEW.run_id);RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS studio_compose_alert_identity_before ON studio_compose_run_alerts;
CREATE TRIGGER studio_compose_alert_identity_before BEFORE INSERT ON studio_compose_run_alerts FOR EACH ROW EXECUTE FUNCTION studio_compose_alert_identity();
ALTER TABLE studio_compose_run_alerts ALTER COLUMN original_run_id SET NOT NULL;
ALTER TABLE studio_compose_run_alerts DROP CONSTRAINT IF EXISTS studio_compose_run_alerts_pkey;
ALTER TABLE studio_compose_run_alerts ADD PRIMARY KEY(original_run_id);
CREATE UNIQUE INDEX IF NOT EXISTS studio_compose_run_alerts_live_run_unique ON studio_compose_run_alerts(run_id);
ALTER TABLE studio_compose_run_alerts ALTER COLUMN run_id DROP NOT NULL;
ALTER TABLE studio_compose_run_alerts DROP CONSTRAINT IF EXISTS studio_compose_run_alerts_run_id_fkey;
ALTER TABLE studio_compose_run_alerts ADD CONSTRAINT studio_compose_run_alerts_run_id_fkey FOREIGN KEY(run_id) REFERENCES studio_node_runs(id) ON DELETE SET NULL;

-- Byte-bound asset metadata (nullable; old API remains compatible).
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS content_sha256 text;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS media_metadata jsonb;

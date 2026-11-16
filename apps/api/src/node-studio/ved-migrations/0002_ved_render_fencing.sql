-- VED render fencing hardening (HIS worker first-source review point 7).
-- Author: VED task agent (detached packet). The integrator reviews/applies;
-- renumber to the next free migration id at apply time. Matches
-- host/db/node-studio-schema.ts (claimToken, output FKs).
--
-- Versioned upgrade path: 0001 created the initial shape with
-- CREATE TABLE IF NOT EXISTS; this migration ALTERs that shape forward, so an
-- existing install upgrades cleanly instead of keeping the old shape forever.

BEGIN;

-- 1) Per-claim fencing token: a fresh uuid per claim attempt. Heartbeat,
--    settle, publish and cancel-ack all fence on (id, claim_token,
--    lease_expires_at > now()), so a stale attempt from the SAME worker
--    process (WORKER_ID is per-process, not per-attempt) can never settle a
--    newer lease.
ALTER TABLE studio_ved_render_jobs
  ADD COLUMN IF NOT EXISTS claim_token uuid;

-- claim_token present exactly while a lease is held (same coherence rule as
-- lease_owner; the existing lease_check constraint is replaced to include it).
ALTER TABLE studio_ved_render_jobs
  DROP CONSTRAINT IF EXISTS studio_ved_render_jobs_lease_check;
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_lease_check
  CHECK (
    (status IN ('leased', 'running', 'cancel_requested')
      AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL AND claim_token IS NOT NULL)
    OR
    (status NOT IN ('leased', 'running', 'cancel_requested')
      AND lease_owner IS NULL AND lease_expires_at IS NULL AND claim_token IS NULL)
  );

-- 2) Real composite binding, not a mere index: the unique INDEX from 0001
--    becomes a genuine UNIQUE constraint so a composite FK can reference it.
ALTER TABLE studio_video_edit_projects
  ADD CONSTRAINT studio_video_edit_projects_wf_node
  UNIQUE USING INDEX studio_video_edit_projects_wf_node;

--    Job (workflow_id, node_id) must match an EXISTING project row: a
--    mismatched user/workflow/node/project tuple is impossible at the DB
--    level, not just by application care. project_id keeps its own FK.
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_wf_node_fk
  FOREIGN KEY (workflow_id, node_id)
  REFERENCES studio_video_edit_projects (workflow_id, node_id)
  ON DELETE CASCADE;

-- 3) Output provenance FKs (review point 3): the output run row and asset
--    row are real references, and the output check now binds run + asset.
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_output_run_fk
  FOREIGN KEY (output_run_id) REFERENCES studio_node_runs (id) ON DELETE SET NULL;
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_output_asset_fk
  FOREIGN KEY (output_asset_id) REFERENCES studio_assets (id) ON DELETE SET NULL;

ALTER TABLE studio_ved_render_jobs
  DROP CONSTRAINT IF EXISTS studio_ved_render_jobs_output_check;
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_output_check
  CHECK (status <> 'succeeded' OR (output_asset_id IS NOT NULL AND output_run_id IS NOT NULL));

COMMIT;

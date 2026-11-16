-- VED render lifetime hardening (HIS v9 point 7).
-- Author: VED task agent (detached packet). The integrator reviews/applies;
-- renumber to the next free migration id at apply time.
--
-- 1) ONE project binding: the composite FK (workflow_id, node_id) ->
--    studio_video_edit_projects from 0002 is the only project reference.
--    project_id carried its own FK and could name a DIFFERENT project than
--    the (workflow_id, node_id) tuple - dropped; code joins the project
--    through the composite key.
-- 2) Output tombstone policy: the output RUN row is the durable history
--    (studio_node_runs has no delete path), so a succeeded job must keep
--    output_run_id. The output ASSET row is retention-swept media
--    (sweepExpiredAssets deletes expired rows; the FK's ON DELETE SET NULL
--    then nulls output_asset_id): a succeeded job with a null asset id is a
--    REAPED OUTPUT, not a constraint violation. The old both-nonnull CHECK
--    made ordinary asset expiry fail against the FK pair.
-- 3) Durable object-attempt manifest: every render output object is
--    registered BEFORE upload; the publish tx stamps published_at; the
--    worker's object sweeper reaps objects whose manifest never published
--    (unknown-commit retention becomes recoverable, not permanent).

BEGIN;

ALTER TABLE studio_ved_render_jobs
  DROP CONSTRAINT IF EXISTS studio_ved_render_jobs_project_id_fkey;
ALTER TABLE studio_ved_render_jobs
  DROP COLUMN IF EXISTS project_id;

ALTER TABLE studio_ved_render_jobs
  DROP CONSTRAINT IF EXISTS studio_ved_render_jobs_output_check;
ALTER TABLE studio_ved_render_jobs
  ADD CONSTRAINT studio_ved_render_jobs_output_check
  CHECK (status <> 'succeeded' OR output_run_id IS NOT NULL);

-- Tombstone inventory (HIS v10 points 6-7): the cleanup record must SURVIVE
-- deletion of the job, run, workflow, or user it belonged to - an uploaded
-- orphan object in R2 does not disappear because its owning row did. job_id
-- and run_id are therefore nullable SET NULL, and user_id is a plain audit
-- column with NO FK (also avoids the unquoted users(id) reference; the
-- canonical auth table is the quoted "user"). swept_at stamps ONLY after a
-- confirmed object delete, so a failed deletion stays retryable.
CREATE TABLE IF NOT EXISTS studio_ved_object_attempts (
  object_key   text PRIMARY KEY,
  job_id       uuid REFERENCES studio_ved_render_jobs (id) ON DELETE SET NULL,
  run_id       uuid REFERENCES studio_node_runs (id) ON DELETE SET NULL,
  user_id      text NOT NULL,
  size_bytes   bigint NOT NULL,
  sha256       text NOT NULL,
  content_type text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  swept_at     timestamptz
);
CREATE INDEX IF NOT EXISTS studio_ved_object_attempts_unpublished
  ON studio_ved_object_attempts (created_at) WHERE published_at IS NULL AND swept_at IS NULL;

COMMIT;

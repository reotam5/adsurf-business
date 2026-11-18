-- VED logical history (issue #5 contract): additive dedicated relational
-- history tables, never a JSON log inside the project document. One state
-- row per project (next_seq/cursor_seq/retained_from_seq); action rows with
-- monotonic never-reused seq, parent_seq, unique action_id, request digest,
-- kind/group, bounded reversible typed fragments, semantic hashes and the
-- settled result identity for idempotent acknowledgement replay. Hold rows
-- bind verified asset/font content ids to a retained action so save-time
-- cleanup never tombstones bytes an undo/redo still needs.
--
-- Forward/rollback review (release-gated, per contract): ADDITIVE ONLY.
-- Rollback = drop these three tables; project documents and all pre-existing
-- rows are untouched, and rollback keeps history rows/holds intact until the
-- drop is explicitly chosen. No existing table/column is altered.
BEGIN;

CREATE TABLE IF NOT EXISTS studio_ved_history_states (
  project_id uuid PRIMARY KEY REFERENCES studio_video_edit_projects(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  next_seq bigint NOT NULL DEFAULT 1,
  cursor_seq bigint NOT NULL DEFAULT 0, -- 0 = baseline before the oldest retained action
  retained_from_seq bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_ved_history_states_wf_node
  ON studio_ved_history_states (workflow_id, node_id);
CREATE INDEX IF NOT EXISTS studio_ved_history_states_owner
  ON studio_ved_history_states (owner_id);
ALTER TABLE studio_ved_history_states
  ADD CONSTRAINT studio_ved_history_states_seq_chk
  CHECK (next_seq >= 1 AND cursor_seq >= 0 AND retained_from_seq >= 1);

CREATE TABLE IF NOT EXISTS studio_ved_history_actions (
  project_id uuid NOT NULL REFERENCES studio_video_edit_projects(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  parent_seq bigint NOT NULL,
  action_id uuid NOT NULL,
  request_digest text NOT NULL,
  kind text NOT NULL,
  action_group text NOT NULL,
  label text NOT NULL,
  before_fragments jsonb NOT NULL,
  after_fragments jsonb NOT NULL,
  before_hash text NOT NULL,
  after_hash text NOT NULL,
  result_version integer NOT NULL,
  result_edit_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_ved_history_actions_action_id
  ON studio_ved_history_actions (project_id, action_id);
CREATE INDEX IF NOT EXISTS studio_ved_history_actions_parent
  ON studio_ved_history_actions (project_id, parent_seq);

CREATE TABLE IF NOT EXISTS studio_ved_history_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  seq bigint NOT NULL,
  kind text NOT NULL, -- asset | font
  ref_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Eviction and redo truncation delete their action rows; their holds go
  -- with them in the same transaction, never ad-hoc deletion.
  CONSTRAINT studio_ved_history_holds_action_fk
    FOREIGN KEY (project_id, seq)
    REFERENCES studio_ved_history_actions (project_id, seq)
    ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_ved_history_holds_unique
  ON studio_ved_history_holds (project_id, seq, kind, ref_id);
CREATE INDEX IF NOT EXISTS studio_ved_history_holds_ref
  ON studio_ved_history_holds (kind, ref_id);
ALTER TABLE studio_ved_history_holds
  ADD CONSTRAINT studio_ved_history_holds_kind_chk
  CHECK (kind IN ('asset', 'font'));

COMMIT;

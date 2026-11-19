-- VED sound favorites (issue #5 parity scope): additive account-scoped table.
-- PROVISIONAL journal id 0008 reserved through main; verify against the
-- actual host/migrations journal on the integration worktree (and against
-- VHS's history migration numbering) before wiring into the journal.
-- Idempotent: safe to re-run. No production execution is approved by this file.
--
-- One row per (owner, catalog sound). The sound id is the pinned
-- STARTER_CATALOG numericId; catalog metadata is derived server-side at read
-- time, never stored from client payloads. Owner deletion cascades; there is
-- no workflow binding (favorites are account-level).

CREATE TABLE IF NOT EXISTS studio_sound_favorites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  sound_id integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_sound_favorites_owner_sound
  ON studio_sound_favorites(owner_id, sound_id);
CREATE INDEX IF NOT EXISTS studio_sound_favorites_owner
  ON studio_sound_favorites(owner_id);

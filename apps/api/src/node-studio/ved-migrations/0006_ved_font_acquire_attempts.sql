-- VED font acquire-attempt manifest (HIS v16 group 3): the orphan
-- reconciler must never infer attempt state from age plus one
-- nontransactional reference query. Every staged font object gets a durable
-- attempt row BEFORE upload; the owning transaction marks it committed
-- atomically with the content row it created/revived/referenced, and the
-- failure path marks it aborted. The reconciler skips ANY key with a
-- pending attempt, and a fenced abort pass settles attempts whose owner
-- transaction is provably gone (user advisory lock acquired = no live
-- acquire transaction for that owner) and whose key no row references.
BEGIN;

CREATE TABLE IF NOT EXISTS studio_ved_font_acquire_attempts (
  attempt_id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending', -- pending | committed | aborted
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE INDEX IF NOT EXISTS studio_ved_font_acquire_attempts_status
  ON studio_ved_font_acquire_attempts (status, created_at);
ALTER TABLE studio_ved_font_acquire_attempts
  ADD CONSTRAINT studio_ved_font_acquire_attempts_status_chk
  CHECK (status IN ('pending', 'committed', 'aborted'));

COMMIT;

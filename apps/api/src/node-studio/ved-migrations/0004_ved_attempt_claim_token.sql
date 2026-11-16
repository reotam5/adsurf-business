BEGIN;

-- VED (HIS v11 area 8): bind each object-attempt manifest row to the exact
-- claim token that uploaded it. Publish stamps published_at only for its OWN
-- attempt (object_key + claim_token), and the sweeper's delete decision is
-- serialized against the publish transaction by a FOR UPDATE job-row lock
-- with a locked-state recheck - an unlocked expired-lease read can no longer
-- race a late commit.
ALTER TABLE studio_ved_object_attempts
  ADD COLUMN IF NOT EXISTS claim_token uuid;
CREATE INDEX IF NOT EXISTS studio_ved_object_attempts_claim_token
  ON studio_ved_object_attempts (claim_token);

COMMIT;

CREATE TABLE IF NOT EXISTS studio_signup_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_signup_attempts_hash_time_idx ON studio_signup_attempts(ip_hash, created_at);

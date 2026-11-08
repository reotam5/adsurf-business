-- EST automatic recovery attempts (sandbox development; consent wording review precedes rollout).
-- One row per automatic-collection attempt for a negative-balance debt. IMMUTABLE money facts
-- (amount_jpy, currency, rate_numerator/denominator, covered_credits, covered_debt_refs) are written
-- once at creation and never updated: retries reuse the same attempt, later catalog changes never
-- reprice it, and purchase/grant offsets are reconciled at settlement time against the recorded
-- covered debt only - never double-recovered.
CREATE TABLE IF NOT EXISTS studio_billing_recovery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id),
  idempotency_key text NOT NULL UNIQUE, -- recovery:<userId>:<debt fingerprint>
  status text NOT NULL DEFAULT 'pending', -- pending | succeeded | failed | superseded
  amount_jpy integer NOT NULL,        -- immutable
  currency text NOT NULL DEFAULT 'JPY', -- immutable
  rate_numerator integer NOT NULL,   -- immutable: exact rational rate snapshot (JPY per credit)
  rate_denominator integer NOT NULL, -- immutable: recoveryRatePerCredit() at creation
  covered_credits integer NOT NULL,   -- immutable: negative credits this attempt covers
  covered_debt_refs jsonb NOT NULL,   -- immutable: ledger entry ids / base keys whose debt is covered
  stripe_payment_intent_id text,
  failure_code text,
  failure_detail text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_recovery_attempts_user_idx ON studio_billing_recovery_attempts (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS studio_recovery_attempts_pi_idx ON studio_billing_recovery_attempts (stripe_payment_intent_id);
-- At most one live (pending) attempt per user: retries reuse it, a new debt shape waits for
-- the live attempt to resolve (succeeded/failed/superseded) before a new row is created.
CREATE UNIQUE INDEX IF NOT EXISTS studio_recovery_attempts_one_pending_idx
  ON studio_billing_recovery_attempts (user_id) WHERE status = 'pending';

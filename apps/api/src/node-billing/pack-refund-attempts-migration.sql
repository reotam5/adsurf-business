-- Durable pack refund ATTEMPTS (owner-initiated admin lane, pack-refunds.ts).
-- Mirrors the cash-lane attempt contract (refund.ts): one row per pack purchase
-- session; the Stripe idempotency key is stored BEFORE the merchant call and
-- reused verbatim on unknown-outcome retries; only a definitive merchant failure
-- advances attempt_count (a failed refund moved no money). Money facts are
-- immutable once recorded. status: created | merchant_pending |
-- merchant_succeeded | applied | failed.
CREATE TABLE IF NOT EXISTS studio_billing_pack_refund_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL UNIQUE,
  user_id text NOT NULL,
  payment_intent_id text NOT NULL,
  amount_minor integer NOT NULL,
  currency text NOT NULL,
  credits integer NOT NULL,
  attempt_count integer NOT NULL DEFAULT 1,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'created',
  provider_refund_id text,
  failure_reason text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_billing_pack_refund_attempts_user_idx ON studio_billing_pack_refund_attempts (user_id, created_at DESC);

-- Durable pack refund/dispute records (webhook-recorded, owner-visible on the admin
-- refunds view). NO automatic credit movement or refund execution. Approved manual
-- policy requires per-purchase eligibility review; aggregate pack credits stay put.
CREATE TABLE IF NOT EXISTS studio_billing_pack_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('refunded','disputed')),
  user_id text NOT NULL,
  session_id text NOT NULL,
  payment_intent_id text NOT NULL,
  amount_minor integer NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'recorded',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_billing_pack_refunds_user_idx ON studio_billing_pack_refunds (user_id, created_at DESC);

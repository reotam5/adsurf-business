-- Node-studio revamp billing schema (additive only; no legacy table changes).
-- Foreign keys intentionally have NO ON DELETE CASCADE: account deletion policy is unset
-- and financial/history rows (ledger, purchases, creator earnings) must never be wiped
-- silently. User deletion is blocked while billing rows exist (fail safe).
CREATE TABLE IF NOT EXISTS studio_billing_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id),
  workflow_id text,
  node_id text,
  model_id text,
  kie_credits integer NOT NULL,
  credits integer NOT NULL,
  parameters_hash text,
  expires_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_billing_quotes_user_idx ON studio_billing_quotes (user_id);

CREATE TABLE IF NOT EXISTS studio_billing_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES studio_billing_quotes(id),
  user_id text NOT NULL REFERENCES "user"(id),
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'open',
  provider_run_id text,
  credits_charged integer,
  created_at timestamp NOT NULL DEFAULT now(),
  settled_at timestamp
);
CREATE INDEX IF NOT EXISTS studio_billing_tickets_user_idx ON studio_billing_tickets (user_id);
-- Unique across tickets: one provider run can never be charged under two tickets.
CREATE UNIQUE INDEX IF NOT EXISTS studio_billing_tickets_provider_run_idx ON studio_billing_tickets (provider_run_id);

CREATE TABLE IF NOT EXISTS studio_billing_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id),
  idempotency_key text NOT NULL UNIQUE,
  entry_type text NOT NULL,
  amount integer NOT NULL,
  lot text NOT NULL,
  ref_type text,
  ref_id text,
  reversal_of uuid,
  metadata jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_billing_ledger_user_idx ON studio_billing_ledger (user_id);

CREATE TABLE IF NOT EXISTS studio_billing_lots (
  user_id text NOT NULL REFERENCES "user"(id),
  lot text NOT NULL,
  balance integer NOT NULL DEFAULT 0,
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_billing_lots_user_lot_idx ON studio_billing_lots (user_id, lot);

CREATE TABLE IF NOT EXISTS studio_billing_stripe_events (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  livemode boolean NOT NULL DEFAULT false,
  outcome text NOT NULL DEFAULT 'processed', -- processed | skipped (permanent reject, needs reconcile)
  detail text,
  processed_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS studio_billing_customers (
  user_id text PRIMARY KEY REFERENCES "user"(id),
  stripe_test_customer_id text,
  plan_key text,
  stripe_subscription_id text,
  plan_current_period_end timestamp,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  plan_grant_pending boolean NOT NULL DEFAULT false,
  updated_at timestamp NOT NULL DEFAULT now()
);

-- Checkout intents this server created, persisted BEFORE any external Stripe call so a DB
-- rollback can never orphan an unrecorded paid session. Webhook grants only against owned
-- intents; the plan customer+price+subscription association lands here at
-- checkout.session.completed and is required by invoice.paid before any benefit.
CREATE TABLE IF NOT EXISTS studio_billing_checkout_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text UNIQUE, -- null until the Stripe session exists
  user_id text NOT NULL REFERENCES "user"(id),
  item_key text NOT NULL,
  kind text NOT NULL, -- pack | plan
  status text NOT NULL DEFAULT 'pending', -- pending | completed | expired | failed
  stripe_customer_id text,
  stripe_price_id text,
  stripe_subscription_id text,
  expires_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_checkout_intents_user_idx ON studio_billing_checkout_intents (user_id);

CREATE TABLE IF NOT EXISTS studio_workflow_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id text NOT NULL,
  buyer_id text NOT NULL REFERENCES "user"(id),
  seller_id text NOT NULL REFERENCES "user"(id),
  price_credits integer NOT NULL,
  earning_tenths_jpy integer NOT NULL,
  platform_tenths_jpy integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_purchases_workflow_idx ON studio_workflow_purchases (workflow_id);
CREATE INDEX IF NOT EXISTS studio_purchases_buyer_idx ON studio_workflow_purchases (buyer_id);

CREATE TABLE IF NOT EXISTS studio_creator_earnings_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id text NOT NULL REFERENCES "user"(id),
  idempotency_key text NOT NULL UNIQUE,
  entry_type text NOT NULL,
  amount_tenths_jpy integer NOT NULL,
  purchase_id uuid,
  metadata jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_creator_earnings_creator_idx ON studio_creator_earnings_ledger (creator_id);

CREATE TABLE IF NOT EXISTS studio_creator_balances (
  creator_id text PRIMARY KEY REFERENCES "user"(id),
  balance_tenths_jpy integer NOT NULL DEFAULT 0,
  stripe_connect_account_id text,
  connect_details_submitted boolean NOT NULL DEFAULT false,
  updated_at timestamp NOT NULL DEFAULT now()
);

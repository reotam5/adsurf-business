-- Versioned CURRENT plan binding for agreed plan changes. Detached: no rollout, no seed,
-- no backfill, no provider call, no grant. Originals (studio_plan_sale_subscriptions and
-- all purchase records) are NEVER rewritten by this table. Requires
-- plan-change-migration.sql (studio_plan_change_requests) applied first.
CREATE TABLE IF NOT EXISTS studio_plan_current_bindings (
 subscription_id text NOT NULL,
 version integer NOT NULL CHECK (version >= 1),
 user_id text NOT NULL REFERENCES "user"(id),
 plan_key text NOT NULL,
 sale_id uuid NOT NULL,
 billing_interval text NOT NULL CHECK (billing_interval IN ('month','year')),
 stripe_price_id text NOT NULL,
 currency text NOT NULL CHECK (currency = 'usd'),
 amount_minor integer NOT NULL CHECK (amount_minor > 0),
 monthly_credits integer NOT NULL CHECK (monthly_credits > 0),
 origin text NOT NULL CHECK (origin IN ('upgrade','downgrade')),
 plan_change_request_id uuid NOT NULL REFERENCES studio_plan_change_requests(id),
 provider_invoice_id text NOT NULL,
 livemode boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (subscription_id, version),
 UNIQUE (plan_change_request_id)
);
-- Versions are insert-only: history is never rewritten or deleted.
CREATE OR REPLACE FUNCTION studio_plan_current_bindings_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'current binding versions are insert-only';
END $$;
DROP TRIGGER IF EXISTS studio_plan_current_bindings_no_rewrite ON studio_plan_current_bindings;
CREATE TRIGGER studio_plan_current_bindings_no_rewrite BEFORE UPDATE OR DELETE ON studio_plan_current_bindings FOR EACH ROW EXECUTE FUNCTION studio_plan_current_bindings_immutable();

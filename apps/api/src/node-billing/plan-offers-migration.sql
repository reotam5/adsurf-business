-- VAL pricing lane: versioned plan offers + per-subscription offer binding.
-- ADDITIVE CANDIDATE ONLY. Idempotent. Never applied to any host DB by the author;
-- apply is a lead/HIS review step, same convention as money-migration.sql.
--
-- Purpose (user-approved scope carried by main 2026-11-13):
-- - Admin-controlled plan pricing with draft/published separation.
-- - Catalog display and checkout creation read the SAME published offer (one source).
-- - Publishing creates a NEW Stripe price and affects NEW purchases only; existing
--   subscriptions keep their purchase-time price (grandfathered), bound here.
--
-- Conventions: timestamps are timestamptz (same as studio_money_*); NO ON DELETE
-- CASCADE anywhere (financial rows survive account deletion attempts, same guard
-- as the rest of node-billing).

-- Legacy-shape guard (v7.3 convention): if a table with our name exists in an
-- incompatible shape, RAISE instead of silently no-oping via IF NOT EXISTS.
DO $$
BEGIN
  IF to_regclass('studio_plan_offers') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'studio_plan_offers' AND column_name = 'price_jpy' AND data_type = 'integer'
  ) THEN
    RAISE EXCEPTION 'studio_plan_offers exists with incompatible shape - explicit human decision required';
  END IF;
  IF to_regclass('studio_plan_subscription_offers') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'studio_plan_subscription_offers' AND column_name = 'stripe_subscription_id' AND data_type = 'text'
  ) THEN
    RAISE EXCEPTION 'studio_plan_subscription_offers exists with incompatible shape - explicit human decision required';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS studio_plan_offers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key        text NOT NULL,                 -- plan_intro | plan_mid | plan_pro (stable IDs; display names are web-side)
  version         integer NOT NULL,              -- per-plan monotonically increasing, v1 = migration seed from PLANS constants
  status          text NOT NULL DEFAULT 'draft', -- draft | publishing | published | archived
  price_jpy       integer NOT NULL CHECK (price_jpy > 0),
  currency        text NOT NULL DEFAULT 'jpy',
  stripe_price_id text,                          -- NULL until publish creates the Stripe price; v1 seed resolves via lookup_key
  lookup_key      text NOT NULL,                 -- v1: studio_<plan_key> (existing seed); publish: studio_<plan_key>_v<version>
  published_at    timestamp with time zone,
  created_at      timestamp with time zone NOT NULL DEFAULT now(),
  updated_at      timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE (plan_key, version)
);

-- Exactly one published offer per plan (catalog + checkout read it).
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_offers_one_published
  ON studio_plan_offers (plan_key) WHERE status = 'published';
-- Exactly one draft per plan (admin edit surface; NEVER read by catalog/checkout).
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_offers_one_draft
  ON studio_plan_offers (plan_key) WHERE status = 'draft';

-- Immutable per-subscription binding: the offer facts the subscriber actually bought.
-- Webhook invoice.paid compares against THIS row, never the current published offer,
-- so a price change can never reject a grandfathered renewal.
CREATE TABLE IF NOT EXISTS studio_plan_subscription_offers (
  stripe_subscription_id text PRIMARY KEY,
  user_id              text NOT NULL,
  plan_key             text NOT NULL,
  offer_id             uuid REFERENCES studio_plan_offers (id), -- nullable: defensive binds from intent data only
  price_jpy            integer NOT NULL,                        -- bound at checkout.session.completed / first invoice.paid
  stripe_price_id      text,
  bound_at             timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_plan_sub_offers_user_idx ON studio_plan_subscription_offers (user_id);

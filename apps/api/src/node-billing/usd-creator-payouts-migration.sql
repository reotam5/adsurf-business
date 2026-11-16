CREATE TABLE IF NOT EXISTS studio_creator_payouts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),creator_id text NOT NULL REFERENCES "user"(id),
 gross_usd_micros bigint NOT NULL CHECK(gross_usd_micros>0),
 sending_fee_usd_micros bigint,net_usd_micros bigint,residual_usd_micros bigint,
 fee_collection text,fee_reference text,fee_quote_expires_at timestamptz,
 status text NOT NULL DEFAULT 'pending_commit',stripe_connect_account_id text,stripe_transfer_id text,
 idempotency_key text NOT NULL UNIQUE,committed_by text,committed_at timestamptz,
 transfer_amount_minor bigint,transfer_currency text,failure_code text,failure_detail text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((sending_fee_usd_micros IS NULL AND net_usd_micros IS NULL AND residual_usd_micros IS NULL AND fee_collection IS NULL AND fee_reference IS NULL AND fee_quote_expires_at IS NULL)
 OR (sending_fee_usd_micros IS NOT NULL AND sending_fee_usd_micros>=0 AND net_usd_micros IS NOT NULL AND net_usd_micros>0 AND residual_usd_micros IS NOT NULL AND residual_usd_micros=0
 AND gross_usd_micros=sending_fee_usd_micros+net_usd_micros+residual_usd_micros
 AND fee_collection IS NOT NULL AND fee_collection IN ('platform_withheld','provider_deducted')
 AND fee_reference IS NOT NULL AND length(fee_reference)>0 AND fee_quote_expires_at IS NOT NULL
 AND transfer_currency IS NOT NULL AND transfer_currency='USD' AND transfer_amount_minor IS NOT NULL
 AND transfer_amount_minor*10000=CASE WHEN fee_collection='platform_withheld' THEN net_usd_micros ELSE gross_usd_micros END))
);
CREATE INDEX IF NOT EXISTS studio_creator_payouts_creator_idx ON studio_creator_payouts(creator_id);
CREATE TABLE IF NOT EXISTS studio_creator_payout_allocations (
 payout_id uuid NOT NULL REFERENCES studio_creator_payouts(id),reward_id uuid NOT NULL REFERENCES studio_creator_usage_rewards(id),gross_usd_micros bigint NOT NULL CHECK(gross_usd_micros>0),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(payout_id,reward_id)
);
CREATE INDEX IF NOT EXISTS studio_creator_payout_allocations_reward_idx ON studio_creator_payout_allocations(reward_id);
CREATE TABLE IF NOT EXISTS studio_creator_payout_refund_diagnostics (
 payout_id uuid NOT NULL REFERENCES studio_creator_payouts(id),reward_id uuid NOT NULL REFERENCES studio_creator_usage_rewards(id),creator_id text NOT NULL,gross_usd_micros bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(payout_id,reward_id)
);

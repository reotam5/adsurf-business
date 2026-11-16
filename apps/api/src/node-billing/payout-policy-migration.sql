-- Owner-configurable creator payout policy (payout-policy-config.ts). Single-row
-- config (id = 1). NULL = UNSET = fail closed exactly as the hardcoded
-- PAYOUT_POLICY nulls did. Writes are the owner's attestation; updated_by and
-- note record who attested and why. No value is seeded here.
CREATE TABLE IF NOT EXISTS studio_billing_payout_policy (
  id integer PRIMARY KEY CHECK (id = 1),
  minimum_usd_micros bigint,                -- NULL unset; 0 = explicitly no minimum
  schedule text CHECK (schedule IS NULL OR schedule IN ('on_request','month_end')),
  fee_flat_usd_micros bigint,               -- NULL unset; owner-attested contract fee component
  fee_bps integer,                          -- NULL unset; basis points of gross
  fee_collection text CHECK (fee_collection IS NULL OR fee_collection IN ('platform_withheld','provider_deducted')),
  note text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

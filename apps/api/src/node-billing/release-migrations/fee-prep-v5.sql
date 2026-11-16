-- BIL #12 P1/P2: fee component registry, obligation sets, quote PREPs.
-- NOT APPLIED. New append-only tables; no changes to existing tables,
-- functions, or constraints; nothing wired; no seed data (HIS A).
-- v5 (HIS 05:26:31): explicit scope-dependency completeness state on BOTH
-- tables (EXACT_ROUTE_COMPLETE requires dependency_evidence naming why the
-- available route scope suffices; UNKNOWN/REQUIRES_UNAVAILABLE_FACTS always
-- held); percent basis_currency NULL branch closed in the CHECK.
-- v4 (HIS 05:22:39): full exact-match scope tuple on BOTH tables
-- (platform_account_id, livemode, lane, recipient_country, connect_account_id,
-- currency - route/account/currency specific, no wildcards); NOT_APPLICABLE
-- evidence requires a validity start; percent kinds declare USD basis
-- currency (runtime mirror); unique indexes match the full scope. Source
-- review only this round: no migration execution, no DB/runtime probes.
-- v3 (HIS 05:15:13): conversion-exclusion CHECK aligned with runtime;
-- NULL-safe uniqueness/containment; evidence for every permitting state
-- INCLUDING no-conversion; constrained collection/recovery semantics.

CREATE TABLE IF NOT EXISTS studio_fee_components (
  id                       BIGSERIAL PRIMARY KEY,
  version                  BIGINT NOT NULL,
  kind                     TEXT NOT NULL CHECK (kind IN (
                             'payout_send_percent','payout_send_flat','funds_routing_percent',
                             'cross_border_percent','fx_conversion','monthly_active_account')),
  platform_account_id      TEXT NOT NULL,
  livemode                 BOOLEAN NOT NULL,
  lane                     TEXT NOT NULL CHECK (lane IN ('domestic','cross_border')),
  recipient_country        TEXT NOT NULL CHECK (recipient_country ~ '^[A-Z]{2}$'),
  connect_account_id       TEXT NOT NULL CHECK (connect_account_id ~ '^[A-Za-z0-9_]+$'),
  currency                 TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_state               TEXT NOT NULL CHECK (rate_state IN ('UNKNOWN','KNOWN')),
  rate_evidence            TEXT,
  rate_bps                 BIGINT CHECK (rate_bps IS NULL OR (rate_bps >= 0 AND rate_bps <= 10000)),
  rate_flat_minor          BIGINT CHECK (rate_flat_minor IS NULL OR rate_flat_minor >= 0),
  rate_currency            TEXT CHECK (rate_currency IS NULL OR rate_currency ~ '^[A-Z]{3}$'),
  basis_kind               TEXT NOT NULL CHECK (basis_kind IN (
                             'GROSS_USD','TRANSFER_AMOUNT_USD','PAYOUT_VOLUME_USD',
                             'PER_ACCOUNT_MONTH','PER_PAYMENT')),
  basis_value_micros       BIGINT,
  basis_currency           TEXT,
  basis_period             TEXT,
  basis_scope              TEXT,
  basis_equation           TEXT,
  basis_rounding           TEXT,
  effective_from           TIMESTAMPTZ,
  effective_to             TIMESTAMPTZ,
  applicability            TEXT NOT NULL CHECK (applicability IN ('UNKNOWN','CONFIRMED','NOT_APPLICABLE')),
  applicability_evidence   TEXT,
  fx_state                 TEXT NOT NULL CHECK (fx_state IN ('UNKNOWN','CONFIRMED','NO_CONVERSION_REQUIRED')),
  fx_evidence              TEXT,
  conversion_num           BIGINT,
  conversion_den           BIGINT CHECK (conversion_den IS NULL OR conversion_den > 0),
  conversion_basis         TEXT,
  collection_state         TEXT NOT NULL CHECK (collection_state IN ('UNKNOWN','CONFIRMED')),
  collection_channel       TEXT CHECK (collection_channel IS NULL OR collection_channel IN
                             ('PLATFORM_BILLED_MONTHLY','PROVIDER_DEDUCTED')),
  collection_evidence      TEXT,
  recovery_state           TEXT NOT NULL CHECK (recovery_state IN ('UNKNOWN','APPROVED')),
  recovery_semantics       TEXT CHECK (recovery_semantics IS NULL OR recovery_semantics IN
                             ('WITHHELD_FROM_PAYOUT','MONTH_END_RECONCILE','NONE')),
  recovery_evidence        TEXT,
  dependency_state         TEXT NOT NULL CHECK (dependency_state IN
                             ('UNKNOWN','REQUIRES_UNAVAILABLE_FACTS','EXACT_ROUTE_COMPLETE')),
  dependency_evidence      TEXT,
  source                   TEXT NOT NULL,
  attested_by              TEXT NOT NULL,
  attested_at              TIMESTAMPTZ NOT NULL,
  retired_at               TIMESTAMPTZ,
  -- Rate-field shape matches kind.
  CONSTRAINT fee_comp_rate_shape CHECK (
    CASE WHEN kind LIKE '%\_percent' ESCAPE '\'
         THEN rate_flat_minor IS NULL AND rate_currency IS NULL
         ELSE rate_bps IS NULL END),
  -- KNOWN rates are evidenced and carry a validity start.
  CONSTRAINT fee_comp_rate_known CHECK (
    rate_state <> 'KNOWN' OR (
      rate_evidence IS NOT NULL AND btrim(rate_evidence) <> '' AND
      effective_from IS NOT NULL AND
      CASE WHEN kind LIKE '%\_percent' ESCAPE '\'
           THEN rate_bps IS NOT NULL
           ELSE rate_flat_minor IS NOT NULL AND rate_currency IS NOT NULL END)),
  -- UNKNOWN rates carry no value fields.
  CONSTRAINT fee_comp_rate_unknown CHECK (
    rate_state <> 'UNKNOWN' OR (rate_bps IS NULL AND rate_flat_minor IS NULL AND rate_currency IS NULL)),
  -- Every permitting applicability state is evidenced; NOT_APPLICABLE
  -- evidence also requires a validity start (HIS 05:22 #2).
  CONSTRAINT fee_comp_applicability_ev CHECK (
    applicability = 'UNKNOWN' OR (
      applicability_evidence IS NOT NULL AND btrim(applicability_evidence) <> '' AND
      (applicability <> 'NOT_APPLICABLE' OR effective_from IS NOT NULL))),
  -- Percent kinds declare a USD basis currency (runtime mirror, 05:22 #2);
  -- NULL basis_currency explicitly rejected (CHECK NULL would pass, 05:26).
  CONSTRAINT fee_comp_percent_basis_usd CHECK (
    kind NOT LIKE '%\_percent' ESCAPE '\' OR
    (basis_currency IS NOT NULL AND basis_currency = 'USD')),
  -- Every permitting fx state is evidenced, INCLUDING no-conversion.
  CONSTRAINT fee_comp_fx_ev CHECK (
    fx_state = 'UNKNOWN' OR (fx_evidence IS NOT NULL AND btrim(fx_evidence) <> '')),
  -- Conversion fields are a pair.
  CONSTRAINT fee_comp_conversion_pair CHECK (
    (conversion_num IS NULL) = (conversion_den IS NULL)),
  -- Conversion fields forbidden exactly where the runtime rejects them:
  -- percent kinds and any null/USD rate currency (aligned with runtime).
  CONSTRAINT fee_comp_conversion_exclusion CHECK (
    NOT (kind LIKE '%\_percent' ESCAPE '\' OR rate_currency IS NULL OR rate_currency = 'USD')
    OR (conversion_num IS NULL AND conversion_den IS NULL AND conversion_basis IS NULL)),
  -- Non-USD flat rates require an evidenced conversion (runtime mirror).
  CONSTRAINT fee_comp_conversion_required CHECK (
    rate_currency IS NULL OR rate_currency = 'USD' OR
    (conversion_num IS NOT NULL AND conversion_den IS NOT NULL AND
     conversion_basis IS NOT NULL AND btrim(conversion_basis) <> '')),
  -- Confirmed collection needs evidence AND a supported semantic value.
  CONSTRAINT fee_comp_collection CHECK (
    collection_state <> 'CONFIRMED' OR
    (collection_evidence IS NOT NULL AND btrim(collection_evidence) <> '' AND
     collection_channel IS NOT NULL)),
  -- Approved recovery needs evidence AND a supported semantic value.
  CONSTRAINT fee_comp_recovery CHECK (
    recovery_state <> 'APPROVED' OR
    (recovery_evidence IS NOT NULL AND btrim(recovery_evidence) <> '' AND
     recovery_semantics IS NOT NULL)),
  -- Scope completeness: EXACT_ROUTE_COMPLETE requires evidence naming why
  -- the available route scope suffices; other states are always held (05:26).
  CONSTRAINT fee_comp_dependency_ev CHECK (
    dependency_state <> 'EXACT_ROUTE_COMPLETE' OR
    (dependency_evidence IS NOT NULL AND btrim(dependency_evidence) <> '')),
  -- Effective interval well-formed when both ends present.
  CONSTRAINT fee_comp_effective_interval CHECK (
    effective_from IS NULL OR effective_to IS NULL OR effective_to > effective_from)
);

-- Uniqueness matches the runtime's exact-match scope (HIS 05:22 #1).
CREATE UNIQUE INDEX IF NOT EXISTS fee_comp_live_scope_uniq
  ON studio_fee_components (kind, platform_account_id, livemode, lane,
                            recipient_country, connect_account_id, currency)
  WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS studio_fee_obligation_sets (
  id                   BIGSERIAL PRIMARY KEY,
  version              BIGINT NOT NULL,
  platform_account_id  TEXT NOT NULL,
  livemode             BOOLEAN NOT NULL,
  lane                 TEXT NOT NULL CHECK (lane IN ('domestic','cross_border')),
  recipient_country    TEXT NOT NULL CHECK (recipient_country ~ '^[A-Z]{2}$'),
  connect_account_id   TEXT NOT NULL CHECK (connect_account_id ~ '^[A-Za-z0-9_]+$'),
  currency             TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  effective_from       TIMESTAMPTZ NOT NULL,
  effective_to         TIMESTAMPTZ,
  required_kinds       TEXT[] NOT NULL CHECK (cardinality(required_kinds) > 0),
  evidence_ref         TEXT NOT NULL CHECK (btrim(evidence_ref) <> ''),
  dependency_state     TEXT NOT NULL CHECK (dependency_state IN
                         ('UNKNOWN','REQUIRES_UNAVAILABLE_FACTS','EXACT_ROUTE_COMPLETE')),
  dependency_evidence  TEXT,
  recorded_by          TEXT NOT NULL,
  recorded_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at           TIMESTAMPTZ,
  -- No duplicate kinds: each supported kind appears at most once
  -- (subqueries are not allowed in CHECK; array_positions is pure).
  CONSTRAINT fee_set_kinds_unique CHECK (
    coalesce(cardinality(array_positions(required_kinds,'payout_send_percent')),0) <= 1 AND
    coalesce(cardinality(array_positions(required_kinds,'payout_send_flat')),0) <= 1 AND
    coalesce(cardinality(array_positions(required_kinds,'funds_routing_percent')),0) <= 1 AND
    coalesce(cardinality(array_positions(required_kinds,'cross_border_percent')),0) <= 1 AND
    coalesce(cardinality(array_positions(required_kinds,'fx_conversion')),0) <= 1 AND
    coalesce(cardinality(array_positions(required_kinds,'monthly_active_account')),0) <= 1),
  -- Only supported kinds, and no NULL elements (containment is NULL-lax;
  -- array_position uses IS NOT DISTINCT FROM and finds them).
  CONSTRAINT fee_set_kinds_known CHECK (
    required_kinds <@ ARRAY['payout_send_percent','payout_send_flat','funds_routing_percent',
                            'cross_border_percent','fx_conversion','monthly_active_account']::text[]
    AND array_position(required_kinds, NULL) IS NULL),
  CONSTRAINT fee_set_effective_interval CHECK (
    effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT fee_set_dependency_ev CHECK (
    dependency_state <> 'EXACT_ROUTE_COMPLETE' OR
    (dependency_evidence IS NOT NULL AND btrim(dependency_evidence) <> ''))
);

-- Uniqueness matches the runtime's exact-match scope (HIS 05:22 #1).
CREATE UNIQUE INDEX IF NOT EXISTS fee_set_live_scope_uniq
  ON studio_fee_obligation_sets (platform_account_id, livemode, lane,
                                 recipient_country, connect_account_id, currency)
  WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS studio_fee_quote_preps (
  prep_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  caller_key        TEXT NOT NULL UNIQUE,
  payout_id         UUID NOT NULL,
  content_hash      TEXT NOT NULL,
  request_hash      TEXT NOT NULL,
  total_usd_micros  BIGINT NOT NULL CHECK (total_usd_micros >= 0),
  payload           TEXT NOT NULL,
  nonce             TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS fee_quote_preps_payout_idx ON studio_fee_quote_preps (payout_id);

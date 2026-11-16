-- Residual accounting v1.5 (accepted v1.4 contents verbatim + R3 route
-- binding columns). NEW FILE, run WITH the code
-- deploy. ONE transaction: the CHECK widening, transfer_route column,
-- reservation sequence and the journal tables land together, so no write
-- can hit a constraint that forbids it.
-- No data migration: residual stays 0 on all existing rows, no legs/journal
-- rows exist before the first v1.2 payout. Legacy succeeded rows carry no
-- settle event and are invertible only when empty (code guard).
-- Live DDL settled by direct read-only production read 04:23:46
-- (prod3161-payout-ddl-4eebb855.out): conname 'studio_creator_payouts_check'
-- matches the residual=0 form below; allocations PRIMARY KEY
-- (payout_id, reward_id) EXISTS; all payout/reward ids are uuid;
-- creator FK references "user"(id).
BEGIN;

-- F3/review point 6: the verified fee quote's transfer route is persisted and
-- re-validated on replay; NULL before commit.
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS transfer_route text;

-- Review point 2 (priority): durable monotonic reservation sequence. Assigned
-- by nextval UNDER the creator advisory in the request path, so sequence
-- order IS request serialization order (created_at is transaction-start,
-- before the advisory wait, and JS timestamp conversion loses microseconds).
-- NULL on legacy rows; the code treats NULL as ranking OLDEST - no backfill,
-- no invented values.
CREATE SEQUENCE IF NOT EXISTS studio_creator_payout_reservation_seq;
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS reservation_seq bigint;

-- LEGACY GATE (v1.2 review point 1, v1.3 review point 5): the strong
-- transfer_route NOT NULL requirement below is justified by the integrator's
-- live read-only production read at 04:31:57 - studio_creator_payouts TOTAL
-- 0, committed fee rows 0, nonterminal 0. This migration re-checks that
-- INLINE, inside the transaction, AFTER the column exists (any committed
-- fee row would carry a NULL route by definition) and FAILS CLOSED if the
-- world changed between the read and the apply. No manual variant, no
-- deploy-time placeholder, no backfilled route string.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM studio_creator_payouts WHERE sending_fee_usd_micros IS NOT NULL) THEN
    RAISE EXCEPTION 'legacy committed fee rows exist without recorded transfer_route - stop, escalate to owner; do not apply a route constraint variant or backfill a route';
  END IF;
END $$;

-- Constraint source: live DDL, conname 'studio_creator_payouts_check'. The
-- ONLY change vs live is residual_usd_micros = 0 -> BETWEEN 0 AND 9999
-- (creator-owned sub-cent dust; gross = fee + net + residual unchanged,
-- platform_withheld transfer = net unchanged, provider_deducted transfer =
-- gross with residual 0 and whole-cent net unchanged = the retained cent
-- gate). The widened constraint still admits every existing residual=0 row.
ALTER TABLE studio_creator_payouts DROP CONSTRAINT studio_creator_payouts_check;
ALTER TABLE studio_creator_payouts ADD CONSTRAINT studio_creator_payouts_check CHECK (
  (
    (sending_fee_usd_micros IS NULL) AND (net_usd_micros IS NULL) AND (residual_usd_micros IS NULL)
    AND (fee_collection IS NULL) AND (fee_reference IS NULL) AND (fee_quote_expires_at IS NULL)
  ) OR (
    (sending_fee_usd_micros IS NOT NULL) AND (sending_fee_usd_micros >= 0)
    AND (net_usd_micros IS NOT NULL) AND (net_usd_micros > 0)
    AND (residual_usd_micros IS NOT NULL)
    AND (residual_usd_micros >= 0) AND (residual_usd_micros <= 9999)
    AND (gross_usd_micros = ((sending_fee_usd_micros + net_usd_micros) + residual_usd_micros))
    AND (fee_collection IS NOT NULL)
    AND (fee_collection = ANY (ARRAY['platform_withheld'::text, 'provider_deducted'::text]))
    AND (fee_reference IS NOT NULL) AND (length(fee_reference) > 0)
    AND (fee_quote_expires_at IS NOT NULL)
    -- Strong route requirement, justified by the live read + inline gate
    -- above (no legacy fee rows can exist when this runs).
    AND (transfer_route IS NOT NULL) AND (length(transfer_route) > 0)
    -- Review point 6 DB backstop: provider_deducted keeps residual 0 at the
    -- database too, not only in the application cent gate.
    AND (fee_collection <> 'provider_deducted' OR residual_usd_micros = 0)
    AND (transfer_currency IS NOT NULL) AND (transfer_currency = 'USD'::text)
    AND (transfer_amount_minor IS NOT NULL)
    AND ((transfer_amount_minor * 10000) =
      CASE
        WHEN (fee_collection = 'platform_withheld'::text) THEN net_usd_micros
        ELSE gross_usd_micros
      END)
  )
);

-- Frozen signed adjustment legs (v1.1 section 1). Positive pays root credit;
-- negative withholds root deficit against exact backing. Immutable once
-- inserted (no UPDATE path in code); settlement state derives from the owning
-- payout's status - never a second mutable store.
CREATE TABLE IF NOT EXISTS studio_creator_payout_adjustment_legs (
  payout_id         uuid   NOT NULL REFERENCES studio_creator_payouts(id),
  root_payout_id    uuid   NOT NULL REFERENCES studio_creator_payouts(id),
  amount_usd_micros bigint NOT NULL CHECK (amount_usd_micros <> 0),
  seq               int    NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payout_id, root_payout_id),
  CHECK (root_payout_id <> payout_id)
);
CREATE INDEX IF NOT EXISTS creator_payout_adjustment_legs_root
  ON studio_creator_payout_adjustment_legs (root_payout_id);

-- Exact backing links for negative legs (capacity accounting, not spend).
-- allocations PRIMARY KEY (payout_id, reward_id) CONFIRMED on live DDL
-- (prod3161 read 04:23:46), so the composite FK below is valid.
CREATE TABLE IF NOT EXISTS studio_creator_payout_adjustment_backing (
  payout_id         uuid   NOT NULL,
  root_payout_id    uuid   NOT NULL,
  reward_id         uuid   NOT NULL REFERENCES studio_creator_usage_rewards(id),
  offset_usd_micros bigint NOT NULL CHECK (offset_usd_micros > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payout_id, root_payout_id, reward_id),
  FOREIGN KEY (payout_id, root_payout_id)
    REFERENCES studio_creator_payout_adjustment_legs (payout_id, root_payout_id),
  FOREIGN KEY (root_payout_id, reward_id)
    REFERENCES studio_creator_payout_allocations (payout_id, reward_id)
);
CREATE INDEX IF NOT EXISTS creator_payout_adjustment_backing_reward
  ON studio_creator_payout_adjustment_backing (reward_id);

-- Append-only settlement journal (v1.1 sections 2/8). One unique event per
-- (payout, kind); a reverse event references the exact settle it inverts.
CREATE TABLE IF NOT EXISTS studio_creator_payout_settlement_events (
  id                uuid   NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  payout_id         uuid   NOT NULL REFERENCES studio_creator_payouts(id),
  creator_id        text   NOT NULL REFERENCES "user"(id),
  event_kind        text   NOT NULL CHECK (event_kind IN ('settle','reverse')),
  reverses_event_id uuid   REFERENCES studio_creator_payout_settlement_events(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payout_id, event_kind),
  CHECK ((event_kind = 'settle' AND reverses_event_id IS NULL)
      OR (event_kind = 'reverse' AND reverses_event_id IS NOT NULL))
);

-- Per-root signed contributions of an event. Settle writes +d_P to the own
-- root and -j to each leg root; reverse writes exact negations (code inserts
-- them from the referenced settle's rows, so an inverse cannot exceed the
-- applied event). V_root = SUM(amount) over all events - the only economic
-- balance.
CREATE TABLE IF NOT EXISTS studio_creator_payout_settlement_legs (
  event_id          uuid   NOT NULL REFERENCES studio_creator_payout_settlement_events(id),
  root_payout_id    uuid   NOT NULL REFERENCES studio_creator_payouts(id),
  amount_usd_micros bigint NOT NULL CHECK (amount_usd_micros <> 0),
  PRIMARY KEY (event_id, root_payout_id)
);
CREATE INDEX IF NOT EXISTS creator_payout_settlement_legs_root
  ON studio_creator_payout_settlement_legs (root_payout_id);


-- R3 route execution binding (HIS R3 design review 2026-11-15). Commit
-- persists the FRESH verified destination country beside the transfer_route
-- fingerprint; post-hoc verification writes ONLY the route_check diagnostic
-- columns - never status, ledger, or fee readiness. All nullable: existing
-- rows (live table read 04:31:57: 0 rows) need nothing.
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS destination_country text;
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS route_check text;
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS route_check_detail text;
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS route_check_transfer_id text;
ALTER TABLE studio_creator_payouts ADD COLUMN IF NOT EXISTS route_checked_at timestamptz;
ALTER TABLE studio_creator_payouts ADD CONSTRAINT studio_creator_payouts_route_check CHECK (
  (route_check IS NULL AND route_check_detail IS NULL AND route_check_transfer_id IS NULL AND route_checked_at IS NULL)
  OR (route_check IS NOT NULL AND route_check = ANY (ARRAY['match'::text, 'mismatch'::text, 'unknown'::text])
      AND route_check_detail IS NOT NULL AND route_check_transfer_id IS NOT NULL AND route_checked_at IS NOT NULL)
);
ALTER TABLE studio_creator_payouts ADD CONSTRAINT studio_creator_payouts_destination_country CHECK (
  destination_country IS NULL OR destination_country ~ '^[a-z]{2}$'
);

COMMIT;

-- Node Studio revamp: additive migration (API worker scope). Creates only new
-- studio_-prefixed tables; legacy tables and the billing worker's migration.sql
-- are untouched. Idempotent: safe to re-run. Lead wires this into
-- scripts/ensure-schema.mjs after review.
-- Run order note (per lead): billing migration.sql first, then this file.
-- studio_* tables here have no FK into billing tables.

CREATE TABLE IF NOT EXISTS studio_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name text NOT NULL,
  graph jsonb NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
  visibility text NOT NULL DEFAULT 'private',
  price_credits integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  version integer NOT NULL DEFAULT 1,
  copied_from_id uuid REFERENCES studio_workflows(id) ON DELETE SET NULL,
  published_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_workflows_owner_idx ON studio_workflows(owner_id);
CREATE INDEX IF NOT EXISTS studio_workflows_public_idx ON studio_workflows(visibility, status);

CREATE TABLE IF NOT EXISTS studio_node_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  node_type text NOT NULL,
  model_id text,
  quote_id text,
  ticket_id text,
  status text NOT NULL DEFAULT 'queued',
  kie_task_id text,
  kie_credits_consumed text,
  kie_credits_provenance text,
  credits_charged integer NOT NULL DEFAULT 0,
  input_hash text,
  request_snapshot jsonb,
  usage_pending boolean NOT NULL DEFAULT false,
  error_message text,
  output jsonb,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
-- (no DROP of v23's interim sweep_done: non-additive and unnecessary - if a
-- worktree DB ever created it, the unused column is simply retained.)
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS sweep_attempted_at timestamp;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS sweep_next_attempt_at timestamp;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS sweep_last_clean_at timestamp;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS sweep_failures integer NOT NULL DEFAULT 0;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS sweep_clean_streak integer NOT NULL DEFAULT 0;
-- Partial index: only rows the reconciliation sweep can ever select.
CREATE INDEX IF NOT EXISTS studio_node_runs_sweep_eligible_idx ON studio_node_runs (sweep_attempted_at ASC NULLS FIRST) WHERE node_type = 'preview' AND status = 'failed';
CREATE INDEX IF NOT EXISTS studio_node_runs_workflow_node_idx ON studio_node_runs(workflow_id, node_id);
CREATE INDEX IF NOT EXISTS studio_node_runs_status_idx ON studio_node_runs(status);
CREATE INDEX IF NOT EXISTS studio_node_runs_user_idx ON studio_node_runs(user_id);

CREATE TABLE IF NOT EXISTS studio_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid REFERENCES studio_workflows(id) ON DELETE CASCADE,
  run_id uuid REFERENCES studio_node_runs(id) ON DELETE SET NULL,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind text NOT NULL,
  source text NOT NULL,
  object_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL,
  stale boolean NOT NULL DEFAULT false,
  expires_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_assets_workflow_idx ON studio_assets(workflow_id);
CREATE INDEX IF NOT EXISTS studio_assets_user_idx ON studio_assets(user_id);
CREATE INDEX IF NOT EXISTS studio_assets_expiry_idx ON studio_assets(expires_at);

CREATE TABLE IF NOT EXISTS studio_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  reporter_user_id text REFERENCES "user"(id) ON DELETE SET NULL,
  reporter_ip text,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_reports_status_idx ON studio_reports(status);
CREATE INDEX IF NOT EXISTS studio_reports_workflow_idx ON studio_reports(workflow_id);

CREATE TABLE IF NOT EXISTS studio_user_suspensions (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  reason text NOT NULL,
  suspended_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

-- v2 review fixes (2026-11-04): durable billing state on runs; public creator
-- display name chosen at publish (account real name is never exposed).
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS billing_status text NOT NULL DEFAULT 'none';
CREATE INDEX IF NOT EXISTS studio_node_runs_billing_idx ON studio_node_runs(billing_status);
ALTER TABLE studio_workflows ADD COLUMN IF NOT EXISTS creator_display_name text;
-- Creator usage rewards are captured on workflow lineage and read by the
-- account-deletion attribution anchor migration. Additive for fresh and
-- previously migrated databases; existing workflows default to ineligible.
ALTER TABLE studio_workflows ADD COLUMN IF NOT EXISTS usage_reward boolean NOT NULL DEFAULT false;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS storage_blocked boolean NOT NULL DEFAULT false;

-- Refunds/disputes on a USD subscription open a manual review hold. The hold gates
-- future plan-credit grants only; it does not mutate current access or balances.
CREATE TABLE IF NOT EXISTS studio_plan_sale_review_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_charge_id text NOT NULL UNIQUE,
  stripe_payment_intent_id text NOT NULL,
  stripe_invoice_id text NOT NULL,
  stripe_subscription_id text NOT NULL,
  user_id text NOT NULL REFERENCES "user"(id),
  kind text NOT NULL CHECK (kind IN ('refunded','disputed')),
  event_type text NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor >= 0),
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  latest_event_id text NOT NULL,
  latest_event_created timestamptz NOT NULL DEFAULT 'epoch'::timestamptz,
  review_note text,
  reviewed_by text REFERENCES "user"(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'open' AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR (status = 'resolved' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_note IS NOT NULL))
);
ALTER TABLE studio_plan_sale_review_holds
  ADD COLUMN IF NOT EXISTS latest_event_created timestamptz NOT NULL DEFAULT 'epoch'::timestamptz;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'studio_plan_sale_review_holds'::regclass
      AND conname = 'studio_plan_sale_review_holds_kind_check'
      AND pg_get_constraintdef(oid) NOT LIKE '%refund_review%'
  ) THEN
    ALTER TABLE studio_plan_sale_review_holds DROP CONSTRAINT studio_plan_sale_review_holds_kind_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'studio_plan_sale_review_holds'::regclass
      AND conname = 'studio_plan_sale_review_holds_kind_check'
  ) THEN
    ALTER TABLE studio_plan_sale_review_holds
      ADD CONSTRAINT studio_plan_sale_review_holds_kind_check CHECK (kind IN ('refunded','refund_failed','refund_review','disputed'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS studio_plan_sale_review_holds_open_idx
  ON studio_plan_sale_review_holds (status, created_at DESC);
CREATE INDEX IF NOT EXISTS studio_plan_sale_review_holds_subscription_idx
  ON studio_plan_sale_review_holds (stripe_subscription_id, status);

-- Idempotent column adds for databases migrated before a column existed (staging already applied earlier versions).
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS kie_credits_provenance text;

-- Durable output currency (2026-11-04, lead stale-reload finding): run rows
-- record the node's semantic identity at creation so save-time invalidation,
-- resolver filtering and completion-time checks share one authoritative rule.
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS node_sig_hash text;

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS output_invalidated boolean NOT NULL DEFAULT false;

ALTER TABLE studio_workflows ADD COLUMN IF NOT EXISTS output_epoch integer NOT NULL DEFAULT 0;

-- Acquisition provenance: nullable unknown history, no backfill.
-- Nullable/no default: historical upload rows include indistinguishable copies.
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS acquisition_kind text;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS acquisition_recorded_at timestamp;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS copied_from_asset_id uuid;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS copied_via_workflow_id uuid;
-- Intentionally no FK: source deletion must not erase recorded copy origin.
-- Generation run/workflow links may become NULL through existing FK deletion;
-- acquisition fact stays generation, classifier/query deny reuse without links.
-- No UPDATE/backfill and no retention/owner/source/entitlement changes.
-- Allow explicit saved_output copies (upload-shaped, lineage to the generated source).
-- Allow annotation saves: upload-shaped user-edited derivatives with copied_from
-- lineage and an optional annotation run/workflow link pair (generated-node path).
-- Additive: v4 keeps every v3 branch and adds annotation. NOT VALID like v2/v3.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='studio_assets_acquisition_shape_v4' AND conrelid='studio_assets'::regclass) THEN
    ALTER TABLE studio_assets ADD CONSTRAINT studio_assets_acquisition_shape_v4 CHECK (COALESCE((
      (acquisition_kind IS NULL AND acquisition_recorded_at IS NULL AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='direct_upload' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='generation' AND source='generated' AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='workflow_copy' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NOT NULL)
      OR (acquisition_kind='saved_output' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='annotation' AND source='upload' AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NULL AND ((run_id IS NULL AND workflow_id IS NULL) OR (run_id IS NOT NULL AND workflow_id IS NOT NULL)))
    ), false)) NOT VALID;
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='studio_assets_acquisition_shape_v4' AND conrelid='studio_assets'::regclass) THEN
    ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_acquisition_shape_v3;
    ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_acquisition_shape_v2;
  END IF;
END $$;

-- Short public share identifiers for /w/ links (2026-11-08). Additive; no backfill
-- (minted lazily per workflow), existing UUID links unaffected.
ALTER TABLE studio_workflows ADD COLUMN IF NOT EXISTS share_id text;
CREATE UNIQUE INDEX IF NOT EXISTS studio_workflows_share_id_idx ON studio_workflows (share_id) WHERE share_id IS NOT NULL;

-- Upload format normalization (2026-11-08): internal derivative linkage only.
-- Derivative rows point at the original upload; originals stay NULL. No
-- backfill, no constraint/retention/owner changes.
ALTER TABLE IF EXISTS studio_assets ADD COLUMN IF NOT EXISTS normalized_from_asset_id uuid;
CREATE INDEX IF NOT EXISTS studio_assets_normalized_from_idx ON studio_assets (normalized_from_asset_id);

-- FIL additive: explicit upload-origin workflow association (keeps direct_upload
-- provenance workflow_id NULL contract untouched).
ALTER TABLE IF EXISTS studio_assets ADD COLUMN IF NOT EXISTS uploaded_via_workflow_id uuid REFERENCES studio_workflows(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS studio_assets_uploaded_via_workflow_idx ON studio_assets (uploaded_via_workflow_id);

-- HST additive (2026-11-09): per-run verbatim node configuration snapshot for
-- history-selection restore. NULL on pre-existing rows - the history DTO returns
-- config:null there and selection falls back to pin-only (no backfill invented).
ALTER TABLE IF EXISTS studio_node_runs ADD COLUMN IF NOT EXISTS config_snapshot jsonb;

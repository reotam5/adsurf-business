-- Requested plan-change request log. No seed, automatic rollout, provider call or grant.
CREATE TABLE IF NOT EXISTS studio_plan_change_requests (
 id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES "user"(id),
 subscription_id text NOT NULL, request_key text NOT NULL, fingerprint text NOT NULL,
 change_snapshot jsonb NOT NULL, livemode boolean NOT NULL,
 kind text NOT NULL CHECK(kind IN ('upgrade','downgrade')),
 status text NOT NULL CHECK(status IN ('prepared','provider_pending','scheduled','verified','finalized','expired','held')),
 invoice_id text, schedule_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,request_key), CHECK(length(request_key) BETWEEN 1 AND 200),
 CHECK(fingerprint ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_change_one_active ON studio_plan_change_requests(subscription_id,livemode) WHERE status NOT IN ('finalized','expired');
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_change_invoice_binding ON studio_plan_change_requests(invoice_id,livemode) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_change_schedule_binding ON studio_plan_change_requests(schedule_id,livemode) WHERE schedule_id IS NOT NULL;
CREATE OR REPLACE FUNCTION studio_plan_change_preserve_facts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.subscription_id IS DISTINCT FROM NEW.subscription_id OR OLD.request_key IS DISTINCT FROM NEW.request_key OR OLD.fingerprint IS DISTINCT FROM NEW.fingerprint OR OLD.change_snapshot IS DISTINCT FROM NEW.change_snapshot OR OLD.livemode IS DISTINCT FROM NEW.livemode OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.created_at IS DISTINCT FROM NEW.created_at OR (OLD.invoice_id IS NOT NULL AND OLD.invoice_id IS DISTINCT FROM NEW.invoice_id) OR (OLD.schedule_id IS NOT NULL AND OLD.schedule_id IS DISTINCT FROM NEW.schedule_id) THEN RAISE EXCEPTION 'immutable plan change facts'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS studio_plan_change_facts ON studio_plan_change_requests;
CREATE TRIGGER studio_plan_change_facts BEFORE UPDATE ON studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION studio_plan_change_preserve_facts();
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS provider_quote jsonb;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS provider_idempotency_key text;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS provider_sent_at timestamptz;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS provider_expires_at timestamptz;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS hold_reason text;
-- Verified period end: written by recordVerifiedUpgrade, read by binding fulfillment.
-- Additive/idempotent; no backfill, no rewrite (BIL #4 schema gap repair, 2026-11-15).
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS verified_period_end timestamptz;
CREATE OR REPLACE FUNCTION studio_plan_change_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status IS DISTINCT FROM NEW.status AND NOT (
 (OLD.status='prepared' AND NEW.status IN ('provider_pending','expired','held')) OR
 (OLD.status='provider_pending' AND NEW.status IN ('scheduled','verified','expired','held')) OR
 (OLD.status='scheduled' AND NEW.status IN ('verified','expired','held')) OR
 (OLD.status='verified' AND NEW.status IN ('finalized','held')) OR
 (OLD.status='held' AND NEW.status IN ('provider_pending','scheduled','verified','expired'))
 ) THEN RAISE EXCEPTION 'invalid plan change status transition'; END IF;
 IF (OLD.provider_quote IS NOT NULL AND OLD.provider_quote IS DISTINCT FROM NEW.provider_quote) OR (OLD.provider_idempotency_key IS NOT NULL AND OLD.provider_idempotency_key IS DISTINCT FROM NEW.provider_idempotency_key) OR (OLD.provider_sent_at IS NOT NULL AND OLD.provider_sent_at IS DISTINCT FROM NEW.provider_sent_at) THEN RAISE EXCEPTION 'immutable provider request facts'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS studio_plan_change_lifecycle_guard ON studio_plan_change_requests;
CREATE TRIGGER studio_plan_change_lifecycle_guard BEFORE UPDATE ON studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION studio_plan_change_lifecycle();
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS schedule_create_key text;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS schedule_create_sent_at timestamptz;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS schedule_update_key text;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS schedule_update_sent_at timestamptz;
ALTER TABLE studio_plan_change_requests ADD COLUMN IF NOT EXISTS schedule_payload jsonb;
CREATE OR REPLACE FUNCTION studio_plan_change_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.schedule_create_key IS NOT NULL AND OLD.schedule_create_key IS DISTINCT FROM NEW.schedule_create_key) OR (OLD.schedule_create_sent_at IS NOT NULL AND OLD.schedule_create_sent_at IS DISTINCT FROM NEW.schedule_create_sent_at) OR (OLD.schedule_update_key IS NOT NULL AND OLD.schedule_update_key IS DISTINCT FROM NEW.schedule_update_key) OR (OLD.schedule_update_sent_at IS NOT NULL AND OLD.schedule_update_sent_at IS DISTINCT FROM NEW.schedule_update_sent_at) OR (OLD.schedule_payload IS NOT NULL AND OLD.schedule_payload IS DISTINCT FROM NEW.schedule_payload) THEN RAISE EXCEPTION 'immutable plan change schedule facts'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS studio_plan_change_schedule_facts ON studio_plan_change_requests;
CREATE TRIGGER studio_plan_change_schedule_facts BEFORE UPDATE ON studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION studio_plan_change_schedule_guard();

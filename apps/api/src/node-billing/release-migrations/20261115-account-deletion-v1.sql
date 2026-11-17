-- Unknown account-deletion tables must be handled explicitly,
-- not guessed, renamed, dropped or silently hashed by application startup.
-- This folded migration creates payment-cleanup worker columns and the
-- final authenticated
-- operator surface directly, so no database can sit in an
-- intermediate schema version the code mishandles.
BEGIN;
-- One migration transaction: table + seed + triggers land atomically, so no
-- mixed-version writer can drop an anchor during rollout. Bounded runtime.
SET LOCAL statement_timeout='120s';
SET LOCAL lock_timeout='15s';
DO $$ BEGIN
 IF to_regclass('public.studio_account_deletion_schema') IS NOT NULL OR to_regclass('public.studio_account_deletion_requests') IS NOT NULL THEN
  RAISE EXCEPTION 'DEL migration requires a fresh schema; inspect existing DEL tables before continuing';
 END IF;
END $$;
CREATE TABLE public.studio_account_deletion_schema(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),version integer NOT NULL CHECK(version=1));
CREATE TABLE public.studio_account_deletion_requests(
 user_id text PRIMARY KEY REFERENCES public."user"(id),
 state text NOT NULL CHECK(state IN ('prepared','scheduling','pending_period_end','deleting','done','withdrawn')),
 request_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 confirm_token_hash char(64) NOT NULL UNIQUE CHECK(confirm_token_hash ~ '^[a-f0-9]{64}$'),
 timing text NOT NULL CHECK(timing IN ('period_end','verified_no_plan')),
 provider_binding jsonb,
 provider_post_started boolean NOT NULL DEFAULT false,confirmation_fence_id uuid,confirmation_fence_until timestamptz,
 execute_after timestamptz,
 scheduled_subscription_id text,
 scheduled_period_end timestamptz,
 lease_owner uuid,lease_expires_at timestamptz,
 schedule_attempts integer NOT NULL DEFAULT 0,
 last_attempt_at timestamptz,
 next_attempt_at timestamptz,
 started_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),last_error text,
 hold_code text,
 CHECK(state NOT IN ('scheduling','pending_period_end','deleting','done') OR provider_binding IS NOT NULL),
 CHECK(state<>'pending_period_end' OR (execute_after IS NOT NULL AND scheduled_subscription_id IS NOT NULL)),
 CHECK((lease_owner IS NULL)=(lease_expires_at IS NULL))
);
-- Attribution anchor protocol.
-- One row per workflow, captured exactly once at INSERT and never re-read from
-- UPDATEs, so the copied_from self-FK's SET NULL can never erase lineage.
-- No graph/media/title or contact PII lives here. Capacity: one row per
-- workflow (bounded by the workflow table itself); owner index for
-- user-scoped settlement reads.
CREATE TABLE public.studio_workflow_attribution_anchors(
 workflow_id uuid PRIMARY KEY,
 owner_id text NOT NULL,
 source_workflow_id uuid,
 entitlement_workflow_id uuid,
 usage_reward boolean,
 -- 'captured': written by the trigger at INSERT (post-migration rows).
 -- 'seeded': live edge at migration time. 'unresolved': historical
 -- NULL-parent row - cannot distinguish a genuine root from an edge already
 -- nulled by a past deletion; never treated as no_creator, never upgraded
 -- without grounded backfill evidence.
 provenance text NOT NULL CHECK(provenance IN ('captured','seeded','unresolved')),
 -- Owner tombstone: set by the account purge for this owner. The anchor
 -- (and any retained claim it backs) survives the account; this flag is how
 -- the future closed-creator lane recognizes a retained claim whose owner
 -- account is gone. Never set before purge commits.
 owner_deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX studio_attr_anchors_owner_idx ON public.studio_workflow_attribution_anchors(owner_id);

-- Trigger function identity: public.del_anchor_capture_v1. Custom SQLSTATEs:
-- ADL01 lineage mutation unsupported, ADL02 owner mutation unsupported
-- (there is no application route for either; reject, never silently diverge).
CREATE OR REPLACE FUNCTION public.del_anchor_capture_v1() RETURNS trigger AS $fn$
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO public.studio_workflow_attribution_anchors(workflow_id,owner_id,source_workflow_id,entitlement_workflow_id,usage_reward,provenance)
    VALUES(NEW.id,NEW.owner_id,NEW.copied_from_id,NEW.entitlement_workflow_id,NEW.usage_reward,'captured')
    ON CONFLICT(workflow_id) DO NOTHING;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'attribution anchor: owner mutation unsupported' USING ERRCODE='ADL02';
    END IF;
    -- Referential cleanup sets the live edge to NULL when the parent row is
    -- deleted (self-FK ON DELETE SET NULL); that is permitted because the
    -- anchor retains the original edge. Only non-null lineage changes are
    -- rejected: there is no application route that re-parents a workflow.
    IF (NEW.copied_from_id IS NOT NULL AND NEW.copied_from_id IS DISTINCT FROM OLD.copied_from_id)
      OR (NEW.entitlement_workflow_id IS NOT NULL AND NEW.entitlement_workflow_id IS DISTINCT FROM OLD.entitlement_workflow_id) THEN
      RAISE EXCEPTION 'attribution anchor: lineage mutation unsupported' USING ERRCODE='ADL01';
    END IF;
    IF NEW.usage_reward IS DISTINCT FROM OLD.usage_reward THEN
      UPDATE public.studio_workflow_attribution_anchors SET usage_reward=NEW.usage_reward,updated_at=now() WHERE workflow_id=NEW.id;
    END IF;
    RETURN NEW;
  END IF;
  -- DELETE: the anchor is retained; it never cascades with the content row.
  RETURN OLD;
END;
$fn$ LANGUAGE plpgsql;
CREATE TRIGGER studio_workflows_anchor_write AFTER INSERT OR UPDATE OR DELETE ON public.studio_workflows
 FOR EACH ROW EXECUTE FUNCTION public.del_anchor_capture_v1();

-- Seed current rows in the same transaction; live edges are 'seeded',
-- historical NULL-parent rows are honestly 'unresolved'.
INSERT INTO public.studio_workflow_attribution_anchors(workflow_id,owner_id,source_workflow_id,entitlement_workflow_id,usage_reward,provenance)
SELECT id,owner_id,copied_from_id,entitlement_workflow_id,usage_reward,
  CASE WHEN copied_from_id IS NULL THEN 'unresolved' ELSE 'seeded' END
FROM public.studio_workflows
ON CONFLICT(workflow_id) DO NOTHING;

-- Attestation: the exact trigger/function identity must be present after this
-- transaction. The function body hash is recorded so runtime readiness checks
-- verify the installed body, not just the name. Operational note: the
-- pg_get_functiondef text is stable within one database but can differ after
-- a dump/restore or a major Postgres upgrade, which would fail purge closed
-- with delete_attribution_anchor_unready; re-record the attestation hash
-- after any restore or major upgrade.
CREATE TABLE public.studio_attribution_anchor_attestation(
 function_name text PRIMARY KEY,
 body_md5 text NOT NULL,
 installed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.studio_attribution_anchor_attestation(function_name,body_md5)
 SELECT 'del_anchor_capture_v1',md5(pg_get_functiondef(p.oid)) FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE p.proname='del_anchor_capture_v1' AND n.nspname='public';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM studio_attribution_anchor_attestation WHERE function_name='del_anchor_capture_v1') THEN
  RAISE EXCEPTION 'attribution anchor attestation record missing' USING ERRCODE='ADL03';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
   WHERE t.tgname='studio_workflows_anchor_write' AND c.relname='studio_workflows' AND NOT t.tgisinternal)
  OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE proname='del_anchor_capture_v1') THEN
  RAISE EXCEPTION 'attribution anchor trigger attestation failed' USING ERRCODE='ADL03';
 END IF;
END $$;
-- Operator recovery surface (minimum for release): one read-only queue view
-- plus audited retry/resolve functions. No automatic refund, charge or
-- purchase can be triggered here; resolve only records the operator's note
-- and outcome and lifts the durable stalled state.
CREATE TABLE public.studio_deletion_operator_actions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 queue text NOT NULL CHECK(queue IN ('reward_receipt','financial_hold','scheduling','payment_cleanup','lineage')),
 target_key text NOT NULL,
 action text NOT NULL CHECK(action IN ('retry','resolve')),
 operator_label text NOT NULL,
 note text,
 outcome text,
 created_at timestamptz NOT NULL DEFAULT now()
);


ALTER TABLE public.studio_value_storage_deletions ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'val_quota';
CREATE INDEX studio_account_deletion_due_idx ON public.studio_account_deletion_requests(execute_after) WHERE state='pending_period_end';
-- Retention machinery: an explicit
-- category inventory with reason/basis/expiry. expiry is NULL on purpose:
-- the statutory retention period is an UNCONFIRMED fact (entity/jurisdiction)
-- and must be configured explicitly once known. NULL expiry never means
-- indefinite erasure and never invents a legal floor.
CREATE TABLE public.studio_retention_categories(
 category text PRIMARY KEY,
 reason_ja text NOT NULL,
 basis text NOT NULL,
 expiry interval,
 created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.studio_retention_categories(category,reason_ja,basis,expiry) VALUES
 ('billing_records','請求・取引の記録。返金・調査・監査に必要な範囲で保持されます。','transaction record-keeping; statutory period unconfirmed, explicit configuration required',NULL),
 ('payout_attribution','クリエイター報酬と帰属の記録。未解決の支払い義務を失わないために保持されます。','payout/attribution record-keeping; statutory period unconfirmed, explicit configuration required',NULL),
 ('deletion_fence','削除要求の正当性と再処理防止の証跡(最小限の墓標)。','minimal deletion fence/tombstone; statutory period unconfirmed, explicit configuration required',NULL);
-- Per-user inventory of what a deletion actually retained and why. A legal
-- hold overrides any future purge of that category for that user.
CREATE TABLE public.studio_account_deletion_retained_records(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id text NOT NULL,
 category text NOT NULL REFERENCES public.studio_retention_categories(category),
 legal_hold boolean NOT NULL DEFAULT false,
 purge_after timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 purged_at timestamptz,
 UNIQUE(user_id,category)
);
CREATE INDEX studio_retained_records_purge_idx ON public.studio_account_deletion_retained_records(purge_after) WHERE purged_at IS NULL AND legal_hold=false;
-- Post-deletion reconciliation records: paid provider outcomes that arrive
-- after the account is gone. user_id intentionally has NO FK to
-- public."user": these rows are recorded precisely when the user row may
-- already be purged. They are resolved only through the audited operator
-- queue (verified outcome class + evidence note), never automatically, and
-- they are never a purge gate.
CREATE TABLE public.studio_account_deletion_financial_holds(
 event_id text PRIMARY KEY,user_id text NOT NULL,subscription_id text,
 provider_invoice_id text,provider_checkout_session_id text,provider_payment_intent_id text,event_type text NOT NULL,amount_paid_minor bigint,currency text,payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'needs_review' CHECK(state='needs_review'),recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.studio_account_deletion_financial_holds
 ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
 ADD COLUMN IF NOT EXISTS resolved_by text,
 ADD COLUMN IF NOT EXISTS resolution_note text,
 ADD COLUMN IF NOT EXISTS resolution_outcome text;
CREATE TABLE public.studio_billing_auxiliary_operations(
 id uuid PRIMARY KEY,user_id text NOT NULL REFERENCES public."user"(id),
 kind text NOT NULL CHECK(kind IN ('cancel','card_setup')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','open','done','needs_review','abandoned_unexposed')),
 payload jsonb NOT NULL,provider_customer_id text,provider_session_id text,close_requested boolean NOT NULL DEFAULT false,session_post_started boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),last_error text
);
CREATE UNIQUE INDEX studio_billing_auxiliary_one_open ON public.studio_billing_auxiliary_operations(user_id,kind) WHERE state NOT IN ('done','abandoned_unexposed');
-- Independent journal deliberately has no FK into user/request rows: provider
-- detach progress must commit while the purge transaction holds those locks.
CREATE TABLE public.studio_account_payment_cleanup(
 request_id uuid NOT NULL,user_id text NOT NULL,customer_id text NOT NULL,object_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('summary','setup_session','setup_intent','payment_method','legacy_source','customer')),
 state text NOT NULL CHECK(state IN ('verifying','removing','pending','done','verified','stalled')),
 -- Bounded leased worker control (per-customer control rows, kind='customer'):
 -- provider listing and detachment run OUTSIDE any lock-held transaction in
 -- bounded passes with a persisted cursor, lease and backoff.
 phase text,cursor text,work jsonb,
 lease_owner uuid,lease_expires_at timestamptz,
 attempts integer NOT NULL DEFAULT 0,next_attempt_at timestamptz,last_error text,
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(request_id,customer_id,object_id)
);
CREATE INDEX studio_account_payment_cleanup_user ON public.studio_account_payment_cleanup(user_id);
CREATE INDEX studio_account_payment_cleanup_due ON public.studio_account_payment_cleanup(next_attempt_at) WHERE kind='customer' AND state='pending';
-- Operator recovery surface. (1) Identity: the APP LAYER authenticates the
-- operator (better-auth session + currentAdmin) and passes its user id;
-- this function only VALIDATES that the caller-supplied identity resolves
-- to a studio_admin_memberships row (user id, or email via "user") - the
-- database cannot authenticate the caller, and the audit table records the
-- caller-asserted identity after that validation. EXECUTE is revoked from
-- PUBLIC; the migration-owning application role keeps owner execute.
-- (2) Hold-lift evidence: resolving a financial hold REQUIRES a verified
-- outcome class plus an evidence note naming what was checked. That record
-- is an AUDIT annotation only: nothing here refunds, charges, restores
-- entitlement or re-checks provider state, and copy must never claim a
-- late payment was "handled" by it. A repeat resolve is rejected (ADL07):
-- the audit trail records each real resolution exactly once. (3) Financial
-- holds are POST-DELETION
-- reconciliation records (recorded only after the deletion completed; the
-- user row may already be purged) - resolution lifts the record's
-- unresolved state, never a purge gate.
CREATE VIEW public.studio_deletion_operator_queue AS
 SELECT 'reward_receipt'::text AS queue, r.id::text AS target_key,
   r.reconcile_reason AS reason, r.updated_at, r.created_at,
   NULL::timestamptz AS resolved_at
  FROM public.studio_node_runs r
  WHERE r.status='running' AND r.reconcile_blocked=true
 UNION ALL
 SELECT 'financial_hold', h.event_id, h.event_type, h.recorded_at, h.recorded_at, h.resolved_at
  FROM public.studio_account_deletion_financial_holds h
 UNION ALL
 SELECT 'scheduling', d.user_id, (coalesce(d.hold_code||': ','')||d.last_error), d.updated_at, d.updated_at, NULL::timestamptz
  FROM public.studio_account_deletion_requests d
  WHERE ((d.state='scheduling' OR d.state='pending_period_end') AND d.next_attempt_at IS NULL AND d.last_error IS NOT NULL)
 UNION ALL
 SELECT 'payment_cleanup', c.user_id||':'||c.customer_id, c.last_error, c.updated_at, c.updated_at, NULL::timestamptz
  FROM public.studio_account_payment_cleanup c
  WHERE c.kind='customer' AND c.state='stalled';

CREATE OR REPLACE FUNCTION public.studio_deletion_operator_act(p_queue text,p_target text,p_action text,p_operator text,p_note text DEFAULT NULL,p_outcome text DEFAULT NULL) RETURNS void AS $fn$
DECLARE
  v_operator text;
BEGIN
  -- Resolve the claimed operator to an existing admin identity.
  SELECT m.user_id INTO v_operator FROM public.studio_admin_memberships m
   WHERE m.user_id=p_operator
      OR m.user_id=(SELECT u.id FROM public."user" u WHERE lower(u.email)=lower(p_operator) LIMIT 1)
   LIMIT 1;
  IF v_operator IS NULL THEN
    RAISE EXCEPTION 'operator is not an authenticated admin' USING ERRCODE='ADL05';
  END IF;
  IF p_outcome IS NOT NULL AND NOT (p_action='resolve' AND p_queue='financial_hold') THEN
    RAISE EXCEPTION 'outcome is recorded only for financial hold resolution' USING ERRCODE='ADL06';
  END IF;
  IF p_action='resolve' AND p_queue='financial_hold' THEN
    IF p_outcome IS NULL OR p_outcome NOT IN ('provider_verified','operator_verified','no_money_moved') THEN
      RAISE EXCEPTION 'verified outcome class required to lift a financial hold' USING ERRCODE='ADL06';
    END IF;
    IF p_note IS NULL OR length(btrim(p_note))<10 THEN
      RAISE EXCEPTION 'evidence note required to lift a financial hold' USING ERRCODE='ADL06';
    END IF;
  END IF;
  -- Every audit row records a REAL action. Each lane applies its guarded
  -- UPDATE first and checks the affected row count in the same transaction;
  -- a no-op target (already resolved, not parked, wrong state) is rejected
  -- (ADL07) and rolls the whole call back, so the audit trail can never
  -- claim an outcome that did not happen. A prior SELECT check would race
  -- concurrent state changes; the UPDATE's own row count cannot.
  IF p_queue='reward_receipt' AND p_action='retry' THEN
    UPDATE public.studio_node_runs SET reconcile_attempts=0,reconcile_blocked=false,
      reconcile_next_at=now(),reconcile_reason='operator_retry',updated_at=now()
     WHERE id=p_target::uuid AND status='running' AND reconcile_blocked=true;
    IF NOT FOUND THEN RAISE EXCEPTION 'operator action had no effect: reward receipt not blocked' USING ERRCODE='ADL07'; END IF;
  ELSIF p_queue='financial_hold' AND p_action='resolve' THEN
    UPDATE public.studio_account_deletion_financial_holds
     SET resolved_at=now(),resolved_by=v_operator,resolution_note=p_note,resolution_outcome=p_outcome
     WHERE event_id=p_target AND resolved_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'operator action had no effect: financial hold already resolved or unknown' USING ERRCODE='ADL07'; END IF;
  ELSIF p_queue='scheduling' AND p_action='retry' THEN
    UPDATE public.studio_account_deletion_requests SET schedule_attempts=0,next_attempt_at=now(),
      lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,hold_code=NULL,updated_at=now()
     WHERE user_id=p_target AND state IN ('scheduling','pending_period_end') AND next_attempt_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'operator action had no effect: request not parked' USING ERRCODE='ADL07'; END IF;
  ELSIF p_queue='payment_cleanup' AND p_action='retry' THEN
    UPDATE public.studio_account_payment_cleanup SET state='pending',attempts=0,next_attempt_at=now(),
      lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,updated_at=now()
     WHERE user_id=split_part(p_target,':',1) AND customer_id=split_part(p_target,':',2) AND kind='customer' AND state='stalled';
    IF NOT FOUND THEN RAISE EXCEPTION 'operator action had no effect: cleanup not stalled' USING ERRCODE='ADL07'; END IF;
  ELSE
    RAISE EXCEPTION 'unsupported operator action % on queue %',p_action,p_queue USING ERRCODE='ADL04';
  END IF;
  INSERT INTO public.studio_deletion_operator_actions(queue,target_key,action,operator_label,note,outcome)
   VALUES(p_queue,p_target,p_action,v_operator,p_note,p_outcome);
END;
$fn$ LANGUAGE plpgsql;
REVOKE ALL ON FUNCTION public.studio_deletion_operator_act(text,text,text,text,text,text) FROM PUBLIC;
INSERT INTO public.studio_account_deletion_schema(singleton,version) VALUES(true,1);
COMMIT;

-- NEW SYNTHETIC RECONSTRUCTION, NOT PREDECESSOR INSTALL HISTORY.
-- Apply only after restoring exact qualified-schema-only.sql SHA256
-- e594e3eff52de1b6b4428b6e1b25efed531ef7e14ca5b3813f8591a596c3b918
-- into a new isolated database. No real users/production database permitted.
BEGIN;
SET LOCAL search_path=public,pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
DO $$ BEGIN
 IF current_setting('app.del_synthetic_fixture',true) IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'explicit synthetic session gate required'; END IF;
 IF EXISTS(SELECT 1 FROM public."user") OR EXISTS(SELECT 1 FROM public.studio_workflows) OR EXISTS(SELECT 1 FROM public.studio_node_runs) THEN RAISE EXCEPTION 'fixture must have zero users/workflows/runs'; END IF;
 IF to_regclass('public.studio_ved_schema_installs') IS NOT NULL OR to_regclass('public.studio_bil_schema_installs') IS NOT NULL OR to_regclass('public.studio_del_schema_installs') IS NOT NULL THEN RAISE EXCEPTION 'expected exact dump has no journal tables; inspect mismatch'; END IF;
END $$;
-- Explicit dependency order. No wildcard object selection and no CASCADE.
DROP VIEW public.studio_deletion_operator_queue;
DROP TRIGGER studio_workflows_anchor_write ON public.studio_workflows;
DROP FUNCTION public.del_anchor_capture_v1();
DROP FUNCTION public.studio_deletion_operator_act(text,text,text,text,text,text);
DROP TABLE public.studio_account_deletion_retained_records;
DROP TABLE public.studio_retention_categories;
DROP TABLE public.studio_account_deletion_financial_holds;
DROP TABLE public.studio_account_deletion_requests;
DROP TABLE public.studio_workflow_attribution_anchors;
DROP TABLE public.studio_attribution_anchor_attestation;
DROP TABLE public.studio_deletion_operator_actions;
DROP TABLE public.studio_billing_auxiliary_operations;
DROP TABLE public.studio_account_payment_cleanup;
DROP TABLE public.studio_account_deletion_schema;
ALTER TABLE public.studio_value_storage_deletions DROP COLUMN source;
-- Actual target-observed journal COLUMN SHAPES and row identity values.
-- Rows below are newly inserted synthetic fixture facts, NOT proof that any
-- VED/BIL installer executed in this isolated database. Target provenance is
-- separately grounded by original read-only evidence, never by these inserts.
CREATE TABLE public.studio_ved_schema_installs(id text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.studio_bil_schema_installs(id text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.studio_ved_schema_installs(id,sha256) VALUES('ved-bootstrap-v24','120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0');
INSERT INTO public.studio_bil_schema_installs(id,sha256) VALUES('residual-route-prep-v5','483e9623d481effb44dcc407cb7e62b37707ffa9afa6653389371efabdf7f1fd');
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public."user") OR EXISTS(SELECT 1 FROM public.studio_workflows) OR EXISTS(SELECT 1 FROM public.studio_node_runs) THEN RAISE EXCEPTION 'fixture nonempty'; END IF;
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='studio_value_storage_deletions' AND column_name='source') THEN RAISE EXCEPTION 'source column remains'; END IF;
END $$;
COMMIT;

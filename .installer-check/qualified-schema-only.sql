--
-- PostgreSQL database dump
--

\restrict wyywo0HTN9GNIVAWvHgQjcAHil53gjmiSpwrQgBT00B5eS4nZTHF7A9KYfYWMcz

-- Dumped from database version 14.24 (Ubuntu 14.24-0ubuntu0.22.04.1)
-- Dumped by pg_dump version 14.24 (Ubuntu 14.24-0ubuntu0.22.04.1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'SQL_ASCII';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: del_anchor_capture_v1(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.del_anchor_capture_v1() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
$$;


--
-- Name: studio_billing_access_source_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_billing_access_source_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF NEW.stripe_subscription_id IS NOT NULL THEN NEW.access_source='subscription'; END IF; RETURN NEW; END $$;


--
-- Name: studio_deletion_operator_act(text, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_deletion_operator_act(p_queue text, p_target text, p_action text, p_operator text, p_note text DEFAULT NULL::text, p_outcome text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql
    AS $$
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
$$;


--
-- Name: studio_plan_change_lifecycle(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_plan_change_lifecycle() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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


--
-- Name: studio_plan_change_preserve_facts(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_plan_change_preserve_facts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.subscription_id IS DISTINCT FROM NEW.subscription_id OR OLD.request_key IS DISTINCT FROM NEW.request_key OR OLD.fingerprint IS DISTINCT FROM NEW.fingerprint OR OLD.change_snapshot IS DISTINCT FROM NEW.change_snapshot OR OLD.livemode IS DISTINCT FROM NEW.livemode OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.created_at IS DISTINCT FROM NEW.created_at OR (OLD.invoice_id IS NOT NULL AND OLD.invoice_id IS DISTINCT FROM NEW.invoice_id) OR (OLD.schedule_id IS NOT NULL AND OLD.schedule_id IS DISTINCT FROM NEW.schedule_id) THEN RAISE EXCEPTION 'immutable plan change facts'; END IF;
 RETURN NEW;
END $$;


--
-- Name: studio_plan_change_schedule_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_plan_change_schedule_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF (OLD.schedule_create_key IS NOT NULL AND OLD.schedule_create_key IS DISTINCT FROM NEW.schedule_create_key) OR (OLD.schedule_create_sent_at IS NOT NULL AND OLD.schedule_create_sent_at IS DISTINCT FROM NEW.schedule_create_sent_at) OR (OLD.schedule_update_key IS NOT NULL AND OLD.schedule_update_key IS DISTINCT FROM NEW.schedule_update_key) OR (OLD.schedule_update_sent_at IS NOT NULL AND OLD.schedule_update_sent_at IS DISTINCT FROM NEW.schedule_update_sent_at) OR (OLD.schedule_payload IS NOT NULL AND OLD.schedule_payload IS DISTINCT FROM NEW.schedule_payload) THEN RAISE EXCEPTION 'immutable plan change schedule facts'; END IF;
 RETURN NEW;
END $$;


--
-- Name: studio_plan_current_bindings_immutable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.studio_plan_current_bindings_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 RAISE EXCEPTION 'current binding versions are insert-only';
END $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account (
    id text NOT NULL,
    account_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL,
    access_token text,
    refresh_token text,
    id_token text,
    access_token_expires_at timestamp without time zone,
    refresh_token_expires_at timestamp without time zone,
    scope text,
    password text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: admin_secrets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_secrets (
    name text NOT NULL,
    ciphertext text NOT NULL,
    iv text NOT NULL,
    auth_tag text NOT NULL,
    updated_by text,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: assemblies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assemblies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id text NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    output_key text,
    audio_tasks jsonb DEFAULT '[]'::jsonb NOT NULL,
    credits_reserved integer DEFAULT 0 NOT NULL,
    provider_cost_usd text,
    error_message text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    project_id uuid NOT NULL,
    object_key text NOT NULL,
    file_name text NOT NULL,
    content_type text NOT NULL,
    size_bytes integer NOT NULL,
    favorite boolean DEFAULT false NOT NULL,
    kind text DEFAULT 'upload'::text NOT NULL,
    source_workflow_generation_id uuid,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: billing_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_settings (
    user_id text NOT NULL,
    stripe_customer_id text,
    stripe_test_customer_id text,
    stripe_mode text DEFAULT 'live'::text NOT NULL,
    auto_reload_enabled boolean DEFAULT false NOT NULL,
    auto_reload_armed boolean DEFAULT false NOT NULL,
    reload_threshold integer DEFAULT 500 NOT NULL,
    reload_price_id text,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: briefs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.briefs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    version integer NOT NULL,
    content jsonb NOT NULL,
    prompt_set_version integer DEFAULT 1 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_branch_selections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_branch_selections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    parent_id uuid,
    selected_child_id uuid NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    node_id uuid,
    storage_path text NOT NULL,
    url text NOT NULL,
    filename text NOT NULL,
    mime_type text NOT NULL,
    byte_size integer NOT NULL,
    deleted_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_memories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_memories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    memory text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_nodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_nodes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    parent_id uuid,
    role text NOT NULL,
    model_id text,
    parts jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'complete'::text NOT NULL,
    error_message text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_runs (
    run_id text NOT NULL,
    project_id uuid NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    loaded_skills jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: credit_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credit_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    project_id uuid,
    generation_id uuid,
    amount integer NOT NULL,
    kind text NOT NULL,
    credit_bucket text,
    expires_at timestamp without time zone,
    reservation_key text,
    description text NOT NULL,
    idempotency_key text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: generations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    shot_id uuid NOT NULL,
    user_id text NOT NULL,
    provider text DEFAULT 'kie'::text NOT NULL,
    model text NOT NULL,
    resolution text DEFAULT '480p'::text NOT NULL,
    provider_task_id text,
    provider_state text,
    progress integer DEFAULT 0 NOT NULL,
    prompt text NOT NULL,
    edit_note text,
    state text DEFAULT 'queued'::text NOT NULL,
    output_key text,
    visual_output_key text,
    vo_output_key text,
    on_camera_audio_key text,
    vo_task_id text,
    on_camera_task_id text,
    lip_sync_task_id text,
    thumbnail_key text,
    credits_reserved integer DEFAULT 0 NOT NULL,
    provider_cost_usd text,
    price_card_version text NOT NULL,
    error_message text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id text NOT NULL,
    type text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    locked_at timestamp without time zone,
    last_error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: jwks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jwks (
    id text NOT NULL,
    public_key text NOT NULL,
    private_key text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone,
    alg text,
    crv text
);


--
-- Name: notebooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notebooks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    status text DEFAULT 'idle'::text NOT NULL,
    entries jsonb DEFAULT '[]'::jsonb NOT NULL,
    summary text,
    open_questions jsonb DEFAULT '[]'::jsonb NOT NULL,
    chat_messages jsonb DEFAULT '[]'::jsonb NOT NULL,
    project_context jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: oauth_access_token; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_access_token (
    id text NOT NULL,
    token text NOT NULL,
    client_id text NOT NULL,
    session_id text,
    user_id text,
    reference_id text,
    authorization_code_id text,
    resources text[],
    requested_user_info_claims text[],
    refresh_id text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    revoked timestamp with time zone,
    confirmation jsonb,
    scopes text[] NOT NULL
);


--
-- Name: oauth_client; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_client (
    id text NOT NULL,
    client_id text NOT NULL,
    client_secret text,
    client_discovery_id text,
    disabled boolean DEFAULT false,
    skip_consent boolean,
    enable_end_session boolean,
    subject_type text,
    scopes text[],
    client_credentials_scopes text[] DEFAULT '{}'::text[],
    user_id text,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    name text,
    uri text,
    icon text,
    contacts text[],
    tos text,
    policy text,
    software_id text,
    software_version text,
    software_statement text,
    redirect_uris text[] NOT NULL,
    post_logout_redirect_uris text[],
    backchannel_logout_uri text,
    backchannel_logout_session_required boolean,
    token_endpoint_auth_method text,
    application_type text,
    jwks text,
    jwks_uri text,
    grant_types text[],
    response_types text[],
    require_p_k_c_e boolean,
    dpop_bound_access_tokens boolean DEFAULT false,
    reference_id text,
    metadata jsonb
);


--
-- Name: oauth_client_assertion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_client_assertion (
    id text NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


--
-- Name: oauth_client_resource; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_client_resource (
    id text NOT NULL,
    client_id text NOT NULL,
    resource_id text NOT NULL,
    metadata jsonb,
    created_at timestamp with time zone
);


--
-- Name: oauth_consent; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_consent (
    id text NOT NULL,
    client_id text NOT NULL,
    user_id text,
    reference_id text,
    resources text[],
    requested_user_info_claims text[],
    scopes text[] NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);


--
-- Name: oauth_consent_display; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_consent_display (
    sig text NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone
);


--
-- Name: oauth_refresh_token; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_refresh_token (
    id text NOT NULL,
    token text NOT NULL,
    client_id text NOT NULL,
    session_id text,
    user_id text NOT NULL,
    reference_id text,
    authorization_code_id text,
    resources text[],
    requested_user_info_claims text[],
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    revoked timestamp with time zone,
    rotated_at timestamp with time zone,
    rotation_replay_response text,
    rotation_replay_expires_at timestamp with time zone,
    auth_time timestamp with time zone,
    confirmation jsonb,
    scopes text[] NOT NULL
);


--
-- Name: oauth_resource; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_resource (
    id text NOT NULL,
    identifier text NOT NULL,
    name text NOT NULL,
    access_token_ttl integer,
    refresh_token_ttl integer,
    signing_algorithm text,
    signing_key_id text,
    allowed_scopes text[],
    custom_claims jsonb,
    dpop_bound_access_tokens_required boolean DEFAULT false,
    disabled boolean DEFAULT false,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    policy_version integer DEFAULT 1,
    metadata jsonb
);


--
-- Name: onboarding_responses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.onboarding_responses (
    user_id text NOT NULL,
    discovery_source text,
    ai_video_experience text,
    business_type text,
    completed_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: pending_file_deletions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pending_file_deletions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    file_id uuid NOT NULL,
    storage_path text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    business_url text,
    maps_url text,
    product_description text,
    style text NOT NULL,
    format text NOT NULL,
    target_duration integer NOT NULL,
    notes text,
    status text DEFAULT 'draft'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    token text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    ip_address text,
    user_agent text,
    user_id text NOT NULL
);


--
-- Name: shots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    brief_id uuid NOT NULL,
    sequence integer NOT NULL,
    title text NOT NULL,
    shot_type text NOT NULL,
    camera_angle text NOT NULL,
    duration integer NOT NULL,
    dialogue text DEFAULT ''::text NOT NULL,
    vo_line text DEFAULT ''::text NOT NULL,
    vo_reading text DEFAULT ''::text NOT NULL,
    on_camera_line text DEFAULT ''::text NOT NULL,
    on_camera_reading text DEFAULT ''::text NOT NULL,
    keyframe_ref text,
    audio_direction text DEFAULT ''::text NOT NULL,
    sfx_prompt text DEFAULT ''::text NOT NULL,
    transition text DEFAULT ''::text NOT NULL,
    on_screen_text text DEFAULT ''::text NOT NULL,
    prompt text NOT NULL,
    state text DEFAULT 'planned'::text NOT NULL,
    active_generation_id uuid,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: speech_calibration_samples; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.speech_calibration_samples (
    sample_key text NOT NULL,
    model text NOT NULL,
    voice_cohort text NOT NULL,
    pace text NOT NULL,
    speech_units integer NOT NULL,
    duration_ms integer NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_account_deletion_financial_holds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_account_deletion_financial_holds (
    event_id text NOT NULL,
    user_id text NOT NULL,
    subscription_id text,
    provider_invoice_id text,
    provider_checkout_session_id text,
    provider_payment_intent_id text,
    event_type text NOT NULL,
    amount_paid_minor bigint,
    currency text,
    payload jsonb NOT NULL,
    state text DEFAULT 'needs_review'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by text,
    resolution_note text,
    resolution_outcome text,
    CONSTRAINT studio_account_deletion_financial_holds_state_check CHECK ((state = 'needs_review'::text))
);


--
-- Name: studio_account_deletion_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_account_deletion_requests (
    user_id text NOT NULL,
    state text NOT NULL,
    request_id uuid DEFAULT gen_random_uuid() NOT NULL,
    confirm_token_hash character(64) NOT NULL,
    timing text NOT NULL,
    provider_binding jsonb,
    provider_post_started boolean DEFAULT false NOT NULL,
    confirmation_fence_id uuid,
    confirmation_fence_until timestamp with time zone,
    execute_after timestamp with time zone,
    scheduled_subscription_id text,
    scheduled_period_end timestamp with time zone,
    lease_owner uuid,
    lease_expires_at timestamp with time zone,
    schedule_attempts integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone,
    next_attempt_at timestamp with time zone,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    hold_code text,
    CONSTRAINT studio_account_deletion_requests_check CHECK (((state <> ALL (ARRAY['scheduling'::text, 'pending_period_end'::text, 'deleting'::text, 'done'::text])) OR (provider_binding IS NOT NULL))),
    CONSTRAINT studio_account_deletion_requests_check1 CHECK (((state <> 'pending_period_end'::text) OR ((execute_after IS NOT NULL) AND (scheduled_subscription_id IS NOT NULL)))),
    CONSTRAINT studio_account_deletion_requests_check2 CHECK (((lease_owner IS NULL) = (lease_expires_at IS NULL))),
    CONSTRAINT studio_account_deletion_requests_confirm_token_hash_check CHECK ((confirm_token_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT studio_account_deletion_requests_state_check CHECK ((state = ANY (ARRAY['prepared'::text, 'scheduling'::text, 'pending_period_end'::text, 'deleting'::text, 'done'::text, 'withdrawn'::text]))),
    CONSTRAINT studio_account_deletion_requests_timing_check CHECK ((timing = ANY (ARRAY['period_end'::text, 'verified_no_plan'::text])))
);


--
-- Name: studio_account_deletion_retained_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_account_deletion_retained_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    category text NOT NULL,
    legal_hold boolean DEFAULT false NOT NULL,
    purge_after timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    purged_at timestamp with time zone
);


--
-- Name: studio_account_deletion_schema; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_account_deletion_schema (
    singleton boolean DEFAULT true NOT NULL,
    version integer NOT NULL,
    CONSTRAINT studio_account_deletion_schema_singleton_check CHECK (singleton),
    CONSTRAINT studio_account_deletion_schema_version_check CHECK ((version = 1))
);


--
-- Name: studio_account_payment_cleanup; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_account_payment_cleanup (
    request_id uuid NOT NULL,
    user_id text NOT NULL,
    customer_id text NOT NULL,
    object_id text NOT NULL,
    kind text NOT NULL,
    state text NOT NULL,
    phase text,
    cursor text,
    work jsonb,
    lease_owner uuid,
    lease_expires_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    last_error text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_account_payment_cleanup_kind_check CHECK ((kind = ANY (ARRAY['summary'::text, 'setup_session'::text, 'setup_intent'::text, 'payment_method'::text, 'legacy_source'::text, 'customer'::text]))),
    CONSTRAINT studio_account_payment_cleanup_state_check CHECK ((state = ANY (ARRAY['verifying'::text, 'removing'::text, 'pending'::text, 'done'::text, 'verified'::text, 'stalled'::text])))
);


--
-- Name: studio_admin_access_adjustments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_admin_access_adjustments (
    id uuid NOT NULL,
    actor_id text NOT NULL,
    user_id text NOT NULL,
    reason text NOT NULL,
    request jsonb NOT NULL,
    before_state jsonb NOT NULL,
    after_state jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_admin_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_admin_memberships (
    user_id text NOT NULL,
    added_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_admin_model_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_admin_model_overrides (
    model_id text NOT NULL,
    enabled boolean NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    max_preview boolean DEFAULT false NOT NULL,
    free_image_eligible boolean DEFAULT false NOT NULL
);


--
-- Name: studio_admin_reward_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_admin_reward_snapshots (
    ticket_id uuid NOT NULL,
    bps integer NOT NULL,
    rate_num_usd_micros numeric(78,0),
    rate_den_credits numeric(78,0),
    rate_source text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_admin_reward_snapshots_bps_check CHECK (((bps >= 0) AND (bps <= 10000)))
);


--
-- Name: studio_admin_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_admin_settings (
    key text NOT NULL,
    value_int integer NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid,
    run_id uuid,
    user_id text NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    acquisition_kind text,
    acquisition_recorded_at timestamp without time zone,
    copied_from_asset_id uuid,
    copied_via_workflow_id uuid,
    normalized_from_asset_id uuid,
    uploaded_via_workflow_id uuid,
    entitlement_workflow_id uuid,
    object_key text NOT NULL,
    file_name text NOT NULL,
    content_type text NOT NULL,
    size_bytes integer NOT NULL,
    content_sha256 text,
    media_metadata jsonb,
    stale boolean DEFAULT false NOT NULL,
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_attribution_anchor_attestation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_attribution_anchor_attestation (
    function_name text NOT NULL,
    body_md5 text NOT NULL,
    installed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_auxiliary_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_auxiliary_operations (
    id uuid NOT NULL,
    user_id text NOT NULL,
    kind text NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    payload jsonb NOT NULL,
    provider_customer_id text,
    provider_session_id text,
    close_requested boolean DEFAULT false NOT NULL,
    session_post_started boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    CONSTRAINT studio_billing_auxiliary_operations_kind_check CHECK ((kind = ANY (ARRAY['cancel'::text, 'card_setup'::text]))),
    CONSTRAINT studio_billing_auxiliary_operations_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'open'::text, 'done'::text, 'needs_review'::text, 'abandoned_unexposed'::text])))
);


--
-- Name: studio_billing_checkout_intents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_checkout_intents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id text,
    user_id text NOT NULL,
    item_key text NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    stripe_customer_id text,
    stripe_price_id text,
    stripe_subscription_id text,
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_customers (
    user_id text NOT NULL,
    stripe_test_customer_id text,
    plan_key text,
    stripe_subscription_id text,
    plan_current_period_end timestamp without time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    plan_grant_pending boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    access_source text DEFAULT 'subscription'::text NOT NULL
);


--
-- Name: studio_billing_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    idempotency_key text NOT NULL,
    entry_type text NOT NULL,
    amount integer NOT NULL,
    lot text NOT NULL,
    ref_type text,
    ref_id text,
    reversal_of uuid,
    metadata jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_lots (
    user_id text NOT NULL,
    lot text NOT NULL,
    balance integer DEFAULT 0 NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_pending_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_pending_events (
    event_id text NOT NULL,
    type text NOT NULL,
    subscription_id text NOT NULL,
    payload jsonb NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    detail text,
    event_created timestamp without time zone NOT NULL,
    recorded_at timestamp without time zone DEFAULT now() NOT NULL,
    claimed_at timestamp without time zone,
    resolved_at timestamp without time zone
);


--
-- Name: studio_billing_quotes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_quotes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    workflow_id text,
    node_id text,
    model_id text,
    kie_credits integer NOT NULL,
    credits integer NOT NULL,
    parameters_hash text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_recovery_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_recovery_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    idempotency_key text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    amount_jpy integer NOT NULL,
    currency text DEFAULT 'JPY'::text NOT NULL,
    rate_numerator integer NOT NULL,
    rate_denominator integer NOT NULL,
    covered_credits integer NOT NULL,
    covered_debt_refs jsonb NOT NULL,
    stripe_payment_intent_id text,
    failure_code text,
    failure_detail text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_stripe_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_stripe_events (
    event_id text NOT NULL,
    type text NOT NULL,
    livemode boolean DEFAULT false NOT NULL,
    outcome text DEFAULT 'processed'::text NOT NULL,
    detail text,
    processed_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_billing_tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_billing_tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    quote_id uuid NOT NULL,
    user_id text NOT NULL,
    idempotency_key text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    provider_run_id text,
    credits_charged integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    settled_at timestamp without time zone
);


--
-- Name: studio_compose_object_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_compose_object_attempts (
    id uuid NOT NULL,
    run_id uuid,
    object_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_sweep_at timestamp with time zone,
    sweep_claim uuid,
    sweep_passes integer DEFAULT 0 NOT NULL,
    sweep_failures integer DEFAULT 0 NOT NULL,
    sweep_error text,
    absent_confirmed_at timestamp with time zone
);


--
-- Name: studio_creator_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_balances (
    creator_id text NOT NULL,
    balance_tenths_jpy integer DEFAULT 0 NOT NULL,
    stripe_connect_account_id text,
    connect_details_submitted boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_creator_cash_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_cash_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    creator_id text NOT NULL,
    order_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    gross_minor integer NOT NULL,
    creator_tenths integer NOT NULL,
    operator_tenths integer NOT NULL,
    currency text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    refunded_at timestamp with time zone
);


--
-- Name: studio_creator_connect_intents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_connect_intents (
    creator_id text NOT NULL,
    livemode boolean NOT NULL,
    country text NOT NULL,
    contact_email text NOT NULL,
    first_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id text,
    CONSTRAINT studio_creator_connect_intents_country_check CHECK ((country = ANY (ARRAY['US'::text, 'CA'::text])))
);


--
-- Name: studio_creator_earnings_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_earnings_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    creator_id text NOT NULL,
    idempotency_key text NOT NULL,
    entry_type text NOT NULL,
    amount_tenths_jpy integer NOT NULL,
    purchase_id uuid,
    metadata jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_creator_payout_adjustment_backing; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_adjustment_backing (
    payout_id uuid NOT NULL,
    root_payout_id uuid NOT NULL,
    reward_id uuid NOT NULL,
    offset_usd_micros bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_creator_payout_adjustment_backin_offset_usd_micros_check CHECK ((offset_usd_micros > 0))
);


--
-- Name: studio_creator_payout_adjustment_legs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_adjustment_legs (
    payout_id uuid NOT NULL,
    root_payout_id uuid NOT NULL,
    amount_usd_micros bigint NOT NULL,
    seq integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_creator_payout_adjustment_legs_amount_usd_micros_check CHECK ((amount_usd_micros <> 0)),
    CONSTRAINT studio_creator_payout_adjustment_legs_check CHECK ((root_payout_id <> payout_id))
);


--
-- Name: studio_creator_payout_allocations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_allocations (
    payout_id uuid NOT NULL,
    reward_id uuid NOT NULL,
    gross_usd_micros bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_creator_payout_allocations_gross_usd_micros_check CHECK ((gross_usd_micros > 0))
);


--
-- Name: studio_creator_payout_refund_diagnostics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_refund_diagnostics (
    payout_id uuid NOT NULL,
    reward_id uuid NOT NULL,
    creator_id text NOT NULL,
    gross_usd_micros bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_creator_payout_reservation_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.studio_creator_payout_reservation_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: studio_creator_payout_settlement_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_settlement_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    payout_id uuid NOT NULL,
    creator_id text NOT NULL,
    event_kind text NOT NULL,
    reverses_event_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_creator_payout_settlement_events_check CHECK ((((event_kind = 'settle'::text) AND (reverses_event_id IS NULL)) OR ((event_kind = 'reverse'::text) AND (reverses_event_id IS NOT NULL)))),
    CONSTRAINT studio_creator_payout_settlement_events_event_kind_check CHECK ((event_kind = ANY (ARRAY['settle'::text, 'reverse'::text])))
);


--
-- Name: studio_creator_payout_settlement_legs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payout_settlement_legs (
    event_id uuid NOT NULL,
    root_payout_id uuid NOT NULL,
    amount_usd_micros bigint NOT NULL,
    CONSTRAINT studio_creator_payout_settlement_legs_amount_usd_micros_check CHECK ((amount_usd_micros <> 0))
);


--
-- Name: studio_creator_payouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_payouts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    creator_id text NOT NULL,
    gross_usd_micros bigint NOT NULL,
    sending_fee_usd_micros bigint,
    net_usd_micros bigint,
    residual_usd_micros bigint,
    fee_collection text,
    fee_reference text,
    fee_quote_expires_at timestamp with time zone,
    status text DEFAULT 'pending_commit'::text NOT NULL,
    stripe_connect_account_id text,
    stripe_transfer_id text,
    idempotency_key text NOT NULL,
    committed_by text,
    committed_at timestamp with time zone,
    transfer_amount_minor bigint,
    transfer_currency text,
    failure_code text,
    failure_detail text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    transfer_route text,
    reservation_seq bigint,
    destination_country text,
    route_check text,
    route_check_detail text,
    route_check_transfer_id text,
    route_checked_at timestamp with time zone,
    CONSTRAINT studio_creator_payouts_check CHECK ((((sending_fee_usd_micros IS NULL) AND (net_usd_micros IS NULL) AND (residual_usd_micros IS NULL) AND (fee_collection IS NULL) AND (fee_reference IS NULL) AND (fee_quote_expires_at IS NULL)) OR ((sending_fee_usd_micros IS NOT NULL) AND (sending_fee_usd_micros >= 0) AND (net_usd_micros IS NOT NULL) AND (net_usd_micros > 0) AND (residual_usd_micros IS NOT NULL) AND (residual_usd_micros >= 0) AND (residual_usd_micros <= 9999) AND (gross_usd_micros = ((sending_fee_usd_micros + net_usd_micros) + residual_usd_micros)) AND (fee_collection IS NOT NULL) AND (fee_collection = ANY (ARRAY['platform_withheld'::text, 'provider_deducted'::text])) AND (fee_reference IS NOT NULL) AND (length(fee_reference) > 0) AND (fee_quote_expires_at IS NOT NULL) AND (transfer_route IS NOT NULL) AND (length(transfer_route) > 0) AND ((fee_collection <> 'provider_deducted'::text) OR (residual_usd_micros = 0)) AND (transfer_currency IS NOT NULL) AND (transfer_currency = 'USD'::text) AND (transfer_amount_minor IS NOT NULL) AND ((transfer_amount_minor * 10000) =
CASE
    WHEN (fee_collection = 'platform_withheld'::text) THEN net_usd_micros
    ELSE gross_usd_micros
END)))),
    CONSTRAINT studio_creator_payouts_destination_country CHECK (((destination_country IS NULL) OR (destination_country ~ '^[a-z]{2}$'::text))),
    CONSTRAINT studio_creator_payouts_gross_usd_micros_check CHECK ((gross_usd_micros > 0)),
    CONSTRAINT studio_creator_payouts_route_check CHECK ((((route_check IS NULL) AND (route_check_detail IS NULL) AND (route_check_transfer_id IS NULL) AND (route_checked_at IS NULL)) OR ((route_check IS NOT NULL) AND (route_check = ANY (ARRAY['match'::text, 'mismatch'::text, 'unknown'::text])) AND (route_check_detail IS NOT NULL) AND (route_check_transfer_id IS NOT NULL) AND (route_checked_at IS NOT NULL))))
);


--
-- Name: studio_creator_usage_rewards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_creator_usage_rewards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    creator_id text NOT NULL,
    ticket_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    credits_charged integer NOT NULL,
    amount_usd_micros bigint NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_deletion_operator_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_deletion_operator_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    queue text NOT NULL,
    target_key text NOT NULL,
    action text NOT NULL,
    operator_label text NOT NULL,
    note text,
    outcome text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_deletion_operator_actions_action_check CHECK ((action = ANY (ARRAY['retry'::text, 'resolve'::text]))),
    CONSTRAINT studio_deletion_operator_actions_queue_check CHECK ((queue = ANY (ARRAY['reward_receipt'::text, 'financial_hold'::text, 'scheduling'::text, 'payment_cleanup'::text, 'lineage'::text])))
);


--
-- Name: studio_node_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_node_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    node_id text NOT NULL,
    user_id text NOT NULL,
    node_type text NOT NULL,
    model_id text,
    quote_id text,
    ticket_id text,
    status text DEFAULT 'queued'::text NOT NULL,
    kie_task_id text,
    llm_terminal_intent jsonb,
    claimed_by text,
    claim_expires_at timestamp with time zone,
    compose_put_limit integer DEFAULT 5 NOT NULL,
    compose_resume_count integer DEFAULT 0 NOT NULL,
    compose_put_attempts integer DEFAULT 0 NOT NULL,
    compose_put_next_at timestamp with time zone,
    compose_paused boolean DEFAULT false NOT NULL,
    compose_host_quiescent boolean DEFAULT false NOT NULL,
    compose_ack_claim uuid,
    compose_ack_failures integer DEFAULT 0 NOT NULL,
    compose_ack_error text,
    compose_ack_next_at timestamp with time zone,
    compose_acked_at timestamp with time zone,
    compose_ack_attempted_at timestamp with time zone,
    compose_owner_token uuid,
    compose_owner_heartbeat timestamp with time zone,
    kie_credits_consumed text,
    kie_credits_provenance text,
    credits_charged integer DEFAULT 0 NOT NULL,
    input_hash text,
    node_sig_hash text,
    output_invalidated boolean DEFAULT false NOT NULL,
    request_snapshot jsonb,
    config_snapshot jsonb,
    usage_pending boolean DEFAULT false NOT NULL,
    sweep_attempted_at timestamp without time zone,
    sweep_next_attempt_at timestamp without time zone,
    sweep_last_clean_at timestamp without time zone,
    sweep_failures integer DEFAULT 0 NOT NULL,
    sweep_clean_streak integer DEFAULT 0 NOT NULL,
    reconcile_attempts integer DEFAULT 0 NOT NULL,
    reconcile_next_at timestamp with time zone,
    reconcile_blocked boolean DEFAULT false NOT NULL,
    reconcile_reason text,
    billing_status text DEFAULT 'none'::text NOT NULL,
    storage_blocked boolean DEFAULT false NOT NULL,
    error_message text,
    output jsonb,
    idempotency_key text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_deletion_operator_queue; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.studio_deletion_operator_queue AS
 SELECT 'reward_receipt'::text AS queue,
    (r.id)::text AS target_key,
    r.reconcile_reason AS reason,
    r.updated_at,
    r.created_at,
    NULL::timestamp with time zone AS resolved_at
   FROM public.studio_node_runs r
  WHERE ((r.status = 'running'::text) AND (r.reconcile_blocked = true))
UNION ALL
 SELECT 'financial_hold'::text AS queue,
    h.event_id AS target_key,
    h.event_type AS reason,
    h.recorded_at AS updated_at,
    h.recorded_at AS created_at,
    h.resolved_at
   FROM public.studio_account_deletion_financial_holds h
UNION ALL
 SELECT 'scheduling'::text AS queue,
    d.user_id AS target_key,
    (COALESCE((d.hold_code || ': '::text), ''::text) || d.last_error) AS reason,
    d.updated_at,
    d.updated_at AS created_at,
    NULL::timestamp with time zone AS resolved_at
   FROM public.studio_account_deletion_requests d
  WHERE (((d.state = 'scheduling'::text) OR (d.state = 'pending_period_end'::text)) AND (d.next_attempt_at IS NULL) AND (d.last_error IS NOT NULL))
UNION ALL
 SELECT 'payment_cleanup'::text AS queue,
    ((c.user_id || ':'::text) || c.customer_id) AS target_key,
    c.last_error AS reason,
    c.updated_at,
    c.updated_at AS created_at,
    NULL::timestamp with time zone AS resolved_at
   FROM public.studio_account_payment_cleanup c
  WHERE ((c.kind = 'customer'::text) AND (c.state = 'stalled'::text));


--
-- Name: studio_generation_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_generation_limits (
    user_id text NOT NULL,
    kind text NOT NULL,
    bucket timestamp with time zone NOT NULL,
    count integer DEFAULT 0 NOT NULL
);


--
-- Name: studio_marketplace_publications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_marketplace_publications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    published_version integer NOT NULL,
    published_fingerprint text NOT NULL,
    graph jsonb NOT NULL,
    name text NOT NULL,
    creator_display_name text,
    published_at timestamp without time zone DEFAULT now() NOT NULL,
    video_edits jsonb
);


--
-- Name: studio_money_entitlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_money_entitlements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    buyer_id text NOT NULL,
    workflow_id uuid NOT NULL,
    order_id uuid NOT NULL,
    workflow_version integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_money_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_money_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    buyer_id text NOT NULL,
    workflow_id uuid NOT NULL,
    seller_id text NOT NULL,
    workflow_version integer NOT NULL,
    workflow_title_snapshot text NOT NULL,
    seller_reference_snapshot text NOT NULL,
    price_basis_version text NOT NULL,
    price_minor integer NOT NULL,
    currency text NOT NULL,
    currency_exponent integer NOT NULL,
    idempotency_key text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    provider_payment_id text,
    provider_checkout_session_id text,
    listing_id uuid,
    published_version integer,
    published_fingerprint text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_money_payment_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_money_payment_events (
    provider_event_id text NOT NULL,
    order_id uuid,
    event_type text NOT NULL,
    signature_verified boolean NOT NULL,
    payload_sha256 text NOT NULL,
    amount_minor integer NOT NULL,
    currency text NOT NULL,
    currency_exponent integer NOT NULL,
    provider_payment_id text NOT NULL,
    reconciliation_reason text,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_money_refund_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_money_refund_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    idempotency_key text,
    status text DEFAULT 'initiated'::text NOT NULL,
    provider_refund_id text,
    failure_reason text,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_onboarding_surveys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_onboarding_surveys (
    user_id text NOT NULL,
    discovery text NOT NULL,
    experience text NOT NULL,
    goal text NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_plan_change_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_change_requests (
    id uuid NOT NULL,
    user_id text NOT NULL,
    subscription_id text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    change_snapshot jsonb NOT NULL,
    livemode boolean NOT NULL,
    kind text NOT NULL,
    status text NOT NULL,
    invoice_id text,
    schedule_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    provider_quote jsonb,
    provider_idempotency_key text,
    provider_sent_at timestamp with time zone,
    provider_expires_at timestamp with time zone,
    hold_reason text,
    verified_period_end timestamp with time zone,
    schedule_create_key text,
    schedule_create_sent_at timestamp with time zone,
    schedule_update_key text,
    schedule_update_sent_at timestamp with time zone,
    schedule_payload jsonb,
    CONSTRAINT studio_plan_change_requests_fingerprint_check CHECK ((fingerprint ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT studio_plan_change_requests_kind_check CHECK ((kind = ANY (ARRAY['upgrade'::text, 'downgrade'::text]))),
    CONSTRAINT studio_plan_change_requests_request_key_check CHECK (((length(request_key) >= 1) AND (length(request_key) <= 200))),
    CONSTRAINT studio_plan_change_requests_status_check CHECK ((status = ANY (ARRAY['prepared'::text, 'provider_pending'::text, 'scheduled'::text, 'verified'::text, 'finalized'::text, 'expired'::text, 'held'::text])))
);


--
-- Name: studio_plan_current_bindings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_current_bindings (
    subscription_id text NOT NULL,
    version integer NOT NULL,
    user_id text NOT NULL,
    plan_key text NOT NULL,
    sale_id uuid NOT NULL,
    billing_interval text NOT NULL,
    stripe_price_id text NOT NULL,
    currency text NOT NULL,
    amount_minor integer NOT NULL,
    monthly_credits integer NOT NULL,
    origin text NOT NULL,
    plan_change_request_id uuid NOT NULL,
    provider_invoice_id text NOT NULL,
    livemode boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_plan_current_bindings_amount_minor_check CHECK ((amount_minor > 0)),
    CONSTRAINT studio_plan_current_bindings_billing_interval_check CHECK ((billing_interval = ANY (ARRAY['month'::text, 'year'::text]))),
    CONSTRAINT studio_plan_current_bindings_currency_check CHECK ((currency = 'usd'::text)),
    CONSTRAINT studio_plan_current_bindings_monthly_credits_check CHECK ((monthly_credits > 0)),
    CONSTRAINT studio_plan_current_bindings_origin_check CHECK ((origin = ANY (ARRAY['upgrade'::text, 'downgrade'::text]))),
    CONSTRAINT studio_plan_current_bindings_version_check CHECK ((version >= 1))
);


--
-- Name: studio_plan_free_image_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_free_image_models (
    plan_key text NOT NULL,
    model_id text NOT NULL,
    CONSTRAINT studio_plan_free_image_models_plan_key_check CHECK ((plan_key = ANY (ARRAY['plan_intro'::text, 'plan_mid'::text, 'plan_pro'::text])))
);


--
-- Name: studio_plan_sale_credit_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_sale_credit_periods (
    stripe_subscription_id text NOT NULL,
    start_at timestamp with time zone NOT NULL,
    end_at timestamp with time zone NOT NULL,
    ledger_key text NOT NULL,
    CONSTRAINT studio_plan_sale_credit_periods_check CHECK ((end_at > start_at))
);


--
-- Name: studio_plan_sale_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_sale_subscriptions (
    stripe_subscription_id text NOT NULL,
    user_id text NOT NULL,
    plan_key text NOT NULL,
    sale_id uuid NOT NULL,
    currency text NOT NULL,
    amount_minor integer NOT NULL,
    billing_interval text NOT NULL,
    stripe_price_id text NOT NULL,
    monthly_credits integer NOT NULL,
    credit_anchor timestamp with time zone NOT NULL,
    paid_through timestamp with time zone NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_plan_sale_subscriptions_amount_minor_check CHECK ((amount_minor > 0)),
    CONSTRAINT studio_plan_sale_subscriptions_billing_interval_check CHECK ((billing_interval = ANY (ARRAY['month'::text, 'year'::text]))),
    CONSTRAINT studio_plan_sale_subscriptions_check CHECK ((paid_through > credit_anchor)),
    CONSTRAINT studio_plan_sale_subscriptions_monthly_credits_check CHECK ((monthly_credits > 0))
);


--
-- Name: studio_plan_sales; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_plan_sales (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    plan_key text NOT NULL,
    version integer NOT NULL,
    status text NOT NULL,
    terms jsonb NOT NULL,
    monthly_stripe_price_id text,
    annual_stripe_price_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    CONSTRAINT studio_plan_sales_plan_key_check CHECK ((plan_key = ANY (ARRAY['plan_intro'::text, 'plan_mid'::text, 'plan_pro'::text]))),
    CONSTRAINT studio_plan_sales_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'publishing'::text, 'published'::text, 'archived'::text]))),
    CONSTRAINT studio_plan_sales_version_check CHECK ((version > 0))
);


--
-- Name: studio_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    reporter_user_id text,
    reporter_ip text,
    reason text NOT NULL,
    status text DEFAULT 'received'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_retention_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_retention_categories (
    category text NOT NULL,
    reason_ja text NOT NULL,
    basis text NOT NULL,
    expiry interval,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_user_suspensions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_user_suspensions (
    user_id text NOT NULL,
    reason text NOT NULL,
    suspended_by text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_value_account_zones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_value_account_zones (
    user_id text NOT NULL,
    timezone text NOT NULL,
    reset_weekday integer NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_value_account_zones_reset_weekday_check CHECK (((reset_weekday >= 0) AND (reset_weekday <= 6)))
);


--
-- Name: studio_value_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_value_periods (
    user_id text NOT NULL,
    start_at timestamp with time zone NOT NULL,
    end_at timestamp with time zone NOT NULL,
    timezone text NOT NULL,
    used integer DEFAULT 0 NOT NULL,
    reserved integer DEFAULT 0 NOT NULL,
    CONSTRAINT studio_value_periods_reserved_check CHECK ((reserved >= 0)),
    CONSTRAINT studio_value_periods_used_check CHECK ((used >= 0))
);


--
-- Name: studio_value_storage_deletions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_value_storage_deletions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    asset_id uuid NOT NULL,
    object_key text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    source text DEFAULT 'val_quota'::text NOT NULL
);


--
-- Name: studio_value_ticket_allowances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_value_ticket_allowances (
    ticket_id uuid NOT NULL,
    user_id text NOT NULL,
    period_start timestamp with time zone NOT NULL,
    requested integer NOT NULL,
    reserved integer NOT NULL,
    consumed integer DEFAULT 0 NOT NULL,
    successful integer,
    state text DEFAULT 'reserved'::text NOT NULL,
    model_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_value_ticket_allowances_consumed_check CHECK ((consumed >= 0)),
    CONSTRAINT studio_value_ticket_allowances_requested_check CHECK ((requested > 0)),
    CONSTRAINT studio_value_ticket_allowances_reserved_check CHECK ((reserved >= 0)),
    CONSTRAINT studio_value_ticket_allowances_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'settled'::text, 'released'::text])))
);


--
-- Name: studio_ved_font_acquire_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_font_acquire_attempts (
    attempt_id uuid NOT NULL,
    user_id text NOT NULL,
    object_key text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    settled_at timestamp with time zone
);


--
-- Name: studio_ved_font_contents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_font_contents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    sha256 text NOT NULL,
    size_bytes integer NOT NULL,
    expanded_bytes integer,
    container text NOT NULL,
    object_key text NOT NULL,
    source_url text NOT NULL,
    license text,
    state text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_ved_font_job_pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_font_job_pins (
    job_id uuid NOT NULL,
    content_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_ved_font_publication_pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_font_publication_pins (
    publication_id uuid NOT NULL,
    content_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_ved_font_refs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_font_refs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    content_id uuid NOT NULL,
    user_id text NOT NULL,
    workflow_id uuid NOT NULL,
    node_id text NOT NULL,
    family text NOT NULL,
    weight integer NOT NULL,
    style text NOT NULL,
    subset text NOT NULL,
    unicode_range text,
    snapshot_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_ved_object_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_object_attempts (
    object_key text NOT NULL,
    job_id uuid,
    run_id uuid,
    user_id text NOT NULL,
    claim_token uuid,
    size_bytes bigint NOT NULL,
    sha256 text NOT NULL,
    content_type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    swept_at timestamp with time zone
);


--
-- Name: studio_ved_render_capabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_render_capabilities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worker_id text NOT NULL,
    probed_at timestamp with time zone DEFAULT now() NOT NULL,
    matrix jsonb NOT NULL
);


--
-- Name: studio_ved_render_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_ved_render_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    workflow_id uuid NOT NULL,
    node_id text NOT NULL,
    project_version integer NOT NULL,
    input_snapshot jsonb NOT NULL,
    kind text NOT NULL,
    params jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    idempotency_key text NOT NULL,
    claim_token uuid,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    heartbeat_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 2 NOT NULL,
    run_timeout_seconds integer DEFAULT 900 NOT NULL,
    output_run_id uuid,
    output_asset_id uuid,
    error_code text,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone
);


--
-- Name: studio_video_edit_projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_video_edit_projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id text NOT NULL,
    workflow_id uuid NOT NULL,
    node_id text NOT NULL,
    document jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    edit_revision text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_workflow_attribution_anchors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_workflow_attribution_anchors (
    workflow_id uuid NOT NULL,
    owner_id text NOT NULL,
    source_workflow_id uuid,
    entitlement_workflow_id uuid,
    usage_reward boolean,
    provenance text NOT NULL,
    owner_deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT studio_workflow_attribution_anchors_provenance_check CHECK ((provenance = ANY (ARRAY['captured'::text, 'seeded'::text, 'unresolved'::text])))
);


--
-- Name: studio_workflow_purchases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_workflow_purchases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id text NOT NULL,
    buyer_id text NOT NULL,
    seller_id text NOT NULL,
    price_credits integer NOT NULL,
    earning_tenths_jpy integer NOT NULL,
    platform_tenths_jpy integer NOT NULL,
    idempotency_key text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_workflow_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_workflow_views (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    viewer_id text,
    viewer_ip text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: studio_workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_workflows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id text NOT NULL,
    name text NOT NULL,
    graph jsonb DEFAULT '{"edges": [], "nodes": []}'::jsonb NOT NULL,
    visibility text DEFAULT 'private'::text NOT NULL,
    price_credits integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    output_epoch integer DEFAULT 0 NOT NULL,
    entitlement_workflow_id uuid,
    imported_listing_id uuid,
    imported_fingerprint text,
    copied_from_id uuid,
    creator_display_name text,
    usage_reward boolean DEFAULT false NOT NULL,
    share_id text,
    published_at timestamp without time zone,
    marketplace_version integer,
    marketplace_fingerprint text,
    marketplace_listing_id uuid,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."user" (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    email_verified boolean DEFAULT false NOT NULL,
    image text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: workflow_generations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_generations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id text NOT NULL,
    type text NOT NULL,
    provider text DEFAULT 'kie'::text NOT NULL,
    model text NOT NULL,
    prompt text NOT NULL,
    input_asset_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    state text DEFAULT 'queued'::text NOT NULL,
    provider_task_id text,
    progress integer DEFAULT 0 NOT NULL,
    output_asset_id uuid,
    credits_reserved integer DEFAULT 0 NOT NULL,
    provider_cost_usd text,
    error_message text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: workflow_scenes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_scenes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    sequence integer NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    prompt text DEFAULT ''::text NOT NULL,
    prompt_versions jsonb DEFAULT '[]'::jsonb NOT NULL,
    ref_asset_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    state text DEFAULT 'draft'::text NOT NULL,
    latest_generation_id uuid,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: workflow_stories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_stories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id text NOT NULL,
    story text NOT NULL,
    video_model text NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: account account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_pkey PRIMARY KEY (id);


--
-- Name: admin_secrets admin_secrets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_secrets
    ADD CONSTRAINT admin_secrets_pkey PRIMARY KEY (name);


--
-- Name: assemblies assemblies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assemblies
    ADD CONSTRAINT assemblies_pkey PRIMARY KEY (id);


--
-- Name: assets assets_object_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_object_key_unique UNIQUE (object_key);


--
-- Name: assets assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);


--
-- Name: billing_settings billing_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settings
    ADD CONSTRAINT billing_settings_pkey PRIMARY KEY (user_id);


--
-- Name: billing_settings billing_settings_stripe_customer_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settings
    ADD CONSTRAINT billing_settings_stripe_customer_id_unique UNIQUE (stripe_customer_id);


--
-- Name: billing_settings billing_settings_stripe_test_customer_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settings
    ADD CONSTRAINT billing_settings_stripe_test_customer_id_unique UNIQUE (stripe_test_customer_id);


--
-- Name: briefs briefs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.briefs
    ADD CONSTRAINT briefs_pkey PRIMARY KEY (id);


--
-- Name: chat_branch_selections chat_branch_selections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_branch_selections
    ADD CONSTRAINT chat_branch_selections_pkey PRIMARY KEY (id);


--
-- Name: chat_files chat_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_files
    ADD CONSTRAINT chat_files_pkey PRIMARY KEY (id);


--
-- Name: chat_memories chat_memories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memories
    ADD CONSTRAINT chat_memories_pkey PRIMARY KEY (id);


--
-- Name: chat_nodes chat_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_nodes
    ADD CONSTRAINT chat_nodes_pkey PRIMARY KEY (id);


--
-- Name: chat_runs chat_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_runs
    ADD CONSTRAINT chat_runs_pkey PRIMARY KEY (run_id);


--
-- Name: credit_ledger credit_ledger_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger
    ADD CONSTRAINT credit_ledger_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: credit_ledger credit_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger
    ADD CONSTRAINT credit_ledger_pkey PRIMARY KEY (id);


--
-- Name: generations generations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generations
    ADD CONSTRAINT generations_pkey PRIMARY KEY (id);


--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);


--
-- Name: jwks jwks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jwks
    ADD CONSTRAINT jwks_pkey PRIMARY KEY (id);


--
-- Name: notebooks notebooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_pkey PRIMARY KEY (id);


--
-- Name: notebooks notebooks_project_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_project_id_unique UNIQUE (project_id);


--
-- Name: oauth_access_token oauth_access_token_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_pkey PRIMARY KEY (id);


--
-- Name: oauth_access_token oauth_access_token_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_token_unique UNIQUE (token);


--
-- Name: oauth_client_assertion oauth_client_assertion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client_assertion
    ADD CONSTRAINT oauth_client_assertion_pkey PRIMARY KEY (id);


--
-- Name: oauth_client oauth_client_client_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client
    ADD CONSTRAINT oauth_client_client_id_unique UNIQUE (client_id);


--
-- Name: oauth_client oauth_client_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client
    ADD CONSTRAINT oauth_client_pkey PRIMARY KEY (id);


--
-- Name: oauth_client_resource oauth_client_resource_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client_resource
    ADD CONSTRAINT oauth_client_resource_pkey PRIMARY KEY (id);


--
-- Name: oauth_consent_display oauth_consent_display_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_consent_display
    ADD CONSTRAINT oauth_consent_display_pkey PRIMARY KEY (sig);


--
-- Name: oauth_consent oauth_consent_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_consent
    ADD CONSTRAINT oauth_consent_pkey PRIMARY KEY (id);


--
-- Name: oauth_refresh_token oauth_refresh_token_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_token
    ADD CONSTRAINT oauth_refresh_token_pkey PRIMARY KEY (id);


--
-- Name: oauth_refresh_token oauth_refresh_token_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_token
    ADD CONSTRAINT oauth_refresh_token_token_unique UNIQUE (token);


--
-- Name: oauth_resource oauth_resource_identifier_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_resource
    ADD CONSTRAINT oauth_resource_identifier_unique UNIQUE (identifier);


--
-- Name: oauth_resource oauth_resource_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_resource
    ADD CONSTRAINT oauth_resource_pkey PRIMARY KEY (id);


--
-- Name: onboarding_responses onboarding_responses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_responses
    ADD CONSTRAINT onboarding_responses_pkey PRIMARY KEY (user_id);


--
-- Name: pending_file_deletions pending_file_deletions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_file_deletions
    ADD CONSTRAINT pending_file_deletions_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);


--
-- Name: session session_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_token_unique UNIQUE (token);


--
-- Name: shots shots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shots
    ADD CONSTRAINT shots_pkey PRIMARY KEY (id);


--
-- Name: speech_calibration_samples speech_calibration_samples_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.speech_calibration_samples
    ADD CONSTRAINT speech_calibration_samples_pkey PRIMARY KEY (sample_key);


--
-- Name: studio_account_deletion_financial_holds studio_account_deletion_financial_holds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_financial_holds
    ADD CONSTRAINT studio_account_deletion_financial_holds_pkey PRIMARY KEY (event_id);


--
-- Name: studio_account_deletion_requests studio_account_deletion_requests_confirm_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_requests
    ADD CONSTRAINT studio_account_deletion_requests_confirm_token_hash_key UNIQUE (confirm_token_hash);


--
-- Name: studio_account_deletion_requests studio_account_deletion_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_requests
    ADD CONSTRAINT studio_account_deletion_requests_pkey PRIMARY KEY (user_id);


--
-- Name: studio_account_deletion_requests studio_account_deletion_requests_request_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_requests
    ADD CONSTRAINT studio_account_deletion_requests_request_id_key UNIQUE (request_id);


--
-- Name: studio_account_deletion_retained_records studio_account_deletion_retained_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_retained_records
    ADD CONSTRAINT studio_account_deletion_retained_records_pkey PRIMARY KEY (id);


--
-- Name: studio_account_deletion_retained_records studio_account_deletion_retained_records_user_id_category_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_retained_records
    ADD CONSTRAINT studio_account_deletion_retained_records_user_id_category_key UNIQUE (user_id, category);


--
-- Name: studio_account_deletion_schema studio_account_deletion_schema_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_schema
    ADD CONSTRAINT studio_account_deletion_schema_pkey PRIMARY KEY (singleton);


--
-- Name: studio_account_payment_cleanup studio_account_payment_cleanup_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_payment_cleanup
    ADD CONSTRAINT studio_account_payment_cleanup_pkey PRIMARY KEY (request_id, customer_id, object_id);


--
-- Name: studio_admin_access_adjustments studio_admin_access_adjustments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_access_adjustments
    ADD CONSTRAINT studio_admin_access_adjustments_pkey PRIMARY KEY (id);


--
-- Name: studio_admin_memberships studio_admin_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_memberships
    ADD CONSTRAINT studio_admin_memberships_pkey PRIMARY KEY (user_id);


--
-- Name: studio_admin_model_overrides studio_admin_model_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_model_overrides
    ADD CONSTRAINT studio_admin_model_overrides_pkey PRIMARY KEY (model_id);


--
-- Name: studio_admin_reward_snapshots studio_admin_reward_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_reward_snapshots
    ADD CONSTRAINT studio_admin_reward_snapshots_pkey PRIMARY KEY (ticket_id);


--
-- Name: studio_admin_settings studio_admin_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_settings
    ADD CONSTRAINT studio_admin_settings_pkey PRIMARY KEY (key);


--
-- Name: studio_assets studio_assets_object_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_object_key_unique UNIQUE (object_key);


--
-- Name: studio_assets studio_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_pkey PRIMARY KEY (id);


--
-- Name: studio_attribution_anchor_attestation studio_attribution_anchor_attestation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_attribution_anchor_attestation
    ADD CONSTRAINT studio_attribution_anchor_attestation_pkey PRIMARY KEY (function_name);


--
-- Name: studio_billing_auxiliary_operations studio_billing_auxiliary_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_auxiliary_operations
    ADD CONSTRAINT studio_billing_auxiliary_operations_pkey PRIMARY KEY (id);


--
-- Name: studio_billing_checkout_intents studio_billing_checkout_intents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_checkout_intents
    ADD CONSTRAINT studio_billing_checkout_intents_pkey PRIMARY KEY (id);


--
-- Name: studio_billing_checkout_intents studio_billing_checkout_intents_session_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_checkout_intents
    ADD CONSTRAINT studio_billing_checkout_intents_session_id_unique UNIQUE (session_id);


--
-- Name: studio_billing_customers studio_billing_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_customers
    ADD CONSTRAINT studio_billing_customers_pkey PRIMARY KEY (user_id);


--
-- Name: studio_billing_ledger studio_billing_ledger_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_ledger
    ADD CONSTRAINT studio_billing_ledger_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_billing_ledger studio_billing_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_ledger
    ADD CONSTRAINT studio_billing_ledger_pkey PRIMARY KEY (id);


--
-- Name: studio_billing_pending_events studio_billing_pending_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_pending_events
    ADD CONSTRAINT studio_billing_pending_events_pkey PRIMARY KEY (event_id);


--
-- Name: studio_billing_quotes studio_billing_quotes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_quotes
    ADD CONSTRAINT studio_billing_quotes_pkey PRIMARY KEY (id);


--
-- Name: studio_billing_recovery_attempts studio_billing_recovery_attempts_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_recovery_attempts
    ADD CONSTRAINT studio_billing_recovery_attempts_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_billing_recovery_attempts studio_billing_recovery_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_recovery_attempts
    ADD CONSTRAINT studio_billing_recovery_attempts_pkey PRIMARY KEY (id);


--
-- Name: studio_billing_stripe_events studio_billing_stripe_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_stripe_events
    ADD CONSTRAINT studio_billing_stripe_events_pkey PRIMARY KEY (event_id);


--
-- Name: studio_billing_tickets studio_billing_tickets_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_tickets
    ADD CONSTRAINT studio_billing_tickets_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_billing_tickets studio_billing_tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_tickets
    ADD CONSTRAINT studio_billing_tickets_pkey PRIMARY KEY (id);


--
-- Name: studio_compose_object_attempts studio_compose_object_attempts_object_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_compose_object_attempts
    ADD CONSTRAINT studio_compose_object_attempts_object_key_unique UNIQUE (object_key);


--
-- Name: studio_compose_object_attempts studio_compose_object_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_compose_object_attempts
    ADD CONSTRAINT studio_compose_object_attempts_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_balances studio_creator_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_balances
    ADD CONSTRAINT studio_creator_balances_pkey PRIMARY KEY (creator_id);


--
-- Name: studio_creator_cash_ledger studio_creator_cash_ledger_order_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_cash_ledger
    ADD CONSTRAINT studio_creator_cash_ledger_order_id_unique UNIQUE (order_id);


--
-- Name: studio_creator_cash_ledger studio_creator_cash_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_cash_ledger
    ADD CONSTRAINT studio_creator_cash_ledger_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_connect_intents studio_creator_connect_intents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_connect_intents
    ADD CONSTRAINT studio_creator_connect_intents_pkey PRIMARY KEY (creator_id, livemode);


--
-- Name: studio_creator_earnings_ledger studio_creator_earnings_ledger_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_earnings_ledger
    ADD CONSTRAINT studio_creator_earnings_ledger_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_creator_earnings_ledger studio_creator_earnings_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_earnings_ledger
    ADD CONSTRAINT studio_creator_earnings_ledger_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_payout_adjustment_backing studio_creator_payout_adjustment_backing_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_backing
    ADD CONSTRAINT studio_creator_payout_adjustment_backing_pkey PRIMARY KEY (payout_id, root_payout_id, reward_id);


--
-- Name: studio_creator_payout_adjustment_legs studio_creator_payout_adjustment_legs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_legs
    ADD CONSTRAINT studio_creator_payout_adjustment_legs_pkey PRIMARY KEY (payout_id, root_payout_id);


--
-- Name: studio_creator_payout_allocations studio_creator_payout_allocations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_allocations
    ADD CONSTRAINT studio_creator_payout_allocations_pkey PRIMARY KEY (payout_id, reward_id);


--
-- Name: studio_creator_payout_refund_diagnostics studio_creator_payout_refund_diagnostics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_refund_diagnostics
    ADD CONSTRAINT studio_creator_payout_refund_diagnostics_pkey PRIMARY KEY (payout_id, reward_id);


--
-- Name: studio_creator_payout_settlement_events studio_creator_payout_settlement_event_payout_id_event_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_events
    ADD CONSTRAINT studio_creator_payout_settlement_event_payout_id_event_kind_key UNIQUE (payout_id, event_kind);


--
-- Name: studio_creator_payout_settlement_events studio_creator_payout_settlement_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_events
    ADD CONSTRAINT studio_creator_payout_settlement_events_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_payout_settlement_legs studio_creator_payout_settlement_legs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_legs
    ADD CONSTRAINT studio_creator_payout_settlement_legs_pkey PRIMARY KEY (event_id, root_payout_id);


--
-- Name: studio_creator_payouts studio_creator_payouts_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payouts
    ADD CONSTRAINT studio_creator_payouts_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: studio_creator_payouts studio_creator_payouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payouts
    ADD CONSTRAINT studio_creator_payouts_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_usage_rewards studio_creator_usage_rewards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_usage_rewards
    ADD CONSTRAINT studio_creator_usage_rewards_pkey PRIMARY KEY (id);


--
-- Name: studio_creator_usage_rewards studio_creator_usage_rewards_ticket_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_usage_rewards
    ADD CONSTRAINT studio_creator_usage_rewards_ticket_id_unique UNIQUE (ticket_id);


--
-- Name: studio_deletion_operator_actions studio_deletion_operator_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_deletion_operator_actions
    ADD CONSTRAINT studio_deletion_operator_actions_pkey PRIMARY KEY (id);


--
-- Name: studio_generation_limits studio_generation_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_generation_limits
    ADD CONSTRAINT studio_generation_limits_pkey PRIMARY KEY (user_id, kind);


--
-- Name: studio_marketplace_publications studio_marketplace_publications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_marketplace_publications
    ADD CONSTRAINT studio_marketplace_publications_pkey PRIMARY KEY (id);


--
-- Name: studio_money_entitlements studio_money_entitlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_entitlements
    ADD CONSTRAINT studio_money_entitlements_pkey PRIMARY KEY (id);


--
-- Name: studio_money_orders studio_money_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_orders
    ADD CONSTRAINT studio_money_orders_pkey PRIMARY KEY (id);


--
-- Name: studio_money_payment_events studio_money_payment_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_payment_events
    ADD CONSTRAINT studio_money_payment_events_pkey PRIMARY KEY (provider_event_id);


--
-- Name: studio_money_refund_attempts studio_money_refund_attempts_order_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_refund_attempts
    ADD CONSTRAINT studio_money_refund_attempts_order_id_unique UNIQUE (order_id);


--
-- Name: studio_money_refund_attempts studio_money_refund_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_refund_attempts
    ADD CONSTRAINT studio_money_refund_attempts_pkey PRIMARY KEY (id);


--
-- Name: studio_node_runs studio_node_runs_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_node_runs
    ADD CONSTRAINT studio_node_runs_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_node_runs studio_node_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_node_runs
    ADD CONSTRAINT studio_node_runs_pkey PRIMARY KEY (id);


--
-- Name: studio_onboarding_surveys studio_onboarding_surveys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_onboarding_surveys
    ADD CONSTRAINT studio_onboarding_surveys_pkey PRIMARY KEY (user_id);


--
-- Name: studio_plan_change_requests studio_plan_change_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_change_requests
    ADD CONSTRAINT studio_plan_change_requests_pkey PRIMARY KEY (id);


--
-- Name: studio_plan_change_requests studio_plan_change_requests_user_id_request_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_change_requests
    ADD CONSTRAINT studio_plan_change_requests_user_id_request_key_key UNIQUE (user_id, request_key);


--
-- Name: studio_plan_current_bindings studio_plan_current_bindings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_current_bindings
    ADD CONSTRAINT studio_plan_current_bindings_pkey PRIMARY KEY (subscription_id, version);


--
-- Name: studio_plan_current_bindings studio_plan_current_bindings_plan_change_request_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_current_bindings
    ADD CONSTRAINT studio_plan_current_bindings_plan_change_request_id_key UNIQUE (plan_change_request_id);


--
-- Name: studio_plan_free_image_models studio_plan_free_image_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_free_image_models
    ADD CONSTRAINT studio_plan_free_image_models_pkey PRIMARY KEY (plan_key, model_id);


--
-- Name: studio_plan_sale_credit_periods studio_plan_sale_credit_periods_ledger_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_credit_periods
    ADD CONSTRAINT studio_plan_sale_credit_periods_ledger_key_key UNIQUE (ledger_key);


--
-- Name: studio_plan_sale_credit_periods studio_plan_sale_credit_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_credit_periods
    ADD CONSTRAINT studio_plan_sale_credit_periods_pkey PRIMARY KEY (stripe_subscription_id, start_at);


--
-- Name: studio_plan_sale_subscriptions studio_plan_sale_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_subscriptions
    ADD CONSTRAINT studio_plan_sale_subscriptions_pkey PRIMARY KEY (stripe_subscription_id);


--
-- Name: studio_plan_sales studio_plan_sales_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sales
    ADD CONSTRAINT studio_plan_sales_pkey PRIMARY KEY (id);


--
-- Name: studio_plan_sales studio_plan_sales_plan_key_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sales
    ADD CONSTRAINT studio_plan_sales_plan_key_version_key UNIQUE (plan_key, version);


--
-- Name: studio_reports studio_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_reports
    ADD CONSTRAINT studio_reports_pkey PRIMARY KEY (id);


--
-- Name: studio_retention_categories studio_retention_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_retention_categories
    ADD CONSTRAINT studio_retention_categories_pkey PRIMARY KEY (category);


--
-- Name: studio_user_suspensions studio_user_suspensions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_user_suspensions
    ADD CONSTRAINT studio_user_suspensions_pkey PRIMARY KEY (user_id);


--
-- Name: studio_value_account_zones studio_value_account_zones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_account_zones
    ADD CONSTRAINT studio_value_account_zones_pkey PRIMARY KEY (user_id);


--
-- Name: studio_value_periods studio_value_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_periods
    ADD CONSTRAINT studio_value_periods_pkey PRIMARY KEY (user_id, start_at);


--
-- Name: studio_value_storage_deletions studio_value_storage_deletions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_storage_deletions
    ADD CONSTRAINT studio_value_storage_deletions_pkey PRIMARY KEY (id);


--
-- Name: studio_value_ticket_allowances studio_value_ticket_allowances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_ticket_allowances
    ADD CONSTRAINT studio_value_ticket_allowances_pkey PRIMARY KEY (ticket_id);


--
-- Name: studio_ved_font_acquire_attempts studio_ved_font_acquire_attempts_object_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_acquire_attempts
    ADD CONSTRAINT studio_ved_font_acquire_attempts_object_key_unique UNIQUE (object_key);


--
-- Name: studio_ved_font_acquire_attempts studio_ved_font_acquire_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_acquire_attempts
    ADD CONSTRAINT studio_ved_font_acquire_attempts_pkey PRIMARY KEY (attempt_id);


--
-- Name: studio_ved_font_contents studio_ved_font_contents_object_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_contents
    ADD CONSTRAINT studio_ved_font_contents_object_key_unique UNIQUE (object_key);


--
-- Name: studio_ved_font_contents studio_ved_font_contents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_contents
    ADD CONSTRAINT studio_ved_font_contents_pkey PRIMARY KEY (id);


--
-- Name: studio_ved_font_job_pins studio_ved_font_job_pins_job_id_content_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_job_pins
    ADD CONSTRAINT studio_ved_font_job_pins_job_id_content_id_pk PRIMARY KEY (job_id, content_id);


--
-- Name: studio_ved_font_publication_pins studio_ved_font_publication_pins_publication_id_content_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_publication_pins
    ADD CONSTRAINT studio_ved_font_publication_pins_publication_id_content_id_pk PRIMARY KEY (publication_id, content_id);


--
-- Name: studio_ved_font_refs studio_ved_font_refs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_refs
    ADD CONSTRAINT studio_ved_font_refs_pkey PRIMARY KEY (id);


--
-- Name: studio_ved_object_attempts studio_ved_object_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_object_attempts
    ADD CONSTRAINT studio_ved_object_attempts_pkey PRIMARY KEY (object_key);


--
-- Name: studio_ved_render_capabilities studio_ved_render_capabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_render_capabilities
    ADD CONSTRAINT studio_ved_render_capabilities_pkey PRIMARY KEY (id);


--
-- Name: studio_ved_render_jobs studio_ved_render_jobs_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_render_jobs
    ADD CONSTRAINT studio_ved_render_jobs_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_ved_render_jobs studio_ved_render_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_render_jobs
    ADD CONSTRAINT studio_ved_render_jobs_pkey PRIMARY KEY (id);


--
-- Name: studio_video_edit_projects studio_video_edit_projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_video_edit_projects
    ADD CONSTRAINT studio_video_edit_projects_pkey PRIMARY KEY (id);


--
-- Name: studio_workflow_attribution_anchors studio_workflow_attribution_anchors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_attribution_anchors
    ADD CONSTRAINT studio_workflow_attribution_anchors_pkey PRIMARY KEY (workflow_id);


--
-- Name: studio_workflow_purchases studio_workflow_purchases_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_purchases
    ADD CONSTRAINT studio_workflow_purchases_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: studio_workflow_purchases studio_workflow_purchases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_purchases
    ADD CONSTRAINT studio_workflow_purchases_pkey PRIMARY KEY (id);


--
-- Name: studio_workflow_views studio_workflow_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_views
    ADD CONSTRAINT studio_workflow_views_pkey PRIMARY KEY (id);


--
-- Name: studio_workflows studio_workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflows
    ADD CONSTRAINT studio_workflows_pkey PRIMARY KEY (id);


--
-- Name: user user_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_email_unique UNIQUE (email);


--
-- Name: user user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);


--
-- Name: verification verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);


--
-- Name: workflow_generations workflow_generations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_generations
    ADD CONSTRAINT workflow_generations_pkey PRIMARY KEY (id);


--
-- Name: workflow_scenes workflow_scenes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_scenes
    ADD CONSTRAINT workflow_scenes_pkey PRIMARY KEY (id);


--
-- Name: workflow_stories workflow_stories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_stories
    ADD CONSTRAINT workflow_stories_pkey PRIMARY KEY (id);


--
-- Name: brief_project_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX brief_project_version_idx ON public.briefs USING btree (project_id, version);


--
-- Name: chat_branch_selections_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_branch_selections_uniq ON public.chat_branch_selections USING btree (project_id, parent_id);


--
-- Name: chat_files_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_files_project_idx ON public.chat_files USING btree (project_id);


--
-- Name: chat_memories_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_memories_project_idx ON public.chat_memories USING btree (project_id);


--
-- Name: chat_nodes_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_nodes_project_idx ON public.chat_nodes USING btree (project_id, parent_id);


--
-- Name: creator_payout_adjustment_backing_reward; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX creator_payout_adjustment_backing_reward ON public.studio_creator_payout_adjustment_backing USING btree (reward_id);


--
-- Name: creator_payout_adjustment_legs_root; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX creator_payout_adjustment_legs_root ON public.studio_creator_payout_adjustment_legs USING btree (root_payout_id);


--
-- Name: creator_payout_settlement_legs_root; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX creator_payout_settlement_legs_root ON public.studio_creator_payout_settlement_legs USING btree (root_payout_id);


--
-- Name: credit_ledger_bucket_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_ledger_bucket_expiry_idx ON public.credit_ledger USING btree (user_id, credit_bucket, expires_at);


--
-- Name: oauth_access_token_authorization_code_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_access_token_authorization_code_id_idx ON public.oauth_access_token USING btree (authorization_code_id);


--
-- Name: oauth_access_token_client_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_access_token_client_id_idx ON public.oauth_access_token USING btree (client_id);


--
-- Name: oauth_access_token_refresh_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_access_token_refresh_id_idx ON public.oauth_access_token USING btree (refresh_id);


--
-- Name: oauth_access_token_session_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_access_token_session_id_idx ON public.oauth_access_token USING btree (session_id);


--
-- Name: oauth_access_token_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_access_token_user_id_idx ON public.oauth_access_token USING btree (user_id);


--
-- Name: oauth_client_resource_client_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_client_resource_client_id_idx ON public.oauth_client_resource USING btree (client_id);


--
-- Name: oauth_client_resource_resource_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_client_resource_resource_id_idx ON public.oauth_client_resource USING btree (resource_id);


--
-- Name: oauth_client_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_client_user_id_idx ON public.oauth_client USING btree (user_id);


--
-- Name: oauth_consent_client_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_consent_client_id_idx ON public.oauth_consent USING btree (client_id);


--
-- Name: oauth_consent_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_consent_user_id_idx ON public.oauth_consent USING btree (user_id);


--
-- Name: oauth_refresh_token_authorization_code_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_refresh_token_authorization_code_id_idx ON public.oauth_refresh_token USING btree (authorization_code_id);


--
-- Name: oauth_refresh_token_client_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_refresh_token_client_id_idx ON public.oauth_refresh_token USING btree (client_id);


--
-- Name: oauth_refresh_token_session_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_refresh_token_session_id_idx ON public.oauth_refresh_token USING btree (session_id);


--
-- Name: oauth_refresh_token_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oauth_refresh_token_user_id_idx ON public.oauth_refresh_token USING btree (user_id);


--
-- Name: pending_file_deletions_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_file_deletions_created_idx ON public.pending_file_deletions USING btree (created_at);


--
-- Name: speech_calibration_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX speech_calibration_lookup_idx ON public.speech_calibration_samples USING btree (model, pace, created_at);


--
-- Name: studio_account_deletion_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_account_deletion_due_idx ON public.studio_account_deletion_requests USING btree (execute_after) WHERE (state = 'pending_period_end'::text);


--
-- Name: studio_account_payment_cleanup_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_account_payment_cleanup_due ON public.studio_account_payment_cleanup USING btree (next_attempt_at) WHERE ((kind = 'customer'::text) AND (state = 'pending'::text));


--
-- Name: studio_account_payment_cleanup_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_account_payment_cleanup_user ON public.studio_account_payment_cleanup USING btree (user_id);


--
-- Name: studio_assets_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_assets_expiry_idx ON public.studio_assets USING btree (expires_at);


--
-- Name: studio_assets_normalized_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_assets_normalized_from_idx ON public.studio_assets USING btree (normalized_from_asset_id);


--
-- Name: studio_assets_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_assets_user_idx ON public.studio_assets USING btree (user_id);


--
-- Name: studio_assets_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_assets_workflow_idx ON public.studio_assets USING btree (workflow_id);


--
-- Name: studio_attr_anchors_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_attr_anchors_owner_idx ON public.studio_workflow_attribution_anchors USING btree (owner_id);


--
-- Name: studio_billing_auxiliary_one_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_billing_auxiliary_one_open ON public.studio_billing_auxiliary_operations USING btree (user_id, kind) WHERE (state <> ALL (ARRAY['done'::text, 'abandoned_unexposed'::text]));


--
-- Name: studio_billing_ledger_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_billing_ledger_user_idx ON public.studio_billing_ledger USING btree (user_id);


--
-- Name: studio_billing_lots_user_lot_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_billing_lots_user_lot_idx ON public.studio_billing_lots USING btree (user_id, lot);


--
-- Name: studio_billing_pending_events_sub_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_billing_pending_events_sub_state_idx ON public.studio_billing_pending_events USING btree (subscription_id, state);


--
-- Name: studio_billing_quotes_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_billing_quotes_user_idx ON public.studio_billing_quotes USING btree (user_id);


--
-- Name: studio_billing_tickets_provider_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_billing_tickets_provider_run_idx ON public.studio_billing_tickets USING btree (provider_run_id);


--
-- Name: studio_billing_tickets_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_billing_tickets_user_idx ON public.studio_billing_tickets USING btree (user_id);


--
-- Name: studio_checkout_intents_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_checkout_intents_user_idx ON public.studio_billing_checkout_intents USING btree (user_id);


--
-- Name: studio_creator_earnings_creator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_creator_earnings_creator_idx ON public.studio_creator_earnings_ledger USING btree (creator_id);


--
-- Name: studio_creator_payout_allocations_reward_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_creator_payout_allocations_reward_idx ON public.studio_creator_payout_allocations USING btree (reward_id);


--
-- Name: studio_creator_payouts_creator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_creator_payouts_creator_idx ON public.studio_creator_payouts USING btree (creator_id);


--
-- Name: studio_money_entitlements_unique_buyer; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_money_entitlements_unique_buyer ON public.studio_money_entitlements USING btree (buyer_id, workflow_id);


--
-- Name: studio_money_entitlements_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_money_entitlements_workflow_idx ON public.studio_money_entitlements USING btree (workflow_id);


--
-- Name: studio_money_orders_buyer_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_money_orders_buyer_key_idx ON public.studio_money_orders USING btree (buyer_id, idempotency_key);


--
-- Name: studio_money_orders_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_money_orders_workflow_idx ON public.studio_money_orders USING btree (workflow_id);


--
-- Name: studio_money_refund_attempts_creator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_money_refund_attempts_creator_idx ON public.studio_money_refund_attempts USING btree (created_by);


--
-- Name: studio_node_runs_billing_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_node_runs_billing_idx ON public.studio_node_runs USING btree (billing_status);


--
-- Name: studio_node_runs_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_node_runs_status_idx ON public.studio_node_runs USING btree (status);


--
-- Name: studio_node_runs_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_node_runs_user_idx ON public.studio_node_runs USING btree (user_id);


--
-- Name: studio_node_runs_workflow_node_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_node_runs_workflow_node_idx ON public.studio_node_runs USING btree (workflow_id, node_id);


--
-- Name: studio_plan_change_invoice_binding; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_change_invoice_binding ON public.studio_plan_change_requests USING btree (invoice_id, livemode) WHERE (invoice_id IS NOT NULL);


--
-- Name: studio_plan_change_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_change_one_active ON public.studio_plan_change_requests USING btree (subscription_id, livemode) WHERE (status <> ALL (ARRAY['finalized'::text, 'expired'::text]));


--
-- Name: studio_plan_change_schedule_binding; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_change_schedule_binding ON public.studio_plan_change_requests USING btree (schedule_id, livemode) WHERE (schedule_id IS NOT NULL);


--
-- Name: studio_plan_sales_one_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_sales_one_draft ON public.studio_plan_sales USING btree (plan_key) WHERE (status = 'draft'::text);


--
-- Name: studio_plan_sales_one_published; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_sales_one_published ON public.studio_plan_sales USING btree (plan_key) WHERE (status = 'published'::text);


--
-- Name: studio_plan_sales_one_publishing; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_plan_sales_one_publishing ON public.studio_plan_sales USING btree (plan_key) WHERE (status = 'publishing'::text);


--
-- Name: studio_purchases_buyer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_purchases_buyer_idx ON public.studio_workflow_purchases USING btree (buyer_id);


--
-- Name: studio_purchases_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_purchases_workflow_idx ON public.studio_workflow_purchases USING btree (workflow_id);


--
-- Name: studio_recovery_attempts_one_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_recovery_attempts_one_pending_idx ON public.studio_billing_recovery_attempts USING btree (user_id) WHERE (status = 'pending'::text);


--
-- Name: studio_recovery_attempts_pi_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_recovery_attempts_pi_idx ON public.studio_billing_recovery_attempts USING btree (stripe_payment_intent_id);


--
-- Name: studio_recovery_attempts_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_recovery_attempts_user_idx ON public.studio_billing_recovery_attempts USING btree (user_id);


--
-- Name: studio_reports_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_reports_status_idx ON public.studio_reports USING btree (status);


--
-- Name: studio_reports_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_reports_workflow_idx ON public.studio_reports USING btree (workflow_id);


--
-- Name: studio_retained_records_purge_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_retained_records_purge_idx ON public.studio_account_deletion_retained_records USING btree (purge_after) WHERE ((purged_at IS NULL) AND (legal_hold = false));


--
-- Name: studio_usage_rewards_creator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_usage_rewards_creator_idx ON public.studio_creator_usage_rewards USING btree (creator_id);


--
-- Name: studio_value_storage_deletions_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_value_storage_deletions_pending_idx ON public.studio_value_storage_deletions USING btree (created_at);


--
-- Name: studio_ved_font_acquire_attempts_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_acquire_attempts_status ON public.studio_ved_font_acquire_attempts USING btree (status, created_at);


--
-- Name: studio_ved_font_contents_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_contents_user ON public.studio_ved_font_contents USING btree (user_id);


--
-- Name: studio_ved_font_contents_user_sha; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_ved_font_contents_user_sha ON public.studio_ved_font_contents USING btree (user_id, sha256);


--
-- Name: studio_ved_font_job_pins_content; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_job_pins_content ON public.studio_ved_font_job_pins USING btree (content_id);


--
-- Name: studio_ved_font_pub_pins_content; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_pub_pins_content ON public.studio_ved_font_publication_pins USING btree (content_id);


--
-- Name: studio_ved_font_refs_content; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_refs_content ON public.studio_ved_font_refs USING btree (content_id);


--
-- Name: studio_ved_font_refs_decl; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_ved_font_refs_decl ON public.studio_ved_font_refs USING btree (content_id, workflow_id, node_id, family, weight, style, subset);


--
-- Name: studio_ved_font_refs_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_refs_entity ON public.studio_ved_font_refs USING btree (workflow_id, node_id);


--
-- Name: studio_ved_font_refs_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_font_refs_user ON public.studio_ved_font_refs USING btree (user_id);


--
-- Name: studio_ved_object_attempts_unpublished; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_object_attempts_unpublished ON public.studio_ved_object_attempts USING btree (created_at);


--
-- Name: studio_ved_render_jobs_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_render_jobs_entity ON public.studio_ved_render_jobs USING btree (workflow_id, node_id, user_id);


--
-- Name: studio_ved_render_jobs_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_render_jobs_queue ON public.studio_ved_render_jobs USING btree (status, created_at);


--
-- Name: studio_ved_render_jobs_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_ved_render_jobs_user ON public.studio_ved_render_jobs USING btree (user_id);


--
-- Name: studio_video_edit_projects_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_video_edit_projects_owner ON public.studio_video_edit_projects USING btree (owner_id);


--
-- Name: studio_video_edit_projects_wf_node; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_video_edit_projects_wf_node ON public.studio_video_edit_projects USING btree (workflow_id, node_id);


--
-- Name: studio_workflow_views_workflow_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_workflow_views_workflow_idx ON public.studio_workflow_views USING btree (workflow_id);


--
-- Name: studio_workflows_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_workflows_owner_idx ON public.studio_workflows USING btree (owner_id);


--
-- Name: studio_workflows_public_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX studio_workflows_public_idx ON public.studio_workflows USING btree (visibility, status);


--
-- Name: studio_workflows_share_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX studio_workflows_share_id_idx ON public.studio_workflows USING btree (share_id);


--
-- Name: studio_billing_customers studio_billing_access_source_guard_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_billing_access_source_guard_trigger BEFORE INSERT OR UPDATE ON public.studio_billing_customers FOR EACH ROW EXECUTE FUNCTION public.studio_billing_access_source_guard();


--
-- Name: studio_plan_change_requests studio_plan_change_facts; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_plan_change_facts BEFORE UPDATE ON public.studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION public.studio_plan_change_preserve_facts();


--
-- Name: studio_plan_change_requests studio_plan_change_lifecycle_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_plan_change_lifecycle_guard BEFORE UPDATE ON public.studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION public.studio_plan_change_lifecycle();


--
-- Name: studio_plan_change_requests studio_plan_change_schedule_facts; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_plan_change_schedule_facts BEFORE UPDATE ON public.studio_plan_change_requests FOR EACH ROW EXECUTE FUNCTION public.studio_plan_change_schedule_guard();


--
-- Name: studio_plan_current_bindings studio_plan_current_bindings_no_rewrite; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_plan_current_bindings_no_rewrite BEFORE DELETE OR UPDATE ON public.studio_plan_current_bindings FOR EACH ROW EXECUTE FUNCTION public.studio_plan_current_bindings_immutable();


--
-- Name: studio_workflows studio_workflows_anchor_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER studio_workflows_anchor_write AFTER INSERT OR DELETE OR UPDATE ON public.studio_workflows FOR EACH ROW EXECUTE FUNCTION public.del_anchor_capture_v1();


--
-- Name: account account_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: admin_secrets admin_secrets_updated_by_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_secrets
    ADD CONSTRAINT admin_secrets_updated_by_user_id_fk FOREIGN KEY (updated_by) REFERENCES public."user"(id) ON DELETE SET NULL;


--
-- Name: assemblies assemblies_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assemblies
    ADD CONSTRAINT assemblies_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: assemblies assemblies_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assemblies
    ADD CONSTRAINT assemblies_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: assets assets_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: assets assets_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: billing_settings billing_settings_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settings
    ADD CONSTRAINT billing_settings_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: briefs briefs_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.briefs
    ADD CONSTRAINT briefs_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: chat_branch_selections chat_branch_selections_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_branch_selections
    ADD CONSTRAINT chat_branch_selections_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: chat_files chat_files_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_files
    ADD CONSTRAINT chat_files_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: chat_memories chat_memories_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memories
    ADD CONSTRAINT chat_memories_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: chat_nodes chat_nodes_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_nodes
    ADD CONSTRAINT chat_nodes_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: chat_runs chat_runs_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_runs
    ADD CONSTRAINT chat_runs_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: credit_ledger credit_ledger_generation_id_generations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger
    ADD CONSTRAINT credit_ledger_generation_id_generations_id_fk FOREIGN KEY (generation_id) REFERENCES public.generations(id) ON DELETE SET NULL;


--
-- Name: credit_ledger credit_ledger_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger
    ADD CONSTRAINT credit_ledger_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: credit_ledger credit_ledger_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_ledger
    ADD CONSTRAINT credit_ledger_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: generations generations_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generations
    ADD CONSTRAINT generations_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: generations generations_shot_id_shots_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generations
    ADD CONSTRAINT generations_shot_id_shots_id_fk FOREIGN KEY (shot_id) REFERENCES public.shots(id) ON DELETE CASCADE;


--
-- Name: generations generations_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generations
    ADD CONSTRAINT generations_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: jobs jobs_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: jobs jobs_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: notebooks notebooks_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebooks
    ADD CONSTRAINT notebooks_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: oauth_access_token oauth_access_token_client_id_oauth_client_client_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_client_id_oauth_client_client_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_client(client_id);


--
-- Name: oauth_access_token oauth_access_token_refresh_id_oauth_refresh_token_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_refresh_id_oauth_refresh_token_id_fk FOREIGN KEY (refresh_id) REFERENCES public.oauth_refresh_token(id);


--
-- Name: oauth_access_token oauth_access_token_session_id_session_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_session_id_session_id_fk FOREIGN KEY (session_id) REFERENCES public.session(id) ON DELETE SET NULL;


--
-- Name: oauth_access_token oauth_access_token_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_access_token
    ADD CONSTRAINT oauth_access_token_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: oauth_client_resource oauth_client_resource_client_id_oauth_client_client_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client_resource
    ADD CONSTRAINT oauth_client_resource_client_id_oauth_client_client_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_client(client_id) ON DELETE CASCADE;


--
-- Name: oauth_client_resource oauth_client_resource_resource_id_oauth_resource_identifier_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client_resource
    ADD CONSTRAINT oauth_client_resource_resource_id_oauth_resource_identifier_fk FOREIGN KEY (resource_id) REFERENCES public.oauth_resource(identifier) ON DELETE CASCADE;


--
-- Name: oauth_client oauth_client_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_client
    ADD CONSTRAINT oauth_client_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: oauth_consent oauth_consent_client_id_oauth_client_client_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_consent
    ADD CONSTRAINT oauth_consent_client_id_oauth_client_client_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_client(client_id);


--
-- Name: oauth_consent oauth_consent_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_consent
    ADD CONSTRAINT oauth_consent_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: oauth_refresh_token oauth_refresh_token_client_id_oauth_client_client_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_token
    ADD CONSTRAINT oauth_refresh_token_client_id_oauth_client_client_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_client(client_id);


--
-- Name: oauth_refresh_token oauth_refresh_token_session_id_session_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_token
    ADD CONSTRAINT oauth_refresh_token_session_id_session_id_fk FOREIGN KEY (session_id) REFERENCES public.session(id) ON DELETE SET NULL;


--
-- Name: oauth_refresh_token oauth_refresh_token_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_token
    ADD CONSTRAINT oauth_refresh_token_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: onboarding_responses onboarding_responses_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_responses
    ADD CONSTRAINT onboarding_responses_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: pending_file_deletions pending_file_deletions_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_file_deletions
    ADD CONSTRAINT pending_file_deletions_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: projects projects_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: session session_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: shots shots_brief_id_briefs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shots
    ADD CONSTRAINT shots_brief_id_briefs_id_fk FOREIGN KEY (brief_id) REFERENCES public.briefs(id) ON DELETE CASCADE;


--
-- Name: shots shots_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shots
    ADD CONSTRAINT shots_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: studio_account_deletion_requests studio_account_deletion_requests_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_requests
    ADD CONSTRAINT studio_account_deletion_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_account_deletion_retained_records studio_account_deletion_retained_records_category_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_account_deletion_retained_records
    ADD CONSTRAINT studio_account_deletion_retained_records_category_fkey FOREIGN KEY (category) REFERENCES public.studio_retention_categories(category);


--
-- Name: studio_admin_access_adjustments studio_admin_access_adjustments_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_access_adjustments
    ADD CONSTRAINT studio_admin_access_adjustments_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public."user"(id);


--
-- Name: studio_admin_access_adjustments studio_admin_access_adjustments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_access_adjustments
    ADD CONSTRAINT studio_admin_access_adjustments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_admin_memberships studio_admin_memberships_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_memberships
    ADD CONSTRAINT studio_admin_memberships_added_by_fkey FOREIGN KEY (added_by) REFERENCES public."user"(id);


--
-- Name: studio_admin_memberships studio_admin_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_memberships
    ADD CONSTRAINT studio_admin_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_admin_model_overrides studio_admin_model_overrides_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_model_overrides
    ADD CONSTRAINT studio_admin_model_overrides_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public."user"(id);


--
-- Name: studio_admin_reward_snapshots studio_admin_reward_snapshots_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_reward_snapshots
    ADD CONSTRAINT studio_admin_reward_snapshots_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.studio_billing_tickets(id);


--
-- Name: studio_admin_settings studio_admin_settings_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_admin_settings
    ADD CONSTRAINT studio_admin_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public."user"(id);


--
-- Name: studio_assets studio_assets_run_id_studio_node_runs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_run_id_studio_node_runs_id_fk FOREIGN KEY (run_id) REFERENCES public.studio_node_runs(id) ON DELETE SET NULL;


--
-- Name: studio_assets studio_assets_uploaded_via_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_uploaded_via_workflow_id_studio_workflows_id_fk FOREIGN KEY (uploaded_via_workflow_id) REFERENCES public.studio_workflows(id) ON DELETE SET NULL;


--
-- Name: studio_assets studio_assets_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_assets studio_assets_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_assets
    ADD CONSTRAINT studio_assets_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_billing_auxiliary_operations studio_billing_auxiliary_operations_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_auxiliary_operations
    ADD CONSTRAINT studio_billing_auxiliary_operations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_checkout_intents studio_billing_checkout_intents_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_checkout_intents
    ADD CONSTRAINT studio_billing_checkout_intents_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_customers studio_billing_customers_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_customers
    ADD CONSTRAINT studio_billing_customers_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_ledger studio_billing_ledger_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_ledger
    ADD CONSTRAINT studio_billing_ledger_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_lots studio_billing_lots_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_lots
    ADD CONSTRAINT studio_billing_lots_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_quotes studio_billing_quotes_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_quotes
    ADD CONSTRAINT studio_billing_quotes_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_recovery_attempts studio_billing_recovery_attempts_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_recovery_attempts
    ADD CONSTRAINT studio_billing_recovery_attempts_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_billing_tickets studio_billing_tickets_quote_id_studio_billing_quotes_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_tickets
    ADD CONSTRAINT studio_billing_tickets_quote_id_studio_billing_quotes_id_fk FOREIGN KEY (quote_id) REFERENCES public.studio_billing_quotes(id);


--
-- Name: studio_billing_tickets studio_billing_tickets_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_billing_tickets
    ADD CONSTRAINT studio_billing_tickets_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_compose_object_attempts studio_compose_object_attempts_run_id_studio_node_runs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_compose_object_attempts
    ADD CONSTRAINT studio_compose_object_attempts_run_id_studio_node_runs_id_fk FOREIGN KEY (run_id) REFERENCES public.studio_node_runs(id) ON DELETE SET NULL;


--
-- Name: studio_creator_balances studio_creator_balances_creator_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_balances
    ADD CONSTRAINT studio_creator_balances_creator_id_user_id_fk FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_creator_cash_ledger studio_creator_cash_ledger_creator_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_cash_ledger
    ADD CONSTRAINT studio_creator_cash_ledger_creator_id_user_id_fk FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_creator_earnings_ledger studio_creator_earnings_ledger_creator_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_earnings_ledger
    ADD CONSTRAINT studio_creator_earnings_ledger_creator_id_user_id_fk FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_creator_payout_adjustment_backing studio_creator_payout_adjustment__payout_id_root_payout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_backing
    ADD CONSTRAINT studio_creator_payout_adjustment__payout_id_root_payout_id_fkey FOREIGN KEY (payout_id, root_payout_id) REFERENCES public.studio_creator_payout_adjustment_legs(payout_id, root_payout_id);


--
-- Name: studio_creator_payout_adjustment_backing studio_creator_payout_adjustment__root_payout_id_reward_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_backing
    ADD CONSTRAINT studio_creator_payout_adjustment__root_payout_id_reward_id_fkey FOREIGN KEY (root_payout_id, reward_id) REFERENCES public.studio_creator_payout_allocations(payout_id, reward_id);


--
-- Name: studio_creator_payout_adjustment_backing studio_creator_payout_adjustment_backing_reward_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_backing
    ADD CONSTRAINT studio_creator_payout_adjustment_backing_reward_id_fkey FOREIGN KEY (reward_id) REFERENCES public.studio_creator_usage_rewards(id);


--
-- Name: studio_creator_payout_adjustment_legs studio_creator_payout_adjustment_legs_payout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_legs
    ADD CONSTRAINT studio_creator_payout_adjustment_legs_payout_id_fkey FOREIGN KEY (payout_id) REFERENCES public.studio_creator_payouts(id);


--
-- Name: studio_creator_payout_adjustment_legs studio_creator_payout_adjustment_legs_root_payout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_adjustment_legs
    ADD CONSTRAINT studio_creator_payout_adjustment_legs_root_payout_id_fkey FOREIGN KEY (root_payout_id) REFERENCES public.studio_creator_payouts(id);


--
-- Name: studio_creator_payout_allocations studio_creator_payout_allocations_reward_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_allocations
    ADD CONSTRAINT studio_creator_payout_allocations_reward_id_fkey FOREIGN KEY (reward_id) REFERENCES public.studio_creator_usage_rewards(id);


--
-- Name: studio_creator_payout_refund_diagnostics studio_creator_payout_refund_diagnostics_reward_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_refund_diagnostics
    ADD CONSTRAINT studio_creator_payout_refund_diagnostics_reward_id_fkey FOREIGN KEY (reward_id) REFERENCES public.studio_creator_usage_rewards(id);


--
-- Name: studio_creator_payout_settlement_events studio_creator_payout_settlement_events_creator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_events
    ADD CONSTRAINT studio_creator_payout_settlement_events_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_creator_payout_settlement_events studio_creator_payout_settlement_events_payout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_events
    ADD CONSTRAINT studio_creator_payout_settlement_events_payout_id_fkey FOREIGN KEY (payout_id) REFERENCES public.studio_creator_payouts(id);


--
-- Name: studio_creator_payout_settlement_events studio_creator_payout_settlement_events_reverses_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_events
    ADD CONSTRAINT studio_creator_payout_settlement_events_reverses_event_id_fkey FOREIGN KEY (reverses_event_id) REFERENCES public.studio_creator_payout_settlement_events(id);


--
-- Name: studio_creator_payout_settlement_legs studio_creator_payout_settlement_legs_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_legs
    ADD CONSTRAINT studio_creator_payout_settlement_legs_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.studio_creator_payout_settlement_events(id);


--
-- Name: studio_creator_payout_settlement_legs studio_creator_payout_settlement_legs_root_payout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payout_settlement_legs
    ADD CONSTRAINT studio_creator_payout_settlement_legs_root_payout_id_fkey FOREIGN KEY (root_payout_id) REFERENCES public.studio_creator_payouts(id);


--
-- Name: studio_creator_payouts studio_creator_payouts_creator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_payouts
    ADD CONSTRAINT studio_creator_payouts_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_creator_usage_rewards studio_creator_usage_rewards_creator_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_creator_usage_rewards
    ADD CONSTRAINT studio_creator_usage_rewards_creator_id_user_id_fk FOREIGN KEY (creator_id) REFERENCES public."user"(id);


--
-- Name: studio_generation_limits studio_generation_limits_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_generation_limits
    ADD CONSTRAINT studio_generation_limits_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_marketplace_publications studio_marketplace_publications_workflow_id_studio_workflows_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_marketplace_publications
    ADD CONSTRAINT studio_marketplace_publications_workflow_id_studio_workflows_id FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_money_entitlements studio_money_entitlements_buyer_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_entitlements
    ADD CONSTRAINT studio_money_entitlements_buyer_id_user_id_fk FOREIGN KEY (buyer_id) REFERENCES public."user"(id);


--
-- Name: studio_money_orders studio_money_orders_buyer_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_orders
    ADD CONSTRAINT studio_money_orders_buyer_id_user_id_fk FOREIGN KEY (buyer_id) REFERENCES public."user"(id);


--
-- Name: studio_money_orders studio_money_orders_seller_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_money_orders
    ADD CONSTRAINT studio_money_orders_seller_id_user_id_fk FOREIGN KEY (seller_id) REFERENCES public."user"(id);


--
-- Name: studio_node_runs studio_node_runs_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_node_runs
    ADD CONSTRAINT studio_node_runs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_node_runs studio_node_runs_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_node_runs
    ADD CONSTRAINT studio_node_runs_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_onboarding_surveys studio_onboarding_surveys_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_onboarding_surveys
    ADD CONSTRAINT studio_onboarding_surveys_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_plan_change_requests studio_plan_change_requests_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_change_requests
    ADD CONSTRAINT studio_plan_change_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_plan_current_bindings studio_plan_current_bindings_plan_change_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_current_bindings
    ADD CONSTRAINT studio_plan_current_bindings_plan_change_request_id_fkey FOREIGN KEY (plan_change_request_id) REFERENCES public.studio_plan_change_requests(id);


--
-- Name: studio_plan_current_bindings studio_plan_current_bindings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_current_bindings
    ADD CONSTRAINT studio_plan_current_bindings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_plan_sale_credit_periods studio_plan_sale_credit_periods_stripe_subscription_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_credit_periods
    ADD CONSTRAINT studio_plan_sale_credit_periods_stripe_subscription_id_fkey FOREIGN KEY (stripe_subscription_id) REFERENCES public.studio_plan_sale_subscriptions(stripe_subscription_id);


--
-- Name: studio_plan_sale_subscriptions studio_plan_sale_subscriptions_sale_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_subscriptions
    ADD CONSTRAINT studio_plan_sale_subscriptions_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES public.studio_plan_sales(id);


--
-- Name: studio_plan_sale_subscriptions studio_plan_sale_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_plan_sale_subscriptions
    ADD CONSTRAINT studio_plan_sale_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: studio_reports studio_reports_reporter_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_reports
    ADD CONSTRAINT studio_reports_reporter_user_id_user_id_fk FOREIGN KEY (reporter_user_id) REFERENCES public."user"(id) ON DELETE SET NULL;


--
-- Name: studio_reports studio_reports_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_reports
    ADD CONSTRAINT studio_reports_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_user_suspensions studio_user_suspensions_suspended_by_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_user_suspensions
    ADD CONSTRAINT studio_user_suspensions_suspended_by_user_id_fk FOREIGN KEY (suspended_by) REFERENCES public."user"(id) ON DELETE SET NULL;


--
-- Name: studio_user_suspensions studio_user_suspensions_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_user_suspensions
    ADD CONSTRAINT studio_user_suspensions_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_value_account_zones studio_value_account_zones_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_account_zones
    ADD CONSTRAINT studio_value_account_zones_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_value_periods studio_value_periods_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_periods
    ADD CONSTRAINT studio_value_periods_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_value_storage_deletions studio_value_storage_deletions_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_storage_deletions
    ADD CONSTRAINT studio_value_storage_deletions_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_value_ticket_allowances studio_value_ticket_allowances_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_ticket_allowances
    ADD CONSTRAINT studio_value_ticket_allowances_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.studio_billing_tickets(id) ON DELETE CASCADE;


--
-- Name: studio_value_ticket_allowances studio_value_ticket_allowances_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_value_ticket_allowances
    ADD CONSTRAINT studio_value_ticket_allowances_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_acquire_attempts studio_ved_font_acquire_attempts_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_acquire_attempts
    ADD CONSTRAINT studio_ved_font_acquire_attempts_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_contents studio_ved_font_contents_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_contents
    ADD CONSTRAINT studio_ved_font_contents_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_job_pins studio_ved_font_job_pins_content_id_studio_ved_font_contents_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_job_pins
    ADD CONSTRAINT studio_ved_font_job_pins_content_id_studio_ved_font_contents_id FOREIGN KEY (content_id) REFERENCES public.studio_ved_font_contents(id) ON DELETE RESTRICT;


--
-- Name: studio_ved_font_job_pins studio_ved_font_job_pins_job_id_studio_ved_render_jobs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_job_pins
    ADD CONSTRAINT studio_ved_font_job_pins_job_id_studio_ved_render_jobs_id_fk FOREIGN KEY (job_id) REFERENCES public.studio_ved_render_jobs(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_publication_pins studio_ved_font_publication_pins_content_id_studio_ved_font_con; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_publication_pins
    ADD CONSTRAINT studio_ved_font_publication_pins_content_id_studio_ved_font_con FOREIGN KEY (content_id) REFERENCES public.studio_ved_font_contents(id) ON DELETE RESTRICT;


--
-- Name: studio_ved_font_publication_pins studio_ved_font_publication_pins_publication_id_studio_marketpl; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_publication_pins
    ADD CONSTRAINT studio_ved_font_publication_pins_publication_id_studio_marketpl FOREIGN KEY (publication_id) REFERENCES public.studio_marketplace_publications(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_refs studio_ved_font_refs_content_id_studio_ved_font_contents_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_refs
    ADD CONSTRAINT studio_ved_font_refs_content_id_studio_ved_font_contents_id_fk FOREIGN KEY (content_id) REFERENCES public.studio_ved_font_contents(id) ON DELETE RESTRICT;


--
-- Name: studio_ved_font_refs studio_ved_font_refs_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_refs
    ADD CONSTRAINT studio_ved_font_refs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_ved_font_refs studio_ved_font_refs_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_font_refs
    ADD CONSTRAINT studio_ved_font_refs_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_ved_object_attempts studio_ved_object_attempts_job_id_studio_ved_render_jobs_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_object_attempts
    ADD CONSTRAINT studio_ved_object_attempts_job_id_studio_ved_render_jobs_id_fk FOREIGN KEY (job_id) REFERENCES public.studio_ved_render_jobs(id) ON DELETE SET NULL;


--
-- Name: studio_ved_render_jobs studio_ved_render_jobs_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_render_jobs
    ADD CONSTRAINT studio_ved_render_jobs_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_ved_render_jobs studio_ved_render_jobs_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_ved_render_jobs
    ADD CONSTRAINT studio_ved_render_jobs_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_video_edit_projects studio_video_edit_projects_owner_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_video_edit_projects
    ADD CONSTRAINT studio_video_edit_projects_owner_id_user_id_fk FOREIGN KEY (owner_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: studio_video_edit_projects studio_video_edit_projects_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_video_edit_projects
    ADD CONSTRAINT studio_video_edit_projects_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_workflow_purchases studio_workflow_purchases_buyer_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_purchases
    ADD CONSTRAINT studio_workflow_purchases_buyer_id_user_id_fk FOREIGN KEY (buyer_id) REFERENCES public."user"(id);


--
-- Name: studio_workflow_purchases studio_workflow_purchases_seller_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_purchases
    ADD CONSTRAINT studio_workflow_purchases_seller_id_user_id_fk FOREIGN KEY (seller_id) REFERENCES public."user"(id);


--
-- Name: studio_workflow_views studio_workflow_views_workflow_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflow_views
    ADD CONSTRAINT studio_workflow_views_workflow_id_studio_workflows_id_fk FOREIGN KEY (workflow_id) REFERENCES public.studio_workflows(id) ON DELETE CASCADE;


--
-- Name: studio_workflows studio_workflows_copied_from_id_studio_workflows_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflows
    ADD CONSTRAINT studio_workflows_copied_from_id_studio_workflows_id_fk FOREIGN KEY (copied_from_id) REFERENCES public.studio_workflows(id) ON DELETE SET NULL;


--
-- Name: studio_workflows studio_workflows_owner_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_workflows
    ADD CONSTRAINT studio_workflows_owner_id_user_id_fk FOREIGN KEY (owner_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: workflow_generations workflow_generations_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_generations
    ADD CONSTRAINT workflow_generations_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: workflow_generations workflow_generations_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_generations
    ADD CONSTRAINT workflow_generations_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: workflow_scenes workflow_scenes_story_id_workflow_stories_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_scenes
    ADD CONSTRAINT workflow_scenes_story_id_workflow_stories_id_fk FOREIGN KEY (story_id) REFERENCES public.workflow_stories(id) ON DELETE CASCADE;


--
-- Name: workflow_stories workflow_stories_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_stories
    ADD CONSTRAINT workflow_stories_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: workflow_stories workflow_stories_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_stories
    ADD CONSTRAINT workflow_stories_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict wyywo0HTN9GNIVAWvHgQjcAHil53gjmiSpwrQgBT00B5eS4nZTHF7A9KYfYWMcz


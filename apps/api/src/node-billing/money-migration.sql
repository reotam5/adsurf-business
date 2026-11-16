-- Real-money workflow checkout (studio_money_*). Additive only; never touches legacy or
-- studio_billing_* tables. User requirement 2026-11-04 18:30 (phonemsg-01M6MN7MN3JKJM542MB8DRK047):
-- workflow purchases use real money; generation credits are unchanged.
-- Matches node-billing/money-marketplace.ts column usage exactly.

-- Schema compatibility guard (lead 2026-11-04): IF NOT EXISTS alone cannot upgrade a
-- legacy/incompatible studio_money_* shape. If any money table exists but does not match
-- this migration's contract, FAIL LOUDLY instead of silently "succeeding" - this protects
-- audit fixtures (e.g. media_fullworkflow_qualification) from silent no-op applies. The
-- runtime probe (money-stripe.ts isMoneySchemaReady/moneySchemaStatus) independently
-- fail-closes reads/writes on absent or incompatible shapes; nothing migrates DEV
-- automatically.
DO $$
DECLARE
  missing_cols text;
  missing_cons text;
BEGIN
  -- Fresh apply (no money tables at all) proceeds; anything partial/legacy must match the
  -- FULL contract in money-schema-contract.ts (36 columns + uniqueness/PK invariants).
  IF to_regclass('public.studio_money_orders') IS NULL
     AND to_regclass('public.studio_money_payment_events') IS NULL
     AND to_regclass('public.studio_money_entitlements') IS NULL THEN
    RETURN;
  END IF;
  WITH req(t, c, ty) AS (VALUES
    ('studio_money_orders','id','uuid'),
    ('studio_money_orders','buyer_id','text'),
    ('studio_money_orders','workflow_id','uuid'),
    ('studio_money_orders','seller_id','text'),
    ('studio_money_orders','workflow_version','integer'),
    ('studio_money_orders','workflow_title_snapshot','text'),
    ('studio_money_orders','seller_reference_snapshot','text'),
    ('studio_money_orders','price_basis_version','text'),
    ('studio_money_orders','price_minor','integer'),
    ('studio_money_orders','currency','text'),
    ('studio_money_orders','currency_exponent','integer'),
    ('studio_money_orders','idempotency_key','text'),
    ('studio_money_orders','status','text'),
    ('studio_money_orders','provider_payment_id','text'),
    ('studio_money_orders','provider_checkout_session_id','text'),
    ('studio_money_orders','expires_at','timestamp with time zone'),
    ('studio_money_orders','created_at','timestamp with time zone'),
    ('studio_money_orders','updated_at','timestamp with time zone'),
    ('studio_money_payment_events','provider_event_id','text'),
    ('studio_money_payment_events','order_id','uuid'),
    ('studio_money_payment_events','event_type','text'),
    ('studio_money_payment_events','signature_verified','boolean'),
    ('studio_money_payment_events','payload_sha256','text'),
    ('studio_money_payment_events','amount_minor','integer'),
    ('studio_money_payment_events','currency','text'),
    ('studio_money_payment_events','currency_exponent','integer'),
    ('studio_money_payment_events','provider_payment_id','text'),
    ('studio_money_payment_events','reconciliation_reason','text'),
    ('studio_money_payment_events','processed_at','timestamp with time zone'),
    ('studio_money_payment_events','created_at','timestamp with time zone'),
    ('studio_money_entitlements','id','uuid'),
    ('studio_money_entitlements','buyer_id','text'),
    ('studio_money_entitlements','workflow_id','uuid'),
    ('studio_money_entitlements','order_id','uuid'),
    ('studio_money_entitlements','workflow_version','integer'),
    ('studio_money_entitlements','created_at','timestamp with time zone')
  )
  SELECT string_agg(r.t || '.' || r.c || ':' || r.ty, ', ') INTO missing_cols
  FROM req r
  LEFT JOIN information_schema.columns g
    ON g.table_schema = 'public' AND g.table_name = r.t AND g.column_name = r.c AND g.data_type = r.ty
  WHERE g.column_name IS NULL;
  IF missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'studio_money_* schema incompatible (missing/mistyped columns: %). Refusing to apply money-migration.sql; IF NOT EXISTS cannot reconcile legacy shapes. Resolve explicitly - audit fixtures must not be mutated.', missing_cols;
  END IF;
  WITH req(t, cols) AS (VALUES
    ('studio_money_orders','{id}'::text[]),
    ('studio_money_orders','{buyer_id,idempotency_key}'::text[]),
    ('studio_money_orders','{provider_checkout_session_id}'::text[]),
    ('studio_money_payment_events','{provider_event_id}'::text[]),
    ('studio_money_entitlements','{id}'::text[]),
    ('studio_money_entitlements','{buyer_id,workflow_id}'::text[])
  )
  SELECT string_agg(r.t || '(' || array_to_string(r.cols, ',') || ')', '; ') INTO missing_cons
  FROM req r
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = rel.relnamespace
    WHERE ns.nspname = 'public' AND rel.relname = r.t AND con.contype IN ('u','p')
      AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
           WHERE a.attrelid = rel.oid AND a.attnum = ANY(con.conkey)) = r.cols
  );
  IF missing_cons IS NOT NULL THEN
    RAISE EXCEPTION 'studio_money_* schema incompatible (missing uniqueness/PK: %). Refusing to apply money-migration.sql; IF NOT EXISTS cannot reconcile legacy shapes. Resolve explicitly - audit fixtures must not be mutated.', missing_cons;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS studio_money_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id text NOT NULL REFERENCES "user"(id),
  workflow_id uuid NOT NULL, -- logical ref to studio_workflows (backend-owned; no FK coupling)
  seller_id text NOT NULL REFERENCES "user"(id),
  workflow_version integer NOT NULL,
  workflow_title_snapshot text NOT NULL,
  seller_reference_snapshot text NOT NULL,
  price_basis_version text NOT NULL, -- pricing-unit marker (e.g. jpy_unit:v1); policy-gated
  price_minor integer NOT NULL,      -- minor units (JPY: yen, exponent 0)
  currency text NOT NULL,
  currency_exponent integer NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending', -- pending|expired|paid|paid_reconcile|refunded|disputed
  provider_payment_id text,
  provider_checkout_session_id text UNIQUE, -- Stripe session binding (owned, set at session create)
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS studio_money_orders_workflow_idx ON studio_money_orders (workflow_id);
CREATE INDEX IF NOT EXISTS studio_money_orders_seller_idx ON studio_money_orders (seller_id);

CREATE TABLE IF NOT EXISTS studio_money_payment_events (
  provider_event_id text PRIMARY KEY,
  order_id uuid,
  event_type text NOT NULL, -- paid|refunded|disputed
  signature_verified boolean NOT NULL,
  payload_sha256 text NOT NULL,
  amount_minor integer NOT NULL,
  currency text NOT NULL,
  currency_exponent integer NOT NULL,
  provider_payment_id text NOT NULL,
  reconciliation_reason text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS studio_money_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id text NOT NULL REFERENCES "user"(id),
  workflow_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES studio_money_orders(id),
  workflow_version integer NOT NULL, -- purchased version snapshot
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, workflow_id) -- one entitlement per buyer per workflow; never a double grant
);
CREATE INDEX IF NOT EXISTS studio_money_entitlements_workflow_idx ON studio_money_entitlements (workflow_id);

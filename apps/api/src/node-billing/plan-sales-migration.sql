-- USD plan revisions are separate from historical JPY offers and subscription bindings.
-- No seed/publish is automatic: unfinished credit/comparison decisions stay drafts.
CREATE TABLE IF NOT EXISTS studio_plan_sales (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),plan_key text NOT NULL CHECK(plan_key IN ('plan_intro','plan_mid','plan_pro')),
 version integer NOT NULL CHECK(version>0),status text NOT NULL CHECK(status IN ('draft','publishing','published','archived')),
 terms jsonb NOT NULL,monthly_stripe_price_id text,annual_stripe_price_id text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),published_at timestamptz,
 UNIQUE(plan_key,version)
);
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_sales_one_draft ON studio_plan_sales(plan_key) WHERE status='draft';
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_sales_one_published ON studio_plan_sales(plan_key) WHERE status='published';
CREATE UNIQUE INDEX IF NOT EXISTS studio_plan_sales_one_publishing ON studio_plan_sales(plan_key) WHERE status='publishing';
CREATE TABLE IF NOT EXISTS studio_plan_sale_subscriptions (
 stripe_subscription_id text PRIMARY KEY,user_id text NOT NULL REFERENCES "user"(id),plan_key text NOT NULL,
 sale_id uuid NOT NULL REFERENCES studio_plan_sales(id),currency text NOT NULL,amount_minor integer NOT NULL CHECK(amount_minor>0),
 billing_interval text NOT NULL CHECK(billing_interval IN ('month','year')),stripe_price_id text NOT NULL,
 monthly_credits integer NOT NULL CHECK(monthly_credits>0),credit_anchor timestamptz NOT NULL,paid_through timestamptz NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),CHECK(paid_through>credit_anchor)
);
CREATE TABLE IF NOT EXISTS studio_plan_sale_credit_periods (
 stripe_subscription_id text NOT NULL REFERENCES studio_plan_sale_subscriptions(stripe_subscription_id),
 start_at timestamptz NOT NULL,end_at timestamptz NOT NULL,ledger_key text NOT NULL UNIQUE,
 PRIMARY KEY(stripe_subscription_id,start_at),CHECK(end_at>start_at)
);

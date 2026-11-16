-- DCA cash-price migration (2026-11-05): seller-set cash price for workflow sales.
-- Owner requirement 2026-11-04 18:30 (phonemsg-01M6MN7MN3JKJM542MB8DRK047): workflow
-- purchases use real money, not credits. PRD 5.3: the seller chooses free or paid and
-- sets the price; 80% creator / 20% operator, paid in cash.
--
-- Additive only; never touches legacy tables, never converts price_credits to cash and
-- never labels a paid workflow free. NULL = the workflow has no cash price (legacy rows
-- keep their honest "cash price not set" state; checkout fails closed on NULL).
-- FILE ONLY: applied by the lead through the reviewed migration process, never at runtime.

ALTER TABLE studio_workflows ADD COLUMN IF NOT EXISTS price_jpy integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = rel.relnamespace
    WHERE ns.nspname = 'public' AND rel.relname = 'studio_workflows'
      AND con.conname = 'studio_workflows_price_jpy_check'
  ) THEN
    ALTER TABLE studio_workflows
      ADD CONSTRAINT studio_workflows_price_jpy_check
      CHECK (price_jpy IS NULL OR (price_jpy >= 0 AND price_jpy <= 1000000));
  END IF;
END $$;

COMMENT ON COLUMN studio_workflows.price_jpy IS
  'Cash sale price in JPY (exponent 0). NULL = not cash-priced; 0 = explicitly free; >0 = paid. Never converted from price_credits.';

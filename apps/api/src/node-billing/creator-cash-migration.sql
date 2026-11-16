-- DCA creator cash accrual (2026-11-05): the creator's 80% cash share of workflow sales.
-- Owner-settled facts (PRD 5.3/6.5, do-not-reask): creator 80% / operator 20%, paid in CASH,
-- managed SEPARATELY from credit balances. This ledger never borrows the credit-era
-- studio_creator_balances (tenths of legacy credit sales) and never converts credits.
-- Exact tenths of a yen (gross*8 / gross*2): NO rounding decision is made here - payout
-- rounding/minimum/schedule stay unset and payouts stay disabled on staging.
-- Additive FILE ONLY: applied through the reviewed migration process, never at runtime.

CREATE TABLE IF NOT EXISTS studio_creator_cash_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id text NOT NULL REFERENCES "user"(id),
  order_id uuid NOT NULL UNIQUE REFERENCES studio_money_orders(id), -- exactly-once accrual per order
  workflow_id uuid NOT NULL,
  gross_minor integer NOT NULL,     -- full cash price (JPY: yen, exponent 0)
  creator_tenths integer NOT NULL,   -- exact 80% in tenths of a yen
  operator_tenths integer NOT NULL,  -- exact 20% in tenths of a yen
  currency text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_creator_cash_ledger_creator_idx ON studio_creator_cash_ledger (creator_id);

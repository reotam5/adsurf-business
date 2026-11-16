-- DCA refund + hold package (2026-11-05), cash-policy lane, isolated additive FILE ONLY:
-- applied through the reviewed migration process, never at runtime. Never edits any
-- existing table beyond the additive refunded_at column.
-- Owner-settled policy (user original phonemsg-01M6PWMYSKA6YQP2WF8RHRGW4G, iMessage,
-- 2026-11-05 3:18 PM): owner decides refunds in the management view; refund window is
-- 1 week; sellers cannot cash out until 2 weeks after the sale; a processed refund
-- debits the seller's balance and revokes the buyer's access.

-- Seller-balance debit marker: a refunded sale is no longer earnings, is excluded from
-- held/withdrawable/total buckets, and its row stays for audit.
ALTER TABLE studio_creator_cash_ledger
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz;

-- Durable refund intent + state machine. One full refund per order, ever (unique
-- order_id). Status values: initiated | pending_unknown | merchant_succeeded |
-- completed | failed. A row in pending_unknown means the merchant outcome is UNKNOWN
-- after a client timeout/error: replay retrieves by idempotency identity, never blindly
-- re-creates (no double refund, no blind resend).
CREATE TABLE IF NOT EXISTS studio_money_refund_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES studio_money_orders(id), -- one full refund per order, ever
  attempt_count integer NOT NULL DEFAULT 0,                          -- merchant create calls; ordinal only advances after a DEFINITIVE failure
  idempotency_key text,                                              -- stored merchant key: unknown-outcome retries reuse it verbatim
  status text NOT NULL DEFAULT 'initiated',                          -- initiated | pending_unknown | merchant_succeeded | completed | failed
  provider_refund_id text,                                           -- Stripe refund id once known
  failure_reason text,
  created_by text NOT NULL,                                          -- admin user id (owner decides refunds)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_money_refund_attempts_creator_idx ON studio_money_refund_attempts (created_by);

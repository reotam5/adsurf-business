-- Mac development only. User-authorized removal of obsolete development yen data.
-- Stripe transactions, checkout intents, event receipts, customer/Connect IDs,
-- current USD published plans, workflows and credit balances are untouched.
DO $guard$ BEGIN
 IF EXISTS (SELECT 1 FROM studio_admin_reward_snapshots s JOIN studio_billing_tickets tk ON tk.id=s.ticket_id WHERE tk.status IN ('open','pending_usage')) THEN
  RAISE EXCEPTION 'Unfinished old reward-snapshot ticket needs explicit resolution; refusing reset';
 END IF;
END $guard$;
DELETE FROM studio_creator_usage_rewards;
DELETE FROM studio_creator_cash_ledger;
DELETE FROM studio_creator_earnings_ledger;
UPDATE studio_creator_balances SET balance_tenths_jpy=0;
-- Preserve any processor-linked recovery record as an actual transaction receipt.
DELETE FROM studio_billing_recovery_attempts WHERE stripe_payment_intent_id IS NULL;
DELETE FROM studio_admin_reward_snapshots;
ALTER TABLE studio_creator_usage_rewards DROP COLUMN amount_tenths_jpy;
ALTER TABLE studio_creator_usage_rewards ADD COLUMN amount_usd_micros bigint NOT NULL;
ALTER TABLE studio_admin_reward_snapshots
 ADD COLUMN IF NOT EXISTS rate_num_usd_micros numeric(78,0),
 ADD COLUMN IF NOT EXISTS rate_den_credits numeric(78,0),
 ADD COLUMN IF NOT EXISTS rate_source text;

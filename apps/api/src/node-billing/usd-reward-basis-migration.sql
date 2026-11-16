-- CANDIDATE - NOT APPLIED. Part of the USD creator-reward source candidate.
-- DESTRUCTIVE to studio_creator_usage_rewards.amount_tenths_jpy: development-era JPY
-- accrual amounts only (owner 2026-11-14: no real customers yet; remove obsolete yen
-- logic and development records rather than build compatibility). This does NOT relabel
-- yen amounts as dollars: old rows keep no USD value; HIS's dev-record reset clears them.
-- studio_admin_reward_snapshots needs no change (bps only, currency-free).
ALTER TABLE studio_creator_usage_rewards
  DROP COLUMN amount_tenths_jpy,
  ADD COLUMN amount_usd_micros bigint NOT NULL DEFAULT 0;

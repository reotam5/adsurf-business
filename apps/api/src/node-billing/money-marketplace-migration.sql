-- Marketplace publication seam on money orders (lead's immutable published snapshot).
-- NULL on legacy/pre-seam orders; fingerprint binding makes a changed publication a
-- checkout-binding mismatch, never a silent swap. Matches studioMoneyOrders in
-- db/node-billing-schema.ts exactly; IF NOT EXISTS so it converges any environment.
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS listing_id uuid;
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS published_version integer;
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS published_fingerprint text;

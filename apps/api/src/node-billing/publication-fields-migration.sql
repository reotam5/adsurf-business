-- DCA checkout publication fields (2026-11-05), additive FILE ONLY (reviewed migration
-- process, never at runtime). Binds each money order to the lead's immutable published
-- snapshot it was taken from (getMarketplaceListing seam): listing id + published version
-- + canonical fingerprint (graph/name/priceJpy/creatorDisplayName). NULL on legacy rows.
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS listing_id uuid;
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS published_version integer;
ALTER TABLE studio_money_orders ADD COLUMN IF NOT EXISTS published_fingerprint text;

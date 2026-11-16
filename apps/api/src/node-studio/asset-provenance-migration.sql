-- Nullable/no default: historical upload rows include indistinguishable copies.
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS acquisition_kind text;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS acquisition_recorded_at timestamp;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS copied_from_asset_id uuid;
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS copied_via_workflow_id uuid;
-- Intentionally no FK: source deletion must not erase recorded copy origin.
-- Generation run/workflow links may become NULL through existing FK deletion;
-- acquisition fact stays generation, classifier/query deny reuse without links.
-- No UPDATE/backfill and no retention/owner/source/entitlement changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='studio_assets_acquisition_shape_v2' AND conrelid='studio_assets'::regclass) THEN
    ALTER TABLE studio_assets ADD CONSTRAINT studio_assets_acquisition_shape_v2 CHECK (COALESCE((
      (acquisition_kind IS NULL AND acquisition_recorded_at IS NULL AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='direct_upload' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='generation' AND source='generated' AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='workflow_copy' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NOT NULL)
    ), false)) NOT VALID;
  END IF;
END $$;

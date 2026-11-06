-- Allow explicit saved_output copies (upload-shaped, lineage to the generated source).
-- Additive: v3 keeps every v2 branch and adds saved_output. NOT VALID like v2 (no historical rescan).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='studio_assets_acquisition_shape_v3' AND conrelid='studio_assets'::regclass) THEN
    ALTER TABLE studio_assets ADD CONSTRAINT studio_assets_acquisition_shape_v3 CHECK (COALESCE((
      (acquisition_kind IS NULL AND acquisition_recorded_at IS NULL AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='direct_upload' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='generation' AND source='generated' AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NULL AND copied_via_workflow_id IS NULL)
      OR (acquisition_kind='workflow_copy' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NOT NULL)
      OR (acquisition_kind='saved_output' AND source='upload' AND run_id IS NULL AND workflow_id IS NULL AND acquisition_recorded_at IS NOT NULL AND isfinite(acquisition_recorded_at) AND copied_from_asset_id IS NOT NULL AND copied_via_workflow_id IS NULL)
    ), false)) NOT VALID;
  END IF;
END $$;
ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_acquisition_shape_v2;

ALTER TABLE episodes
  ADD COLUMN scheduled_at timestamptz,
  ADD COLUMN approved_version_id uuid REFERENCES media_versions(id) ON DELETE RESTRICT,
  ADD COLUMN cover_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT,
  ADD CONSTRAINT episode_schedule_approval CHECK (approved_version_id IS NULL OR scheduled_at IS NOT NULL);
CREATE INDEX episodes_due_publication ON episodes(scheduled_at,id)
  WHERE approved_version_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX episodes_cover ON episodes(cover_asset_id) WHERE cover_asset_id IS NOT NULL;

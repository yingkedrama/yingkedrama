ALTER TABLE dramas
  ADD COLUMN cover_source_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT,
  ADD COLUMN ranking_cover_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT,
  ADD COLUMN featured_cover_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT;

CREATE INDEX dramas_cover_source ON dramas(cover_source_asset_id) WHERE cover_source_asset_id IS NOT NULL;
CREATE INDEX dramas_ranking_cover ON dramas(ranking_cover_asset_id) WHERE ranking_cover_asset_id IS NOT NULL;
CREATE INDEX dramas_featured_cover ON dramas(featured_cover_asset_id) WHERE featured_cover_asset_id IS NOT NULL;

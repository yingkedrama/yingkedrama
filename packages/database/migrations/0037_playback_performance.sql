ALTER TABLE media_hls ADD COLUMN variant_rates integer[];
ALTER TABLE media_hls ADD CONSTRAINT media_hls_variant_rates_valid CHECK (
  variant_rates IS NULL OR (low_playlist IS NOT NULL AND array_lower(variant_rates, 1) = 1
    AND array_length(variant_rates, 1) = 4 AND array_position(variant_rates, NULL) IS NULL
    AND variant_rates[1] >= variant_rates[2] AND variant_rates[2] > 0
    AND variant_rates[3] >= variant_rates[4] AND variant_rates[4] > 0)
);
ALTER TABLE playback_sessions ADD COLUMN start_position_ms bigint NOT NULL DEFAULT 0 CHECK (start_position_ms >= 0);
ALTER TABLE playback_events ADD COLUMN performance jsonb CHECK (performance IS NULL OR jsonb_typeof(performance) = 'object');

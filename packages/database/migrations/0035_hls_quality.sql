ALTER TABLE media_hls
  ADD COLUMN low_playlist text,
  ADD COLUMN low_segment_count integer,
  ADD CONSTRAINT media_hls_low_variant CHECK (
    (low_playlist IS NULL AND low_segment_count IS NULL)
    OR (low_playlist IS NOT NULL AND octet_length(low_playlist) BETWEEN 1 AND 262144
        AND low_segment_count IS NOT NULL AND low_segment_count BETWEEN 1 AND 1000)
  );

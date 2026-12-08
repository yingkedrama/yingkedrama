ALTER TABLE media_versions
  ADD COLUMN rejection_reason text,
  ADD CONSTRAINT media_versions_rejection_reason CHECK (
    rejection_reason IS NULL OR (
      status = 'revoked' AND char_length(btrim(rejection_reason)) BETWEEN 1 AND 1000
    )
  );

ALTER TABLE dramas ADD COLUMN playback_revoked_at timestamptz;

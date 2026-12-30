ALTER TABLE episodes
  ADD COLUMN trial_seconds integer NOT NULL DEFAULT 0 CHECK (trial_seconds BETWEEN 0 AND 300),
  ADD COLUMN trial_retry_at timestamptz,
  ADD COLUMN trial_attempt uuid;
CREATE INDEX episodes_trial_work ON episodes (trial_retry_at NULLS FIRST,id)
  WHERE trial_seconds>0 AND access_policy='paid' AND status='published' AND deleted_at IS NULL;

-- Only complete, independently encrypted renditions are eligible for playback.
CREATE TABLE episode_trial_clips (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES media_versions(id) ON DELETE RESTRICT,
  seconds integer NOT NULL CHECK (seconds BETWEEN 1 AND 300),
  bucket text NOT NULL,
  object_key text NOT NULL,
  playlist text NOT NULL CHECK (octet_length(playlist) BETWEEN 1 AND 262144),
  wrapped_key jsonb NOT NULL,
  UNIQUE (version_id,seconds)
);
ALTER TABLE playback_sessions ADD COLUMN trial_id uuid REFERENCES episode_trial_clips(id) ON DELETE RESTRICT;

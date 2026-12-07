ALTER TABLE episodes
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_episode_id uuid GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NOT NULL THEN id END
  ) STORED,
  ADD CONSTRAINT episodes_deleted_offline CHECK (deleted_at IS NULL OR status = 'offline'),
  DROP CONSTRAINT episodes_drama_id_episode_no_key,
  ADD CONSTRAINT episodes_drama_id_episode_no_key
    UNIQUE NULLS NOT DISTINCT (drama_id, episode_no, deleted_episode_id)
    DEFERRABLE INITIALLY IMMEDIATE;

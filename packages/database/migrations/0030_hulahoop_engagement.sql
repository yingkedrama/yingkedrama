CREATE TABLE rainbow_circle_balances (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0)
);

CREATE TABLE daily_checkins (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reward_date date NOT NULL,
  cycle_day smallint NOT NULL CHECK (cycle_day BETWEEN 1 AND 8),
  reward smallint NOT NULL CHECK (reward = (ARRAY[2,3,5,5,7,8,10,10])[cycle_day]),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,reward_date)
);

ALTER TABLE dramas ADD COLUMN cp_name varchar(80)
  CHECK (cp_name IS NULL OR char_length(btrim(cp_name)) > 0);
ALTER TABLE dramas ADD COLUMN cp_cover_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT
  CHECK (cp_cover_asset_id IS NULL OR cp_name IS NOT NULL);
CREATE INDEX dramas_cp_cover ON dramas(cp_cover_asset_id) WHERE cp_cover_asset_id IS NOT NULL;

CREATE INDEX playback_events_ranking_starts ON playback_events(received_at,drama_id,playback_session_id)
  WHERE event_type='start';
CREATE INDEX discussion_posts_ranking_comments ON discussion_posts(created_at,episode_id)
  WHERE hidden_at IS NULL AND episode_id IS NOT NULL;

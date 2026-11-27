ALTER TABLE operation_assets ADD COLUMN name varchar(200) NOT NULL DEFAULT '素材';
ALTER TABLE upload_sessions ADD COLUMN original_name varchar(200) NOT NULL DEFAULT 'upload';
ALTER TABLE upload_sessions ADD COLUMN mime_type varchar(100) NOT NULL DEFAULT 'application/octet-stream';
ALTER TABLE upload_sessions ADD COLUMN episode_id uuid REFERENCES episodes(id) ON DELETE RESTRICT;
ALTER TABLE episodes ADD COLUMN pending_media_asset_id uuid REFERENCES media_assets(id) ON DELETE RESTRICT;
CREATE INDEX episodes_pending_asset ON episodes(pending_media_asset_id);
CREATE INDEX upload_sessions_episode ON upload_sessions(episode_id);
CREATE TABLE idempotency_records (
  actor varchar(128) NOT NULL,
  scope varchar(180) NOT NULL,
  key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor, scope, key)
);
CREATE INDEX idempotency_records_created ON idempotency_records(created_at);
CREATE TABLE user_devices (
  token_hash char(64) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_devices_user ON user_devices(user_id);
CREATE INDEX user_devices_expiry ON user_devices(expires_at);
CREATE TABLE playback_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  episode_id uuid NOT NULL REFERENCES episodes(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX playback_sessions_user ON playback_sessions(user_id,created_at DESC);
CREATE INDEX playback_sessions_expiry ON playback_sessions(expires_at);
ALTER TABLE watch_progress ADD COLUMN session_started_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX dramas_id_cursor ON dramas(id DESC);
CREATE INDEX episodes_id_cursor ON episodes(id DESC);
INSERT INTO recommendation_slots(slot_key,title,enabled) VALUES('featured','为你精选',true) ON CONFLICT DO NOTHING;

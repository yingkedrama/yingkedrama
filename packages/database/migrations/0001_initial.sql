-- Executed transactionally with search_path=app,public by scripts/migrate.mjs.
-- Changes after this migration has been applied require a new migration.

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name varchar(80),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'closed')),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(64) NOT NULL CHECK (username ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,63}$'),
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  role text NOT NULL DEFAULT 'operator' CHECK (role = 'operator'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  token_version bigint NOT NULL DEFAULT 1 CHECK (token_version > 0),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_users_username_ci ON admin_users (lower(username));

CREATE TABLE admin_user_permissions (
  admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (permission IN (
    'media:upload', 'content:write', 'content:publish', 'banner:write',
    'asset:write', 'recommendation:write', 'analytics:read'
  )),
  PRIMARY KEY (admin_user_id, permission)
);

CREATE TABLE admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type text NOT NULL CHECK (actor_type IN ('system_admin', 'operator', 'system')),
  admin_user_id uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
  request_id varchar(128) NOT NULL,
  action varchar(100) NOT NULL,
  resource_type varchar(64) NOT NULL,
  resource_id varchar(128),
  changes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(changes) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_actor_consistency CHECK (
    (actor_type = 'operator' AND admin_user_id IS NOT NULL)
    OR (actor_type IN ('system_admin', 'system') AND admin_user_id IS NULL)
  )
);
CREATE INDEX admin_audit_logs_actor_time ON admin_audit_logs(admin_user_id, created_at DESC);
CREATE INDEX admin_audit_logs_created ON admin_audit_logs(created_at DESC);

CREATE TABLE upload_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('video', 'image')),
  bucket varchar(63) NOT NULL,
  object_key text NOT NULL,
  expected_bytes bigint NOT NULL CHECK (expected_bytes > 0),
  actual_bytes bigint CHECK (actual_bytes > 0),
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'uploaded', 'verified', 'failed', 'expired')),
  multipart_upload_id text,
  created_by_actor varchar(128) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket, object_key),
  CHECK (expires_at > created_at),
  CHECK (status <> 'verified' OR actual_bytes IS NOT NULL)
);
CREATE INDEX upload_sessions_expiry ON upload_sessions(expires_at, id)
  WHERE status IN ('uploading', 'uploaded');

CREATE TABLE operation_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_session_id uuid UNIQUE REFERENCES upload_sessions(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (source IN ('upload', 'generated')),
  bucket varchar(63) NOT NULL,
  object_key text NOT NULL,
  mime_type varchar(100) NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif')),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  sha256 char(64) CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'archived')),
  created_by_actor varchar(128) NOT NULL,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket, object_key),
  CHECK ((source = 'upload' AND upload_session_id IS NOT NULL) OR source = 'generated')
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(64) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  name varchar(80) NOT NULL CHECK (length(btrim(name)) > 0),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  enabled boolean NOT NULL DEFAULT true,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dramas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(150) NOT NULL CHECK (length(btrim(title)) > 0),
  summary text NOT NULL DEFAULT '',
  cover_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT,
  category_id uuid REFERENCES categories(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'offline')),
  published_at timestamptz,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'published' OR (published_at IS NOT NULL AND cover_asset_id IS NOT NULL))
);
CREATE INDEX dramas_published ON dramas(published_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX dramas_category_published ON dramas(category_id, published_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX dramas_category ON dramas(category_id);
CREATE INDEX dramas_cover ON dramas(cover_asset_id);

CREATE TABLE media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_session_id uuid NOT NULL UNIQUE REFERENCES upload_sessions(id) ON DELETE RESTRICT,
  duration_ms bigint CHECK (duration_ms > 0),
  width integer CHECK (width > 0),
  height integer CHECK (height > 0),
  sha256 char(64) CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'validated', 'invalid', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE media_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  media_asset_id uuid NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  version_no integer NOT NULL CHECK (version_no > 0),
  template_version varchar(64) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'ready', 'failed', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (media_asset_id, version_no),
  UNIQUE (id, media_asset_id)
);

CREATE TABLE media_outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  media_version_id uuid NOT NULL REFERENCES media_versions(id) ON DELETE RESTRICT,
  profile varchar(64) NOT NULL,
  format text NOT NULL CHECK (format IN ('mp4', 'hls')),
  bucket varchar(63) NOT NULL,
  object_key text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  duration_ms bigint NOT NULL CHECK (duration_ms > 0),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  video_codec varchar(32) NOT NULL,
  audio_codec varchar(32),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (media_version_id, profile),
  UNIQUE (bucket, object_key)
);

CREATE TABLE episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  episode_no integer NOT NULL CHECK (episode_no > 0),
  title varchar(150) NOT NULL,
  media_asset_id uuid REFERENCES media_assets(id) ON DELETE RESTRICT,
  active_media_version_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'offline')),
  published_at timestamptz,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drama_id, episode_no),
  UNIQUE (id, drama_id),
  FOREIGN KEY (active_media_version_id, media_asset_id) REFERENCES media_versions(id, media_asset_id) ON DELETE RESTRICT,
  CHECK (active_media_version_id IS NULL OR media_asset_id IS NOT NULL),
  CHECK (status <> 'published' OR (published_at IS NOT NULL AND active_media_version_id IS NOT NULL))
);
CREATE INDEX episodes_media_asset ON episodes(media_asset_id);
CREATE INDEX episodes_active_version ON episodes(active_media_version_id, media_asset_id);

CREATE TABLE transcode_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  media_version_id uuid NOT NULL UNIQUE REFERENCES media_versions(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  attempt_token uuid,
  locked_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  error_code varchar(100),
  error_summary varchar(1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'running' OR (attempt_token IS NOT NULL AND locked_until IS NOT NULL))
);
CREATE INDEX transcode_jobs_pending ON transcode_jobs(next_attempt_at, id) WHERE status IN ('pending', 'queued');
CREATE INDEX transcode_jobs_leases ON transcode_jobs(locked_until, id) WHERE status = 'running';

CREATE TABLE banners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  placement varchar(64) NOT NULL,
  title varchar(150) NOT NULL,
  image_asset_id uuid NOT NULL REFERENCES operation_assets(id) ON DELETE RESTRICT,
  target_type text NOT NULL CHECK (target_type IN ('drama', 'page', 'external')),
  target_drama_id uuid REFERENCES dramas(id) ON DELETE RESTRICT,
  target_path varchar(300),
  target_url varchar(2000),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'enabled', 'disabled')),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CHECK (
    (target_type = 'drama' AND target_drama_id IS NOT NULL AND target_path IS NULL AND target_url IS NULL)
    OR (target_type = 'page' AND target_drama_id IS NULL AND target_path IS NOT NULL AND target_path LIKE '/%' AND target_url IS NULL)
    OR (target_type = 'external' AND target_drama_id IS NULL AND target_path IS NULL AND target_url IS NOT NULL AND target_url ~ '^https://')
  )
);
CREATE INDEX banners_enabled ON banners(placement, sort_order, id) WHERE status = 'enabled';
CREATE INDEX banners_image ON banners(image_asset_id);
CREATE INDEX banners_drama ON banners(target_drama_id);

CREATE TABLE recommendation_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_key varchar(64) NOT NULL UNIQUE,
  title varchar(150) NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE recommendation_items (
  slot_id uuid NOT NULL REFERENCES recommendation_slots(id) ON DELETE CASCADE,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slot_id, drama_id)
);
CREATE INDEX recommendation_items_order ON recommendation_items(slot_id, sort_order, drama_id);
CREATE INDEX recommendation_items_drama ON recommendation_items(drama_id);

CREATE TABLE favorites (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, drama_id)
);
CREATE INDEX favorites_user_time ON favorites(user_id, created_at DESC, drama_id);
CREATE INDEX favorites_drama ON favorites(drama_id);

CREATE TABLE watch_progress (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  episode_id uuid NOT NULL,
  position_ms bigint NOT NULL CHECK (position_ms >= 0),
  playback_session_id uuid NOT NULL,
  event_sequence bigint NOT NULL CHECK (event_sequence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, drama_id),
  FOREIGN KEY (episode_id, drama_id) REFERENCES episodes(id, drama_id) ON DELETE RESTRICT
);
CREATE INDEX watch_progress_recent ON watch_progress(user_id, updated_at DESC, drama_id);
CREATE INDEX watch_progress_episode ON watch_progress(episode_id, drama_id);
CREATE INDEX watch_progress_drama ON watch_progress(drama_id);

-- Append-only telemetry, intentionally no per-event business foreign keys.
CREATE TABLE playback_events (
  id uuid PRIMARY KEY,
  playback_session_id uuid NOT NULL,
  user_id uuid,
  drama_id uuid NOT NULL,
  episode_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('start', 'first_frame', 'pause', 'resume', 'buffer', 'end', 'error', 'switch')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metrics) = 'object')
);
CREATE INDEX playback_events_received ON playback_events(received_at);

CREATE TABLE cache_generations (
  domain varchar(64) NOT NULL,
  entity_key varchar(128) NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (domain, entity_key)
);
INSERT INTO cache_generations(domain, entity_key) VALUES ('home', 'default');

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type varchar(100) NOT NULL,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  aggregate_type varchar(64) NOT NULL,
  aggregate_id varchar(128) NOT NULL,
  aggregate_revision bigint NOT NULL CHECK (aggregate_revision > 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
  locked_until timestamptz,
  attempt_token uuid,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'processing' OR (locked_until IS NOT NULL AND attempt_token IS NOT NULL)),
  CHECK (status <> 'processed' OR processed_at IS NOT NULL)
);
CREATE INDEX outbox_pending ON outbox_events(next_attempt_at, id) WHERE status IN ('pending', 'failed');
CREATE INDEX outbox_leases ON outbox_events(locked_until, id) WHERE status = 'processing';

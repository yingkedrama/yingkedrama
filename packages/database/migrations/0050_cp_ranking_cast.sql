CREATE TABLE drama_cast (
  id uuid PRIMARY KEY,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE CASCADE,
  character_name varchar(80) NOT NULL CHECK (btrim(character_name) <> ''),
  actor_name varchar(80) NOT NULL CHECK (btrim(actor_name) <> ''),
  image_asset_id uuid REFERENCES operation_assets(id) ON DELETE RESTRICT,
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 29),
  UNIQUE (drama_id, id)
);
CREATE INDEX drama_cast_order ON drama_cast(drama_id,sort_order,id);
CREATE INDEX drama_cast_image ON drama_cast(image_asset_id);

ALTER TABLE dramas
  ADD COLUMN cp_enabled boolean,
  ADD COLUMN cp_first_cast_id uuid,
  ADD COLUMN cp_second_cast_id uuid,
  ADD CONSTRAINT cp_first_cast FOREIGN KEY (id,cp_first_cast_id) REFERENCES drama_cast(drama_id,id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT cp_second_cast FOREIGN KEY (id,cp_second_cast_id) REFERENCES drama_cast(drama_id,id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT cp_cast_pair CHECK (
    (cp_first_cast_id IS NULL AND cp_second_cast_id IS NULL)
    OR (cp_first_cast_id IS NOT NULL AND cp_second_cast_id IS NOT NULL AND cp_first_cast_id <> cp_second_cast_id)
  );

ALTER TABLE admin_user_permissions DROP CONSTRAINT admin_user_permissions_permission_check;
ALTER TABLE admin_user_permissions ADD CONSTRAINT admin_user_permissions_permission_check CHECK (
  permission IN (
    'media:upload', 'content:write', 'content:publish', 'banner:write', 'asset:write',
    'recommendation:write', 'analytics:read', 'commerce:write', 'orders:read', 'refunds:write',
    'users:write', 'finance:reconcile', 'community:moderate', 'support:write', 'cp:manage'
  )
);

CREATE TABLE cp_month_scores (
  month date NOT NULL CHECK (EXTRACT(DAY FROM month)=1),
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE RESTRICT,
  user_circles bigint NOT NULL DEFAULT 0 CHECK (user_circles BETWEEN 0 AND 9000000000000000),
  score bigint NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 9000000000000000),
  row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
  PRIMARY KEY (month,drama_id)
);

CREATE TABLE cp_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL,
  month date NOT NULL,
  drama_id uuid NOT NULL,
  circles integer NOT NULL CHECK (circles > 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  score_after bigint NOT NULL CHECK (score_after >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_id,client_id),
  FOREIGN KEY (month,drama_id) REFERENCES cp_month_scores(month,drama_id) ON DELETE RESTRICT
);
CREATE INDEX cp_votes_user_history ON cp_votes(user_id,created_at DESC,id DESC);
CREATE INDEX cp_votes_drama_history ON cp_votes(month,drama_id,created_at DESC,id DESC);

CREATE TABLE cp_score_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL,
  drama_id uuid NOT NULL,
  score_before bigint NOT NULL CHECK (score_before >= 0),
  score_after bigint NOT NULL CHECK (score_after >= 0),
  reason varchar(500) NOT NULL CHECK (btrim(reason)<>''),
  operator_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (month,drama_id) REFERENCES cp_month_scores(month,drama_id) ON DELETE RESTRICT
);
CREATE INDEX cp_adjustments_history ON cp_score_adjustments(month,drama_id,created_at DESC,id DESC);

CREATE TABLE cp_month_results (
  month date PRIMARY KEY CHECK (EXTRACT(DAY FROM month)=1),
  winners jsonb NOT NULL CHECK (jsonb_typeof(winners)='array' AND jsonb_array_length(winners)<=5),
  settled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

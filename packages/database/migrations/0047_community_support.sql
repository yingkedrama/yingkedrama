CREATE TABLE rainbow_circle_gifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL,
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (sender_id, client_id),
  CHECK (sender_id <> creator_id)
);
CREATE INDEX circle_gifts_history ON rainbow_circle_gifts(sender_id,created_at DESC,id DESC);
CREATE INDEX circle_gifts_guardians ON rainbow_circle_gifts(creator_id,sender_id);

CREATE TABLE drama_ratings (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE CASCADE,
  score smallint NOT NULL CHECK (score BETWEEN 1 AND 10),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,drama_id)
);
CREATE INDEX drama_rating_scores ON drama_ratings(drama_id,score);

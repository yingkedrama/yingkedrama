ALTER TABLE identity_challenges DROP CONSTRAINT identity_challenges_purpose_check;
ALTER TABLE identity_challenges ADD CHECK (
  purpose IN ('register','reset','login','bind','close','change_phone_old','change_phone_new')
);
ALTER TABLE creator_follows ADD COLUMN followed_at timestamptz;
ALTER TABLE creator_follows ALTER COLUMN followed_at SET DEFAULT now();
CREATE INDEX creator_follows_inbox ON creator_follows(creator_id, followed_at DESC, user_id DESC) WHERE followed_at IS NOT NULL;

ALTER TABLE discussion_posts ADD COLUMN reply_to uuid REFERENCES discussion_posts(id) ON DELETE SET NULL;
ALTER TABLE discussion_posts ADD CHECK (reply_to IS NULL OR (episode_id IS NOT NULL AND reply_to <> id));
CREATE INDEX discussion_posts_reply ON discussion_posts(reply_to, created_at DESC) WHERE hidden_at IS NULL;
CREATE INDEX discussion_posts_author_visible ON discussion_posts(author_id, created_at DESC) WHERE hidden_at IS NULL;

CREATE TABLE discussion_likes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES discussion_posts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, post_id)
);
CREATE INDEX discussion_likes_inbox ON discussion_likes(post_id, created_at DESC, id DESC);

CREATE TABLE community_inbox_reads (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('comment','like','follow','notice')),
  seen_at timestamptz NOT NULL,
  PRIMARY KEY (user_id,kind)
);

CREATE INDEX episodes_recent_published ON episodes(drama_id,published_at DESC,id DESC) WHERE status='published';
CREATE INDEX dramas_creator_public ON dramas(creator_user_id,id DESC) WHERE status='published';

CREATE TABLE fan_groups (
  kind text NOT NULL CHECK (kind IN ('drama', 'creator')),
  subject_id uuid NOT NULL,
  drama_id uuid GENERATED ALWAYS AS (CASE WHEN kind = 'drama' THEN subject_id END) STORED REFERENCES dramas(id) ON DELETE CASCADE,
  creator_id uuid GENERATED ALWAYS AS (CASE WHEN kind = 'creator' THEN subject_id END) STORED REFERENCES users(id) ON DELETE CASCADE,
  message_sequence bigint NOT NULL DEFAULT 0 CHECK (message_sequence >= 0),
  PRIMARY KEY (kind, subject_id)
);

CREATE TABLE fan_members (
  kind text NOT NULL,
  subject_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, subject_id, user_id),
  FOREIGN KEY (kind, subject_id) REFERENCES fan_groups(kind, subject_id) ON DELETE CASCADE
);
CREATE INDEX fan_members_user ON fan_members(user_id);

CREATE TABLE creator_follows (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, creator_id)
);
CREATE INDEX creator_follows_creator ON creator_follows(creator_id);

CREATE TABLE drama_likes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, drama_id)
);
CREATE INDEX drama_likes_drama ON drama_likes(drama_id);

CREATE TABLE discussion_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  episode_id uuid REFERENCES episodes(id) ON DELETE CASCADE,
  group_kind text,
  group_id uuid,
  message_sequence bigint CHECK (message_sequence > 0),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  CHECK (
    (episode_id IS NOT NULL AND group_kind IS NULL AND group_id IS NULL AND message_sequence IS NULL)
    OR (episode_id IS NULL AND group_kind IS NOT NULL AND group_id IS NOT NULL AND message_sequence IS NOT NULL)
  ),
  FOREIGN KEY (group_kind, group_id) REFERENCES fan_groups(kind, subject_id) ON DELETE CASCADE,
  UNIQUE (author_id, client_id),
  UNIQUE (group_kind, group_id, message_sequence)
);
CREATE INDEX discussion_episode_scroll ON discussion_posts (episode_id, created_at DESC, id DESC) WHERE hidden_at IS NULL;
CREATE INDEX discussion_group_scroll ON discussion_posts (group_kind, group_id, message_sequence DESC) WHERE hidden_at IS NULL;

CREATE TABLE discussion_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES discussion_posts(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 240),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'hidden')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, reporter_id)
);
CREATE INDEX discussion_reports_pending ON discussion_reports (id DESC) WHERE status = 'pending';

CREATE TABLE creator_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 60),
  contact text NOT NULL CHECK (char_length(btrim(contact)) BETWEEN 1 AND 160),
  introduction text NOT NULL DEFAULT '' CHECK (char_length(introduction) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  UNIQUE (applicant_id, client_id)
);
CREATE UNIQUE INDEX creator_applications_one_pending ON creator_applications(applicant_id) WHERE status = 'pending';
CREATE INDEX creator_applications_history ON creator_applications(applicant_id, created_at DESC, id DESC);
CREATE INDEX creator_applications_pending ON creator_applications(id DESC) WHERE status = 'pending';

CREATE TABLE support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_id)
);
CREATE INDEX support_tickets_owner ON support_tickets(user_id, id DESC);
CREATE INDEX support_tickets_open ON support_tickets(id DESC) WHERE status = 'open';

CREATE TABLE support_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'operator')),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ticket_id, client_id, role)
);
CREATE INDEX support_messages_ticket ON support_messages(ticket_id, created_at DESC, id DESC);

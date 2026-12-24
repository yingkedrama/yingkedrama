CREATE TABLE creator_backgrounds (
  creator_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  image bytea NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 1048576)
);
CREATE TABLE creator_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id uuid NOT NULL REFERENCES users(id),
  drama_id uuid NOT NULL REFERENCES dramas(id),
  episode_id uuid REFERENCES episodes(id),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden boolean NOT NULL DEFAULT false,
  deleted boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  UNIQUE(creator_id,client_id)
);
CREATE INDEX creator_publications_page ON creator_publications(creator_id,created_at DESC,id DESC) WHERE NOT deleted;
CREATE INDEX creator_publications_admin ON creator_publications(created_at DESC,id DESC) WHERE NOT deleted;
CREATE TABLE publication_likes (
  publication_id uuid NOT NULL REFERENCES creator_publications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(publication_id,user_id)
);
CREATE TABLE publication_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  publication_id uuid NOT NULL REFERENCES creator_publications(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 500),
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  UNIQUE(author_id,client_id)
);
CREATE INDEX publication_comments_page ON publication_comments(publication_id,created_at DESC,id DESC);
CREATE INDEX publication_comments_admin ON publication_comments(created_at DESC,id DESC);

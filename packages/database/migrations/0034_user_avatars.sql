ALTER TABLE users
  ADD COLUMN avatar_id uuid,
  ADD COLUMN avatar_image bytea,
  ADD CONSTRAINT users_avatar_check CHECK (
    (avatar_id IS NULL AND avatar_image IS NULL) OR
    (account_kind = 'registered' AND status <> 'closed' AND avatar_id IS NOT NULL
      AND avatar_image IS NOT NULL AND octet_length(avatar_image) BETWEEN 1 AND 131072)
  );

CREATE UNIQUE INDEX users_avatar_id_unique ON users(avatar_id) WHERE avatar_id IS NOT NULL;

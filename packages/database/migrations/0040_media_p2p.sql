-- Only ciphertext metadata; no origin or key is copied into the peer protocol.
CREATE TABLE media_segment_digests (
  media_version_id uuid NOT NULL REFERENCES media_hls(media_version_id) ON DELETE CASCADE,
  segment varchar(11) NOT NULL CHECK (segment ~ '^seg[0-9]{5}\.ts$'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2147483647),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (media_version_id, segment)
);

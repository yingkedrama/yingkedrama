ALTER TABLE app_releases DROP CONSTRAINT app_releases_status_check;
ALTER TABLE app_releases ADD CONSTRAINT app_releases_status_check CHECK(status IN ('uploading','verifying','ready','published','revoked','cancelled'));
ALTER TABLE app_releases ADD COLUMN cleanup_part integer NOT NULL DEFAULT 0 CHECK(cleanup_part BETWEEN 0 AND 22), ADD COLUMN parts_cleaned_at timestamptz;
CREATE TABLE app_release_attempts (
 token uuid PRIMARY KEY,
 release_id uuid NOT NULL REFERENCES app_releases(id) ON DELETE CASCADE,
 object_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_release_attempt_cleanup ON app_release_attempts(created_at);

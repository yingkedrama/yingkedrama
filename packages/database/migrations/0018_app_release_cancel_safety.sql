-- Only unverified uploads may release their reserved version number.
ALTER TABLE app_releases ADD CONSTRAINT app_release_cancel_unverified
  CHECK(status<>'cancelled' OR (object_key IS NULL AND published_at IS NULL));

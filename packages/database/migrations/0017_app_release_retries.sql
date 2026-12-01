-- Cancelled, never-published uploads must not permanently reserve a version number.
-- Each artifact record remains immutable; a retry gets its own ID and storage prefix.
ALTER TABLE app_releases DROP CONSTRAINT app_releases_package_name_channel_version_code_key;
CREATE UNIQUE INDEX app_release_active_version ON app_releases(package_name,channel,version_code) WHERE status<>'cancelled';

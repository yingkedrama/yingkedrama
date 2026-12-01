CREATE TABLE app_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_name text NOT NULL CHECK(package_name ~ '^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$'),
  channel text NOT NULL DEFAULT 'direct_android' CHECK(channel='direct_android'),
  version_code integer NOT NULL CHECK(version_code BETWEEN 1 AND 2147483647),
  version_name varchar(40) NOT NULL,
  notes varchar(5000) NOT NULL DEFAULT '',
  min_supported_version_code integer NOT NULL DEFAULT 1 CHECK(min_supported_version_code BETWEEN 1 AND version_code),
  size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 100 AND 67108864),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  certificate_sha256 text CHECK(certificate_sha256 ~ '^[a-f0-9]{64}$'),
  min_sdk integer CHECK(min_sdk BETWEEN 1 AND 100),
  bucket text NOT NULL,
  object_key text,
  status text NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','verifying','ready','published','revoked')),
  verification_token uuid,
  verification_until timestamptz,
  row_version bigint NOT NULL DEFAULT 1 CHECK(row_version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
  published_at timestamptz,
  CHECK((status='verifying')=(verification_token IS NOT NULL AND verification_until IS NOT NULL)),
  CHECK(status NOT IN ('ready','published','revoked') OR (object_key IS NOT NULL AND certificate_sha256 IS NOT NULL AND min_sdk IS NOT NULL)),
  CHECK(status<>'published' OR published_at IS NOT NULL),
  UNIQUE(package_name,channel,version_code)
);
CREATE UNIQUE INDEX app_release_one_published ON app_releases(package_name,channel) WHERE status='published';
CREATE INDEX app_release_created ON app_releases(created_at DESC,id);
CREATE FUNCTION protect_app_release_artifact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.package_name,NEW.channel,NEW.version_code,NEW.version_name,NEW.size_bytes,NEW.sha256,NEW.bucket)
     IS DISTINCT FROM ROW(OLD.package_name,OLD.channel,OLD.version_code,OLD.version_name,OLD.size_bytes,OLD.sha256,OLD.bucket)
     OR (OLD.object_key IS NOT NULL AND ROW(NEW.object_key,NEW.certificate_sha256,NEW.min_sdk)
          IS DISTINCT FROM ROW(OLD.object_key,OLD.certificate_sha256,OLD.min_sdk))
     OR (OLD.published_at IS NOT NULL AND NEW.published_at IS DISTINCT FROM OLD.published_at)
     OR (OLD.object_key IS NOT NULL AND NEW.status IN ('uploading','verifying')) THEN
    RAISE EXCEPTION 'App release artifact is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_app_release_artifact BEFORE UPDATE ON app_releases FOR EACH ROW EXECUTE FUNCTION protect_app_release_artifact();

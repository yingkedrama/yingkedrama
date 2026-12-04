CREATE TABLE verified_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 2),
  platform text NOT NULL CHECK (platform IN ('android', 'ios')),
  public_key text NOT NULL CHECK (length(public_key) BETWEEN 100 AND 160),
  media_public_key text NOT NULL CHECK (length(media_public_key) BETWEEN 100 AND 160),
  assertion_counter bigint NOT NULL DEFAULT 0 CHECK (assertion_counter BETWEEN 0 AND 4294967295),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX verified_devices_active_key ON verified_devices(user_id,public_key) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX verified_devices_active_slot ON verified_devices(user_id,slot) WHERE revoked_at IS NULL;
CREATE INDEX verified_devices_last_replacement ON verified_devices(user_id,revoked_at DESC) WHERE revoked_at IS NOT NULL;

ALTER TABLE user_sessions ADD COLUMN verified_device_id uuid;
ALTER TABLE user_sessions ADD FOREIGN KEY (verified_device_id,user_id) REFERENCES verified_devices(id,user_id);
CREATE INDEX user_sessions_verified_device ON user_sessions(verified_device_id) WHERE verified_device_id IS NOT NULL;

ALTER TABLE playback_sessions ADD COLUMN verified_device_id uuid;
ALTER TABLE playback_sessions ADD FOREIGN KEY (verified_device_id,user_id) REFERENCES verified_devices(id,user_id);
CREATE INDEX playback_sessions_verified_lease ON playback_sessions(user_id,expires_at) WHERE verified_device_id IS NOT NULL;

ALTER TABLE identity_challenges DROP CONSTRAINT identity_challenges_purpose_check;
ALTER TABLE identity_challenges ADD CHECK (purpose IN (
  'register','reset','login','bind','close','change_phone_old','change_phone_new','replace_device'
));

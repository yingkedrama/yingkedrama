-- A device attestation key can only represent one active account binding.
CREATE UNIQUE INDEX verified_devices_active_public_key ON verified_devices(public_key)
WHERE revoked_at IS NULL;

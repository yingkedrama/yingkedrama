-- A session that has offered paid P2P must recheck every HTTPS request,
-- including after the P2P backend is turned off.
ALTER TABLE playback_sessions ADD COLUMN peer_strict boolean NOT NULL DEFAULT false;
ALTER TABLE playback_sessions ADD CONSTRAINT playback_peer_strict_device
  CHECK (NOT peer_strict OR (verified_device_id IS NOT NULL AND token_hash IS NULL));

-- Existing versions have unknown historical visibility, so none are promoted
-- from free to paid without a freshly encrypted rendition.
ALTER TABLE media_hls ADD COLUMN ever_free boolean NOT NULL DEFAULT true;
ALTER TABLE media_hls ALTER COLUMN ever_free SET DEFAULT false;

CREATE TABLE paid_media_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drama_id uuid NOT NULL REFERENCES dramas(id),
  request jsonb NOT NULL CHECK (jsonb_typeof(request)='object'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX paid_media_transition_pending ON paid_media_transitions(drama_id) WHERE state='pending';
CREATE TABLE paid_media_transition_episodes (
  transition_id uuid NOT NULL REFERENCES paid_media_transitions(id),
  episode_id uuid NOT NULL REFERENCES episodes(id),
  old_version uuid NOT NULL REFERENCES media_versions(id),
  new_version uuid NOT NULL UNIQUE REFERENCES media_versions(id),
  episode_revision bigint NOT NULL,
  PRIMARY KEY(transition_id,episode_id)
);

CREATE FUNCTION guard_episode_media_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active_media_version_id IS NULL OR NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF (TG_OP='INSERT' OR NEW.active_media_version_id IS DISTINCT FROM OLD.active_media_version_id)
     AND EXISTS (
       SELECT 1 FROM paid_media_transition_episodes a JOIN paid_media_transitions x ON x.id=a.transition_id
       WHERE a.new_version=NEW.active_media_version_id AND x.state<>'applied'
         AND (x.state<>'pending' OR NEW.access_policy<>'paid'
            OR a.episode_id<>NEW.id OR current_setting('shortvideo.paid_transition',true) IS DISTINCT FROM x.id::text)
     ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='paid_media_transition_required';
  END IF;
  IF TG_OP='UPDATE' AND OLD.access_policy='free' AND NEW.access_policy='paid'
     AND OLD.active_media_version_id IS NOT NULL AND (
       NEW.active_media_version_id=OLD.active_media_version_id
       OR NOT EXISTS (
         SELECT 1 FROM media_hls h JOIN media_versions v ON v.id=h.media_version_id
         WHERE h.media_version_id=NEW.active_media_version_id AND NOT h.ever_free AND v.status='ready'
           AND (SELECT count(*) FROM media_segment_digests s WHERE s.media_version_id=v.id)
             =h.segment_count+COALESCE(h.low_segment_count,0)
       )
     ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='paid_media_transition_required';
  END IF;
  IF NEW.access_policy='free' AND NEW.status='published' THEN
    UPDATE media_hls SET ever_free=true WHERE media_version_id=NEW.active_media_version_id AND NOT ever_free;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_episode_media_policy BEFORE INSERT OR UPDATE OF access_policy,active_media_version_id,status
  ON episodes FOR EACH ROW EXECUTE FUNCTION guard_episode_media_policy();

-- A database transition is the authoritative revocation. Notices only shorten
-- the time an already-connected player takes to leave a room.
CREATE FUNCTION queue_media_p2p_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target text;
  kind text;
BEGIN
  IF TG_TABLE_NAME='episodes' THEN
    IF OLD.active_media_version_id IS NOT DISTINCT FROM NEW.active_media_version_id
       AND OLD.access_policy=NEW.access_policy AND OLD.status=NEW.status AND OLD.deleted_at IS NOT DISTINCT FROM NEW.deleted_at THEN RETURN NEW; END IF;
    kind:='episode'; target:=OLD.id::text;
  ELSIF TG_TABLE_NAME='dramas' THEN
    IF OLD.status=NEW.status THEN RETURN NEW; END IF;
    kind:='drama'; target:=OLD.id::text;
  ELSIF TG_TABLE_NAME='entitlement_grants' THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN RETURN NEW; END IF;
    kind:='user'; target:=OLD.user_id::text;
  ELSIF TG_TABLE_NAME='user_sessions' THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN RETURN NEW; END IF;
    kind:='identity'; target:='session:'||OLD.id::text;
  ELSIF TG_TABLE_NAME='users' THEN
    IF OLD.status=NEW.status THEN RETURN NEW; END IF;
    kind:='user'; target:=OLD.id::text;
  ELSIF TG_TABLE_NAME='playback_sessions' THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN RETURN NEW; END IF;
    kind:='playback'; target:=OLD.id::text;
  END IF;
  INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,aggregate_revision,payload)
  VALUES ('media-p2p.revoke','media-p2p:'||kind,target,1,'{}');
  RETURN NEW;
END
$$;
CREATE TRIGGER p2p_revoke_episode AFTER UPDATE OF access_policy,active_media_version_id,status,deleted_at ON episodes
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();
CREATE TRIGGER p2p_revoke_drama AFTER UPDATE OF status ON dramas
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();
CREATE TRIGGER p2p_revoke_grant AFTER UPDATE OF revoked_at ON entitlement_grants
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();
CREATE TRIGGER p2p_revoke_session AFTER UPDATE OF revoked_at ON user_sessions
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();
CREATE TRIGGER p2p_revoke_user AFTER UPDATE OF status ON users
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();
CREATE TRIGGER p2p_revoke_playback AFTER UPDATE OF revoked_at ON playback_sessions
  FOR EACH ROW EXECUTE FUNCTION queue_media_p2p_revocation();

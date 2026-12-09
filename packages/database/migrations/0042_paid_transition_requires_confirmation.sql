-- A new rendition alone is not approval to switch an existing free episode.
CREATE FUNCTION require_paid_transition_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.access_policy='free' AND NEW.access_policy='paid'
     AND OLD.active_media_version_id IS NOT NULL AND NEW.deleted_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM paid_media_transition_episodes a
       JOIN paid_media_transitions t ON t.id=a.transition_id AND t.state='pending'
       WHERE a.episode_id=NEW.id AND a.old_version=OLD.active_media_version_id
         AND a.new_version=NEW.active_media_version_id
         AND t.id::text=current_setting('shortvideo.paid_transition',true)
     ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='paid_media_transition_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER require_paid_transition_confirmation BEFORE UPDATE OF access_policy,active_media_version_id
  ON episodes FOR EACH ROW EXECUTE FUNCTION require_paid_transition_confirmation();

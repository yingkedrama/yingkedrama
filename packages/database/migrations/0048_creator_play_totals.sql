-- Keep one counter per binding. A session can have several start reports.
CREATE TABLE creator_play_totals (
  drama_id uuid PRIMARY KEY REFERENCES dramas(id) ON DELETE CASCADE,
  bound_at timestamptz NOT NULL,
  plays bigint NOT NULL CHECK (plays > 0)
);

-- Block concurrent event inserts only until the initial projection is consistent.
LOCK TABLE playback_events IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE playback_sessions ADD COLUMN creator_play_counted boolean NOT NULL DEFAULT false;

INSERT INTO creator_play_totals (drama_id,bound_at,plays)
SELECT d.id,d.creator_bound_at,count(DISTINCT e.playback_session_id)
FROM playback_events e JOIN dramas d ON d.id=e.drama_id
WHERE e.event_type='start' AND e.received_at>=d.creator_bound_at
GROUP BY d.id,d.creator_bound_at;

UPDATE playback_sessions s SET creator_play_counted=true
WHERE EXISTS (SELECT FROM playback_events e JOIN dramas d ON d.id=e.drama_id
  WHERE e.event_type='start' AND e.received_at>=d.creator_bound_at AND e.playback_session_id=s.id);

CREATE FUNCTION count_creator_play() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, app AS $$
DECLARE binding timestamptz;
BEGIN
  SELECT creator_bound_at INTO binding FROM dramas WHERE id=NEW.drama_id;
  IF binding IS NULL OR NEW.received_at<binding THEN RETURN NULL; END IF;
  UPDATE playback_sessions SET creator_play_counted=true
    WHERE id=NEW.playback_session_id AND episode_id=NEW.episode_id AND NOT creator_play_counted;
  IF FOUND THEN
    INSERT INTO creator_play_totals(drama_id,bound_at,plays) VALUES(NEW.drama_id,binding,1)
    ON CONFLICT(drama_id) DO UPDATE SET bound_at=excluded.bound_at,
      plays=CASE WHEN creator_play_totals.bound_at=excluded.bound_at THEN creator_play_totals.plays+1 ELSE 1 END;
  END IF;
  RETURN NULL;
END;
$$;
-- An existing API deployment continues inserting events immediately after COMMIT.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yingke_api') THEN
    GRANT SELECT,INSERT,UPDATE ON creator_play_totals TO yingke_api;
  END IF;
END;
$$;
CREATE TRIGGER creator_first_start AFTER INSERT ON playback_events
  FOR EACH ROW WHEN (NEW.event_type='start') EXECUTE FUNCTION count_creator_play();

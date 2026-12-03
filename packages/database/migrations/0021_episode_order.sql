ALTER TABLE episodes
  DROP CONSTRAINT episodes_drama_id_episode_no_key,
  ADD CONSTRAINT episodes_drama_id_episode_no_key
    UNIQUE (drama_id, episode_no) DEFERRABLE INITIALLY IMMEDIATE;

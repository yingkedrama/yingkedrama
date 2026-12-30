-- Keep legacy actor names during rollout. New role profiles do not use them.
ALTER TABLE drama_cast
  ALTER COLUMN actor_name DROP NOT NULL,
  ADD COLUMN introduction varchar(500) NOT NULL DEFAULT '';

CREATE TABLE cast_related_dramas (
  drama_id uuid NOT NULL,
  cast_id uuid NOT NULL,
  related_drama_id uuid NOT NULL REFERENCES dramas(id) ON DELETE CASCADE,
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 9),
  PRIMARY KEY (cast_id, related_drama_id),
  UNIQUE (cast_id, sort_order),
  FOREIGN KEY (drama_id, cast_id) REFERENCES drama_cast(drama_id, id) ON DELETE CASCADE,
  CHECK (drama_id <> related_drama_id)
);
CREATE INDEX cast_related_dramas_target ON cast_related_dramas(related_drama_id);
CREATE INDEX cast_related_dramas_source ON cast_related_dramas(drama_id, cast_id);

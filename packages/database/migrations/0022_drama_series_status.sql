ALTER TABLE dramas
  ADD COLUMN series_status text NOT NULL DEFAULT 'ongoing',
  ADD CONSTRAINT dramas_series_status_check CHECK (series_status IN ('ongoing', 'completed'));

UPDATE dramas d SET series_status = 'completed'
WHERE EXISTS (SELECT 1 FROM episodes e WHERE e.drama_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM episodes e WHERE e.drama_id = d.id AND e.status <> 'published');

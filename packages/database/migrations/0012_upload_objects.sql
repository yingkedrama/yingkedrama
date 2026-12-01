ALTER TABLE upload_sessions
  ADD COLUMN transport text NOT NULL DEFAULT 'multipart',
  ADD COLUMN source_etags jsonb,
  ADD COLUMN cleanup_part integer NOT NULL DEFAULT 0;

ALTER TABLE upload_sessions DROP CONSTRAINT upload_sessions_check1;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_verified_source CHECK (
  status<>'verified' OR actual_bytes IS NOT NULL
  OR (transport='objects' AND source_etags IS NOT NULL)
);

ALTER TABLE upload_sessions ADD CONSTRAINT upload_transport CHECK (
  (transport='multipart' AND source_etags IS NULL AND cleanup_part=0)
  OR (transport='objects' AND kind='video' AND chunk_bytes=3145728
      AND multipart_upload_id IS NULL AND cleanup_part BETWEEN 0 AND 684
      AND (source_etags IS NULL OR CASE WHEN jsonb_typeof(source_etags)='array'
           THEN jsonb_array_length(source_etags)=ceil(expected_bytes::numeric/chunk_bytes)
             AND jsonb_array_length(source_etags) BETWEEN 1 AND 684 ELSE false END)
      AND (status<>'verified' OR source_etags IS NOT NULL))
);

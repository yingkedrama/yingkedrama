ALTER TABLE upload_sessions
  ADD COLUMN source_blob_etag varchar(200),
  DROP CONSTRAINT upload_transport;

ALTER TABLE upload_sessions ADD CONSTRAINT upload_transport CHECK (
  (transport='multipart' AND source_etags IS NULL AND source_blob_etag IS NULL AND cleanup_part=0)
  OR (transport='objects' AND kind='video' AND chunk_bytes=3145728
      AND multipart_upload_id IS NULL AND cleanup_part BETWEEN 0 AND 684
      AND source_blob_etag IS NULL
      AND (source_etags IS NULL OR CASE WHEN jsonb_typeof(source_etags)='array'
           THEN jsonb_array_length(source_etags)=ceil(expected_bytes::numeric/chunk_bytes)
             AND jsonb_array_length(source_etags) BETWEEN 1 AND 684 ELSE false END)
      AND (status<>'verified' OR source_etags IS NOT NULL))
  OR (transport='blob-multipart' AND kind='video' AND bucket ~ '^blob:store_[a-zA-Z0-9]+$'
      AND chunk_bytes=10485760 AND multipart_upload_id IS NULL AND cleanup_part=0
      AND source_etags IS NULL AND (status<>'verified' OR source_blob_etag IS NOT NULL))
);

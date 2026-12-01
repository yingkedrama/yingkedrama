ALTER TABLE upload_sessions ADD COLUMN chunk_bytes integer NOT NULL DEFAULT 10485760;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_chunk_bytes CHECK(chunk_bytes IN (3145728,10485760));

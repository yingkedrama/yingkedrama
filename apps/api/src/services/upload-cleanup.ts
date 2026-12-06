import { query } from '@shortvideo/database';
import { storage } from '@shortvideo/runtime';
import { deleteBlobPart, isBlobUpload } from '@shortvideo/runtime/upload-blob';
import { fragmentKey } from '@shortvideo/runtime/upload-source';

// Bounded, idempotent cleanup with the API upload identity. No transaction spans S3.
export async function cleanupExpiredUploads() {
  const rows = await query<{
    id: string;
    bucket: string;
    object_key: string;
    multipart_upload_id: string | null;
    transport: 'multipart' | 'objects' | 'blob-multipart' | 'blob-put';
    expected_bytes: string;
    chunk_bytes: number;
    cleanup_part: number;
  }>(
    "SELECT id,bucket,object_key,multipart_upload_id,transport,expected_bytes::text,chunk_bytes,cleanup_part FROM upload_sessions WHERE status IN('uploading','uploaded') AND expires_at<now()-CASE WHEN transport='multipart' THEN interval '0 seconds' ELSE interval '5 minutes' END ORDER BY expires_at,id LIMIT 5",
  );
  let expired = 0,
    pending = 0,
    remainingDeletes = 10;
  for (const row of rows) {
    if (row.transport === 'blob-multipart' || row.transport === 'blob-put') {
      if (remainingDeletes === 0) {
        pending++;
        continue;
      }
      remainingDeletes--;
      try {
        await deleteBlobPart(
          row.bucket,
          row.object_key,
          AbortSignal.timeout(2000),
        );
      } catch {
        pending++;
        continue;
      }
    }
    if (row.transport === 'objects') {
      const count = Math.ceil(Number(row.expected_bytes) / row.chunk_bytes);
      let cursor = row.cleanup_part;
      while (cursor < count && remainingDeletes > 0) {
        remainingDeletes--;
        try {
          const remove = isBlobUpload(row.bucket)
            ? deleteBlobPart
            : storage.remove;
          await remove(
            row.bucket,
            fragmentKey(row.object_key, cursor + 1),
            AbortSignal.timeout(2000),
          );
        } catch {
          break;
        }
        cursor++;
        await query(
          "UPDATE upload_sessions SET cleanup_part=GREATEST(cleanup_part,$2),updated_at=now() WHERE id=$1 AND status IN('uploading','uploaded') AND expires_at<now()",
          [row.id, cursor],
        );
      }
      if (cursor < count) {
        pending++;
        continue;
      }
    }
    if (row.multipart_upload_id) {
      try {
        await storage.abort(
          row.bucket,
          row.object_key,
          row.multipart_upload_id,
          AbortSignal.timeout(2000),
        );
      } catch (error) {
        if (!(error instanceof Error && error.name === 'NoSuchUpload')) {
          pending++;
          continue;
        }
      }
    }
    await query(
      "UPDATE upload_sessions SET status='expired',updated_at=now() WHERE id=$1 AND status IN('uploading','uploaded') AND expires_at<now()",
      [row.id],
    );
    expired++;
  }
  return { expired, pending };
}

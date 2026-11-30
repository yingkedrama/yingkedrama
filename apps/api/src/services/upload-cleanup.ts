import { query } from '@shortvideo/database';
import { storage } from '@shortvideo/runtime';

// Bounded, idempotent cleanup with the API upload identity. No transaction spans S3.
export async function cleanupExpiredUploads() {
  const rows = await query<{
    id: string;
    bucket: string;
    object_key: string;
    multipart_upload_id: string | null;
  }>(
    "SELECT id,bucket,object_key,multipart_upload_id FROM upload_sessions WHERE status IN('uploading','uploaded') AND expires_at<now() ORDER BY expires_at,id LIMIT 5",
  );
  let expired = 0,
    pending = 0;
  for (const row of rows) {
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

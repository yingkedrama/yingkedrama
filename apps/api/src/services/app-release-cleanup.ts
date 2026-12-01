import { query } from '@shortvideo/database';
import { storage } from '@shortvideo/runtime';
import { RELEASE_CHUNK } from './app-releases';
// Cursor and attempt records survive process restarts. Each run deletes at most 10 objects.
export async function cleanupAppReleases() {
  let deleted = 0,
    pending = 0;
  const attempts = await query<{
    token: string;
    bucket: string;
    object_key: string;
    active_key: string | null;
  }>(
    `SELECT a.token,r.bucket,a.object_key,r.object_key AS active_key FROM app_release_attempts a JOIN app_releases r ON r.id=a.release_id WHERE a.created_at<now()-interval '5 minutes' AND (r.verification_token IS DISTINCT FROM a.token OR r.verification_until<now()) ORDER BY a.created_at LIMIT 3`,
  );
  for (const a of attempts) {
    try {
      if (a.object_key !== a.active_key) {
        await storage.remove(a.bucket, a.object_key, AbortSignal.timeout(2000));
        deleted++;
      }
      await query('DELETE FROM app_release_attempts WHERE token=$1', [a.token]);
    } catch {
      pending++;
    }
  }
  const rows = await query<{
    id: string;
    bucket: string;
    size_bytes: number;
    cleanup_part: number;
  }>(
    `SELECT id,bucket,size_bytes,cleanup_part FROM app_releases WHERE parts_cleaned_at IS NULL AND expires_at<now()-interval '5 minutes' AND (status<>'verifying' OR verification_until<now()) ORDER BY expires_at,id LIMIT 3`,
  );
  for (const r of rows) {
    const count = Math.ceil(r.size_bytes / RELEASE_CHUNK);
    let part = r.cleanup_part;
    while (part < count && deleted < 10) {
      try {
        await storage.remove(
          r.bucket,
          `app-releases/${r.id}/parts/${part + 1}`,
          AbortSignal.timeout(2000),
        );
        deleted++;
        part++;
        await query(
          'UPDATE app_releases SET cleanup_part=GREATEST(cleanup_part,$2) WHERE id=$1',
          [r.id, part],
        );
      } catch {
        break;
      }
    }
    if (part < count) {
      pending++;
      continue;
    }
    await query(
      "UPDATE app_releases SET parts_cleaned_at=now(),status=CASE WHEN status IN ('uploading','verifying') THEN 'cancelled' ELSE status END,verification_token=NULL,verification_until=NULL,row_version=row_version+1 WHERE id=$1 AND expires_at<now()-interval '5 minutes'",
      [r.id],
    );
  }
  return { deleted, pending };
}

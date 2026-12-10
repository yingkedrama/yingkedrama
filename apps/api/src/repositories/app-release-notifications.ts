import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { AppReleaseNotification } from '@shortvideo/contracts';

export async function enqueueReleaseNotification(
  db: Db,
  releaseId: string,
  revision: string,
) {
  await db.query(
    `INSERT INTO app_release_notifications(release_id,release_revision)
    VALUES($1,$2) ON CONFLICT(release_id,release_revision) DO NOTHING`,
    [releaseId, revision],
  );
}
export const latestReleaseNotification = async (id: string) =>
  (
    await query<AppReleaseNotification>(
      `SELECT status,attempts,last_error AS "error",provider_task_id AS "taskId",
   (to_jsonb(sent_at)#>>'{}') AS "sentAt" FROM app_release_notifications
   WHERE release_id=$1 ORDER BY release_revision DESC LIMIT 1`,
      [id],
    )
  )[0] ?? null;

export interface NotificationJob {
  id: string;
  releaseId: string;
  revision: string;
  attempts: number;
}
export async function claimReleaseNotification(
  token: string,
  releaseId: string | null,
) {
  return (
    await query<NotificationJob>(
      `WITH candidate AS (
    SELECT id FROM app_release_notifications
    WHERE ($2::uuid IS NULL OR release_id=$2) AND attempts<8
      AND created_at>now()-interval '3 days' AND next_attempt_at<=now()
      AND (status IN ('pending','failed') OR (status='sending' AND lease_until<now()))
    ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE app_release_notifications n SET status='sending', attempts=n.attempts+1,
    lease_token=$1,lease_until=now()+interval '30 seconds',last_error=NULL
    FROM candidate c WHERE n.id=c.id
    RETURNING n.id,n.release_id AS "releaseId",n.release_revision::text AS revision,n.attempts`,
      [token, releaseId],
    )
  )[0];
}
export async function settleReleaseNotification(
  id: string,
  token: string,
  status: 'sent' | 'failed' | 'skipped',
  taskId: string | null,
  error: 'delivery_failed' | 'release_inactive' | null,
) {
  await query(
    `UPDATE app_release_notifications SET status=$3,lease_token=NULL,lease_until=NULL,
    provider_task_id=$4,last_error=$5,sent_at=CASE WHEN $3='sent' THEN now() ELSE NULL END,
    next_attempt_at=now()+LEAST(3600,power(2,attempts)::int*30)*interval '1 second'
    WHERE id=$1 AND lease_token=$2 AND lease_until>now()`,
    [id, token, status, taskId, error],
  );
}

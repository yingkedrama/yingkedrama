import { paidMediaJobsFinished, query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';

export interface TransitionTarget {
  id: string;
  asset: string;
  oldVersion: string;
  revision: string;
  uploadPending: boolean;
}

export interface TransitionCandidate
  extends Omit<TransitionTarget, 'uploadPending'> {
  newVersion: string;
  episodeNo: number;
  status: string;
  jobStatus: string;
  output: { bucket: string; objectKey: string } | null;
}

export interface PendingTransition {
  id: string;
  dramaId: string;
  request: unknown;
  quoteId: string | null;
}

export function transitionTargets(
  db: Db,
  dramaId: string,
  scope: { episodeId: string | null; paidFromEpisode: number | null },
  limit: number,
) {
  return query<TransitionTarget>(
    `SELECT id,media_asset_id AS asset,active_media_version_id AS "oldVersion",
       row_version::text AS revision,pending_media_asset_id IS NOT NULL AS "uploadPending"
     FROM episodes
     WHERE drama_id=$1 AND deleted_at IS NULL AND access_policy='free'
       AND active_media_version_id IS NOT NULL
       AND CASE WHEN $2::uuid IS NULL THEN episode_no >= $3::int ELSE id=$2 END
     ORDER BY id LIMIT $4`,
    [dramaId, scope.episodeId, scope.paidFromEpisode, limit],
    db,
  );
}

const transitionColumns =
  'id,drama_id AS "dramaId",request,quote_id AS "quoteId"';

export async function pendingTransition(dramaId: string, db?: Db) {
  return (
    await query<PendingTransition>(
      `SELECT ${transitionColumns} FROM paid_media_transitions
       WHERE drama_id=$1 AND state='pending'${db ? ' FOR UPDATE' : ''}`,
      [dramaId],
      db,
    )
  )[0];
}

export function transitionCandidates(id: string, limit: number, db?: Db) {
  return query<TransitionCandidate>(
    `SELECT a.episode_id AS id,v.media_asset_id AS asset,a.old_version AS "oldVersion",
       a.new_version AS "newVersion",a.episode_revision::text AS revision,
       e.episode_no AS "episodeNo",v.status,j.status AS "jobStatus",
       CASE WHEN o.object_key IS NOT NULL THEN json_build_object('bucket',o.bucket,'objectKey',o.object_key) END AS output
     FROM paid_media_transition_episodes a
     JOIN episodes e ON e.id=a.episode_id JOIN media_versions v ON v.id=a.new_version
     JOIN transcode_jobs j ON j.media_version_id=v.id
     LEFT JOIN LATERAL (
       SELECT bucket,object_key FROM media_outputs
       WHERE media_version_id=v.id AND format='hls'
       ORDER BY (profile='720p-hls') DESC,profile LIMIT 1
     ) o ON true
     WHERE a.transition_id=$1 ORDER BY a.episode_id LIMIT $2`,
    [id, limit],
    db,
  );
}

export async function insertTransition(
  db: Db,
  id: string,
  dramaId: string,
  request: unknown,
  affected: TransitionTarget[],
  authorization: { quoteId: string; token: string } | null,
) {
  await db.query(
    'INSERT INTO paid_media_transitions(id,drama_id,request,quote_id,completion_token) VALUES($1,$2,$3::jsonb,$4,$5)',
    [
      id,
      dramaId,
      JSON.stringify(request),
      authorization?.quoteId ?? null,
      authorization?.token ?? null,
    ],
  );
  // Other media-version writers use the same per-asset lock.
  await db.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(asset::text,0))
     FROM (SELECT DISTINCT unnest($1::uuid[]) AS asset ORDER BY asset) locked`,
    [affected.map((row) => row.asset)],
  );
  await db.query(
    `WITH targets AS MATERIALIZED (
       SELECT t.*,gen_random_uuid() AS version
       FROM jsonb_to_recordset($2::jsonb) AS t(id uuid,asset uuid,"oldVersion" uuid,revision bigint)
     ), versions AS (
       INSERT INTO media_versions(id,media_asset_id,version_no,template_version)
       SELECT t.version,t.asset,
         COALESCE((SELECT max(v.version_no) FROM media_versions v WHERE v.media_asset_id=t.asset),0)
           + row_number() OVER(PARTITION BY t.asset ORDER BY t.id),
         'paid-transition:' || $1::uuid::text
       FROM targets t RETURNING id
     ), jobs AS (
       INSERT INTO transcode_jobs(media_version_id) SELECT id FROM versions RETURNING media_version_id
     )
     INSERT INTO paid_media_transition_episodes(transition_id,episode_id,old_version,new_version,episode_revision)
     SELECT $1,t.id,t."oldVersion",t.version,t.revision FROM targets t JOIN jobs j ON j.media_version_id=t.version`,
    [id, JSON.stringify(affected)],
  );
}

export async function claimAutomaticTransition(id: string, token: string) {
  return (
    await query<PendingTransition & { attempts: number }>(
      `UPDATE paid_media_transitions t SET next_check_at=now()+interval '30 seconds',
        completion_attempts=LEAST(10,completion_attempts+1)
       WHERE id=$1 AND completion_token=$2 AND state='pending' AND next_check_at<=now()
         AND ${paidMediaJobsFinished}
       RETURNING ${transitionColumns},completion_attempts AS attempts`,
      [id, token],
    )
  )[0];
}

export function authorizeTransition(
  db: Db,
  id: string,
  quoteId: string,
  token: string,
) {
  return db.query(
    'UPDATE paid_media_transitions SET quote_id=$2,completion_token=$3,next_check_at=now() WHERE id=$1',
    [id, quoteId, token],
  );
}

export async function switchTransitionMedia(
  db: Db,
  id: string,
  expected: number,
) {
  const fresh = await db.query(
    `SELECT v.id FROM paid_media_transition_episodes a
     JOIN media_versions v ON v.id=a.new_version JOIN media_hls h ON h.media_version_id=v.id
     WHERE a.transition_id=$1 AND v.status='ready' AND NOT h.ever_free
       AND (SELECT count(*) FROM media_segment_digests s WHERE s.media_version_id=v.id)
         =h.segment_count+COALESCE(h.low_segment_count,0)
     FOR SHARE OF v,h`,
    [id],
  );
  if (fresh.rowCount !== expected) return false;
  await db.query("SELECT set_config('shortvideo.paid_transition',$1,true)", [
    id,
  ]);
  await db.query(
    `UPDATE episodes e SET media_asset_id=v.media_asset_id,active_media_version_id=a.new_version,
       pending_media_asset_id=NULL,access_policy='paid',row_version=e.row_version+1,updated_at=now()
     FROM paid_media_transition_episodes a JOIN media_versions v ON v.id=a.new_version
     WHERE a.transition_id=$1 AND e.id=a.episode_id`,
    [id],
  );
  await db.query(
    `UPDATE playback_sessions p SET revoked_at=now() FROM paid_media_transition_episodes a
     WHERE a.transition_id=$1 AND p.episode_id=a.episode_id AND p.revoked_at IS NULL`,
    [id],
  );
  return true;
}

export function markTransitionApplied(db: Db, id: string) {
  return db.query(
    "UPDATE paid_media_transitions SET state='applied' WHERE id=$1",
    [id],
  );
}

export async function cancelTransition(
  db: Db,
  id: string,
  failure: string | null,
) {
  await db.query(
    "UPDATE paid_media_transitions SET state='cancelled',failure_note=$2 WHERE id=$1",
    [id, failure],
  );
  // Running attempts keep their existing fences. Cancelled candidates cannot be published.
  await db.query(
    `UPDATE transcode_jobs SET status='cancelled',updated_at=now()
     WHERE media_version_id IN (SELECT new_version FROM paid_media_transition_episodes WHERE transition_id=$1)
       AND status IN ('pending','queued')`,
    [id],
  );
}

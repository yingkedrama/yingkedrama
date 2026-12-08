import { query } from '@shortvideo/database';
import type {
  TranscodeQueueQuery,
  TranscodeQueueSnapshot,
} from '@shortvideo/contracts';

// One statement gives counts and the page the same PostgreSQL snapshot. Only
// named business columns leave this layer; storage paths and job payloads do not.
export async function transcodeQueueSnapshot(
  input: TranscodeQueueQuery,
  deliveries: string[],
): Promise<
  Pick<
    TranscodeQueueSnapshot,
    'checkedAt' | 'counts' | 'items' | 'nextCursor' | 'cursorReset'
  >
> {
  const [row] = await query<{ snapshot: TranscodeQueueSnapshot }>(
    `WITH jobs AS (
      SELECT j.id,d.id AS "dramaId",COALESCE(d.title,'未关联剧目') AS "dramaTitle",
        e.id AS "episodeId",e.episode_no AS "episodeNo",COALESCE(e.title,'未关联分集') AS "episodeTitle",
        (e.deleted_at IS NOT NULL) AS "episodeDeleted",
        j.status,j.progress,j.attempts,j.max_attempts AS "maxAttempts",
        CASE WHEN j.status IN ('pending','queued') AND j.attempts<j.max_attempts
          AND j.next_attempt_at<=now()
          THEN array_position($1::text[],j.id::text||'-'||j.attempts::text)
          ELSE NULL END AS "queuePosition",
        (j.status='running' AND j.locked_until<=now()) AS "leaseExpired",
        j.created_at AS "createdAt",j.updated_at AS "updatedAt",
        j.next_attempt_at AS "nextAttemptAt",j.error_summary AS "errorSummary"
      FROM transcode_jobs j
      JOIN media_versions v ON v.id=j.media_version_id
      JOIN media_assets a ON a.id=v.media_asset_id
      JOIN upload_sessions u ON u.id=a.upload_session_id
      LEFT JOIN episodes e ON e.id=u.episode_id
      LEFT JOIN dramas d ON d.id=e.drama_id
      WHERE j.status IN ('pending','queued','running','failed','succeeded')
    ), selected AS (
      SELECT *,row_number() OVER(ORDER BY
        CASE WHEN $2='active' THEN
          CASE WHEN status='running' THEN 0 WHEN "queuePosition" IS NOT NULL THEN 1 ELSE 2 END
          ELSE 0 END,
        CASE WHEN $2='active' THEN "queuePosition" END NULLS LAST,
        CASE WHEN $2='active' THEN "nextAttemptAt" END,
        CASE WHEN $2<>'active' THEN "updatedAt" END DESC,
        id) AS ordinal
      FROM jobs WHERE
        ($2='active' AND status IN ('pending','queued','running')) OR
        ($2='failed' AND status='failed') OR
        ($2='completed' AND status='succeeded' AND "updatedAt">=now()-interval '24 hours')
    ), page AS (
      SELECT * FROM selected WHERE ordinal>COALESCE(
        (SELECT ordinal FROM selected WHERE id=$3::uuid),0)
      ORDER BY ordinal LIMIT $4
    ), visible AS (SELECT * FROM page ORDER BY ordinal LIMIT $5)
    SELECT jsonb_build_object(
      'checkedAt',now(),
      'counts',(SELECT jsonb_build_object(
        'running',count(*) FILTER(WHERE status='running'),
        'waiting',count(*) FILTER(WHERE status IN ('pending','queued')),
        'failed',count(*) FILTER(WHERE status='failed'),
        'completed24h',count(*) FILTER(WHERE status='succeeded' AND "updatedAt">=now()-interval '24 hours'),
        'expired',count(*) FILTER(WHERE "leaseExpired")
      ) FROM jobs),
      'items',COALESCE((SELECT jsonb_agg(to_jsonb(visible)-'ordinal' ORDER BY ordinal) FROM visible),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>$5
        THEN (SELECT id FROM visible ORDER BY ordinal DESC LIMIT 1) ELSE NULL END,
      'cursorReset',($3::uuid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM selected WHERE id=$3::uuid))
    ) AS snapshot`,
    [
      deliveries,
      input.view,
      input.cursor ?? null,
      input.limit + 1,
      input.limit,
    ],
  );
  if (!row) throw new Error('Queue snapshot missing');
  return row.snapshot;
}

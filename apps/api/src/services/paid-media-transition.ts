import { randomUUID } from 'node:crypto';
import { changed, query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { key, redis, storage } from '@shortvideo/runtime';
import { dramaPricingInput, uuid } from '@shortvideo/contracts';
import type { Actor } from '@shortvideo/contracts';
import { z } from 'zod';
import { ApiError, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import { episodesForEdit, lockEpisodeList } from '../repositories/content';
import { dramaPricing } from '../repositories/drama-pricing';
import { requirePaymentChannel, refreshEpisodeAccess } from './commerce';
import { applyDramaPricing } from './drama-pricing';

export const transitionInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('rule'),
      pricing: dramaPricingInput,
      rowVersion: z.string().regex(/^\d+$/).nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('episode'), episodeId: uuid }).strict(),
]);
type Request = z.infer<typeof transitionInput>;
interface Target {
  id: string;
  asset: string;
  oldVersion: string;
  revision: string;
}
interface Candidate extends Target {
  newVersion: string;
  episodeNo: number;
  status: string;
  jobStatus: string;
  output: { bucket: string; objectKey: string } | null;
}

const conflict = () =>
  new ApiError(
    409,
    'PAID_TRANSITION_CHANGED',
    '成片或付费规则已变化，请取消并重新准备',
  );
const absent = () =>
  new ApiError(409, 'PAID_TRANSITION_EMPTY', '没有需要准备新成片的免费分集');
async function targets(db: Db, dramaId: string, input: Request) {
  if (input.kind === 'rule') {
    const current = await dramaPricing(dramaId, db);
    if (
      (current?.rowVersion ?? null) !== input.rowVersion ||
      input.pricing.paidFromEpisode === null
    )
      throw conflict();
  } else if (await dramaPricing(dramaId, db)) {
    throw new ApiError(
      409,
      'DRAMA_PRICING_MANAGED',
      '请在整剧付费规则中准备成片',
    );
  }
  return query<Target>(
    `SELECT id,media_asset_id AS asset,active_media_version_id AS "oldVersion",
       row_version::text AS revision
     FROM episodes
     WHERE drama_id=$1 AND deleted_at IS NULL AND access_policy='free'
       AND active_media_version_id IS NOT NULL
       AND CASE WHEN $2::uuid IS NULL THEN episode_no >= $3::int ELSE id=$2 END
     ORDER BY id LIMIT 101`,
    [
      dramaId,
      input.kind === 'episode' ? input.episodeId : null,
      input.kind === 'rule' ? input.pricing.paidFromEpisode : null,
    ],
    db,
  );
}
function candidates(dramaId: string, db?: Db) {
  return query<Candidate>(
    `SELECT a.episode_id AS id, v.media_asset_id AS asset, a.old_version AS "oldVersion",
       a.new_version AS "newVersion",a.episode_revision::text AS revision,
       e.episode_no AS "episodeNo",v.status,j.status AS "jobStatus",
       CASE WHEN o.object_key IS NOT NULL THEN json_build_object('bucket',o.bucket,'objectKey',o.object_key) END AS output
     FROM paid_media_transitions t JOIN paid_media_transition_episodes a ON a.transition_id=t.id
     JOIN episodes e ON e.id=a.episode_id JOIN media_versions v ON v.id=a.new_version
     JOIN transcode_jobs j ON j.media_version_id=v.id
     LEFT JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls'
     WHERE t.drama_id=$1 AND t.state='pending'
     ORDER BY a.episode_id LIMIT 101`,
    [dramaId],
    db,
  );
}
export async function paidTransitionStatus(dramaId: string) {
  const [t] = await query<{ id: string; request: Request }>(
    "SELECT id,request FROM paid_media_transitions WHERE drama_id=$1 AND state='pending'",
    [dramaId],
  );
  if (!t) return null;
  return {
    id: t.id,
    kind: t.request.kind,
    episodes: (await candidates(dramaId)).map((c) => ({
      id: c.id,
      episodeNo: c.episodeNo,
      versionId: c.newVersion,
      status: c.status,
      jobStatus: c.jobStatus,
    })),
  };
}
export async function preparePaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  input: Request,
  payments: boolean,
) {
  requirePaymentChannel(payments);
  await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    await episodesForEdit(db, dramaId);
    const existing = await query(
      "SELECT 1 FROM paid_media_transitions WHERE drama_id=$1 AND state='pending'",
      [dramaId],
      db,
    );
    if (existing.length) throw conflict();
    const affected = await targets(db, dramaId, input);
    if (!affected.length) throw absent();
    if (affected.length > 100)
      throw new ApiError(409, 'PAID_TRANSITION_LIMIT', '每批最多准备 100 集');
    const id = randomUUID();
    await db.query(
      'INSERT INTO paid_media_transitions(id,drama_id,request) VALUES($1,$2,$3::jsonb)',
      [id, dramaId, JSON.stringify(input)],
    );
    for (const a of affected) {
      if (
        (
          await query(
            'SELECT 1 FROM episodes WHERE id=$1 AND pending_media_asset_id IS NOT NULL',
            [a.id],
            db,
          )
        ).length
      )
        throw new ApiError(
          409,
          'PAID_TRANSITION_UPLOAD_PENDING',
          '请先处理已在上传或待验收的分集',
        );
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        a.asset,
      ]);
      const [version] = await query<{ id: string }>(
        `INSERT INTO media_versions(media_asset_id,version_no,template_version)
         SELECT $1,COALESCE(max(version_no),0)+1,$2 FROM media_versions WHERE media_asset_id=$1 RETURNING id`,
        [a.asset, 'paid-transition:' + id],
        db,
      );
      const next = requireRow(version).id;
      await db.query(
        'INSERT INTO transcode_jobs(media_version_id) VALUES($1)',
        [next],
      );
      await db.query(
        `INSERT INTO paid_media_transition_episodes
        (transition_id,episode_id,old_version,new_version,episode_revision) VALUES($1,$2,$3,$4,$5)`,
        [id, a.id, a.oldVersion, next, a.revision],
      );
    }
    await audit(db, actor, requestId, 'paid-media.prepare', 'drama', dramaId, {
      id,
      episodes: affected.length,
    });
  });
  return paidTransitionStatus(dramaId);
}
export async function cancelPaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  id: string,
) {
  await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    requireRow(
      (
        await query(
          `UPDATE paid_media_transitions SET state='cancelled'
      WHERE id=$1 AND drama_id=$2 AND state='pending' RETURNING id`,
          [id, dramaId],
          db,
        )
      )[0],
    );
    // A running attempt uses its existing fence. No cancelled candidate can be published.
    await db.query(
      `UPDATE transcode_jobs SET status='cancelled',updated_at=now()
      WHERE media_version_id IN (SELECT new_version FROM paid_media_transition_episodes WHERE transition_id=$1)
      AND status IN ('pending','queued')`,
      [id],
    );
    await audit(db, actor, requestId, 'paid-media.cancel', 'drama', dramaId, {
      id,
    });
  });
}
export async function confirmPaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  id: string,
  reviews: { id: string; versionId: string }[],
  payments: boolean,
) {
  requirePaymentChannel(payments);
  const preview = await paidTransitionStatus(dramaId);
  if (
    !preview ||
    preview.id !== id ||
    preview.episodes.length !== reviews.length
  )
    throw conflict();
  const prepared = await candidates(dramaId);
  for (const c of prepared) {
    if (
      c.status !== 'ready' ||
      !c.output ||
      !reviews.some((r) => r.id === c.id && r.versionId === c.newVersion)
    )
      throw new ApiError(
        409,
        'PAID_TRANSITION_NOT_READY',
        '请验收所有已就绪的新成片',
      );
    await storage.head(c.output.bucket, c.output.objectKey);
  }
  const active = await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    await episodesForEdit(db, dramaId);
    const [entry] = await query<{ request: Request }>(
      "SELECT request FROM paid_media_transitions WHERE id=$1 AND drama_id=$2 AND state='pending' FOR UPDATE",
      [id, dramaId],
      db,
    );
    if (!entry) throw conflict();
    const input = transitionInput.parse(entry.request);
    const affected = await targets(db, dramaId, input);
    const current = await candidates(dramaId, db);
    if (
      affected.length !== current.length ||
      current.length !== prepared.length ||
      current.some(
        (c, i) =>
          c.newVersion !== prepared[i]?.newVersion ||
          c.status !== 'ready' ||
          !affected.some(
            (a) =>
              c.id === a.id &&
              c.oldVersion === a.oldVersion &&
              c.revision === a.revision,
          ),
      )
    )
      throw conflict();
    await db.query("SELECT set_config('shortvideo.paid_transition',$1,true)", [
      id,
    ]);
    for (const c of current) {
      const fresh = await query(
        `SELECT 1 FROM media_versions v JOIN media_hls h ON h.media_version_id=v.id
         WHERE v.id=$1 AND v.status='ready' AND NOT h.ever_free FOR SHARE OF v,h`,
        [c.newVersion],
        db,
      );
      if (!fresh.length) throw conflict();
      await db.query(
        `UPDATE episodes SET media_asset_id=$2,active_media_version_id=$3,pending_media_asset_id=NULL,
         access_policy='paid',row_version=row_version+1,updated_at=now() WHERE id=$1`,
        [c.id, c.asset, c.newVersion],
      );
      await db.query(
        'UPDATE playback_sessions SET revoked_at=now() WHERE episode_id=$1 AND revoked_at IS NULL',
        [c.id],
      );
    }
    if (input.kind === 'rule')
      await applyDramaPricing(
        db,
        actor,
        requestId,
        dramaId,
        input.pricing,
        input.rowVersion,
        payments,
      );
    const revision = await changed(db, 'episodes', dramaId);
    await db.query(
      "UPDATE paid_media_transitions SET state='applied' WHERE id=$1",
      [id],
    );
    await audit(db, actor, requestId, 'paid-media.confirm', 'drama', dramaId, {
      id,
      reviews,
    });
    return { ids: current.map((c) => c.id), revision };
  });
  await refreshEpisodeAccess({ dramaId, revision: active.revision });
  await Promise.allSettled(
    active.ids.map((episode) =>
      redis.publish(key('media-p2p:v1:revoke:episode'), episode),
    ),
  );
}

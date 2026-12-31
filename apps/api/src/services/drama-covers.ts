import {
  changed,
  enqueueCacheInvalidation,
  query,
  transaction,
} from '@shortvideo/database';
import { key, redis } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import { coverProfiles } from '@shortvideo/contracts/cover-profiles';
import type { Actor, DramaCoverUpdate } from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import type { CreatorActor } from '../repositories/auth';
import {
  creatorKey,
  requireCreator,
  requireOwnedDrama,
} from './creator-studio';
import { idempotent } from './idempotency';
import { ApiError, conflict, requireRow } from '../errors';
import { invalidateCatalog } from './catalog-snapshot';
import { invalidateRankings } from './hulahoop';

export async function saveDramaCovers(
  actor: Actor | CreatorActor,
  requestId: string,
  dramaId: string,
  requestKey: string,
  input: DramaCoverUpdate,
) {
  const creator = actor.role === 'creator' ? actor : null;
  const result = await transaction(async (db) => {
    if (creator) await requireCreator(creator, db);
    const drama = creator
      ? await requireOwnedDrama(db, creator, dramaId, true)
      : requireRow(
          (
            await query<{ rowVersion: string }>(
              'SELECT row_version::text AS "rowVersion" FROM dramas WHERE id=$1 AND archived_at IS NULL FOR UPDATE',
              [dramaId],
              db,
            )
          )[0],
        );
    return idempotent(
      db,
      creator ? creatorKey(creator) : actor.id,
      'drama.covers:' + dramaId,
      requestKey,
      input,
      async () => {
        if (drama.rowVersion !== input.rowVersion) throw conflict();
        // Validate only the incoming assets. The untouched artwork may belong to
        // a different uploader (e.g. an operator supplied the featured image).
        const portrait = 'posterAssetId' in input ? input : null;
        const covers = {
          poster: portrait?.posterAssetId,
          ranking: portrait?.rankingAssetId,
          featured: input.featuredAssetId,
        };
        const ids = [
          ...new Set(
            [portrait?.sourceAssetId, ...Object.values(covers)].filter(
              (id) => id !== undefined,
            ),
          ),
        ];
        const assets = await query<{
          id: string;
          width: number;
          height: number;
        }>(
          `SELECT a.id,a.width,a.height FROM operation_assets a
           LEFT JOIN upload_sessions s ON s.id=a.upload_session_id
           WHERE a.id=ANY($1::uuid[]) AND a.status='ready'
             AND ($2::uuid IS NULL OR (s.creator_drama_id=$2 AND s.created_by_actor=$3))
           ORDER BY a.id FOR SHARE OF a`,
          [ids, creator ? dramaId : null, creator ? creatorKey(creator) : null],
          db,
        );
        if (assets.length !== ids.length)
          throw new ApiError(
            400,
            'INVALID_COVER',
            '请使用为当前剧目上传且已核验的图片',
          );
        for (const profile of coverProfiles) {
          const assetId = covers[profile.key];
          if (!assetId) continue;
          const asset = assets.find((a) => a.id === assetId);
          if (
            !asset ||
            asset.width !== profile.width ||
            asset.height !== profile.height
          )
            throw new ApiError(
              400,
              'INVALID_COVER_SIZE',
              profile.label + '须为 ' + profile.width + ' × ' + profile.height,
            );
        }
        const [row] = await query<{ id: string; rowVersion: string }>(
          `UPDATE dramas SET cover_source_asset_id=COALESCE($2,cover_source_asset_id),
             cover_asset_id=COALESCE($3,cover_asset_id),
             ranking_cover_asset_id=COALESCE($4,ranking_cover_asset_id),
             featured_cover_asset_id=COALESCE($5,featured_cover_asset_id),
             row_version=row_version+1,updated_at=now()
           WHERE id=$1 AND COALESCE($2,cover_source_asset_id) IS DISTINCT FROM COALESCE($5,featured_cover_asset_id)
           RETURNING id,row_version::text AS "rowVersion"`,
          [
            dramaId,
            portrait?.sourceAssetId ?? null,
            covers.poster ?? null,
            covers.ranking ?? null,
            covers.featured ?? null,
          ],
          db,
        );
        if (!row)
          throw new ApiError(400, 'INVALID_COVER', '精选图不能复用竖版原图');
        const homeRevision = await changed(db, 'home', 'default');
        await enqueueCacheInvalidation(db, 'drama', dramaId, row.rowVersion);
        await audit(
          db,
          actor,
          requestId,
          'drama.covers',
          'drama',
          dramaId,
          input,
        );
        return { ...row, homeRevision };
      },
    );
  });
  invalidateCatalog('home');
  invalidateRankings();
  await Promise.allSettled([
    advanceCacheRevision(redis, key('home:default'), result.homeRevision),
    advanceCacheRevision(redis, key('drama:' + dramaId), result.rowVersion),
  ]);
  return { id: result.id, rowVersion: result.rowVersion };
}

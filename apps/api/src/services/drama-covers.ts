import {
  changed,
  enqueueCacheInvalidation,
  query,
  transaction,
} from '@shortvideo/database';
import { key, redis } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import { coverProfiles } from '@shortvideo/contracts/cover-profiles';
import type { DramaCoverSet } from '@shortvideo/contracts/cover-profiles';
import type { Actor } from '@shortvideo/contracts';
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
  input: DramaCoverSet,
) {
  const creator = actor.role === 'creator' ? actor : null;
  const result = await transaction(async (db) => {
    if (creator) await requireCreator(creator, db);
    const drama = creator
      ? await requireOwnedDrama(db, creator, dramaId, true)
      : requireRow(
          (
            await query<{ rowVersion: string }>(
              'SELECT row_version::text AS "rowVersion" FROM dramas WHERE id=$1 FOR UPDATE',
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
        const ids = [
          input.sourceAssetId,
          input.posterAssetId,
          input.rankingAssetId,
          input.featuredAssetId,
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
        if (assets.length !== new Set(ids).size)
          throw new ApiError(
            400,
            'INVALID_COVER',
            '请使用为当前剧目上传且已核验的原图和裁剪图',
          );
        for (const profile of coverProfiles) {
          const assetId = input[`${profile.key}AssetId`];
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
        const row = requireRow(
          (
            await query<{ id: string; rowVersion: string }>(
              `UPDATE dramas SET cover_source_asset_id=$2,cover_asset_id=$3,
             ranking_cover_asset_id=$4,featured_cover_asset_id=$5,
             row_version=row_version+1,updated_at=now()
           WHERE id=$1 RETURNING id,row_version::text AS "rowVersion"`,
              [dramaId, ...ids],
              db,
            )
          )[0],
        );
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

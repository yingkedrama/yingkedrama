import {
  transaction,
  query,
  changed,
  enqueueCacheInvalidation,
} from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { key, redis, storage } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import type {
  Actor,
  Drama,
  Asset,
  Banner,
  DeletedEpisodeBatch,
  EpisodeUploadTarget,
} from '@shortvideo/contracts';
import type { z } from 'zod';
import {
  dramaInput,
  dramaSeriesStatusInput,
  episodeInput,
  episodeBatchInput,
  episodeEditInput,
  episodeDeleteInput,
  maxDramaEpisodes,
  maxEpisodeNo,
  bannerInput,
  categoryInput,
  recommendationInput,
} from '@shortvideo/contracts';
import * as repo from '../repositories/content';
import { activeCreator } from '../repositories/creators';
import { audit } from '../repositories/auth';
import { ApiError, conflict, requireRow } from '../errors';
import { idempotent } from './idempotency';
import { invalidateCatalog } from './catalog-snapshot';
import { assetUrl } from './asset-delivery';
import { invalidateCpRanking } from './hulahoop';

export async function signDrama<T extends repo.DramaRow>(
  row: T,
  display = false,
): Promise<
  Omit<
    T,
    'coverBucket' | 'coverKey' | 'coverHasDisplayImage' | 'coverHasCardImage'
  > &
    Drama
> {
  const {
    coverBucket,
    coverKey,
    coverHasDisplayImage,
    coverHasCardImage,
    ...rest
  } = row;
  return {
    ...rest,
    // Snapshots created before the migration can still be served until their TTL expires.
    seriesStatus:
      row.seriesStatus ??
      (row.episodeCount > 0 && row.publishedCount === row.episodeCount
        ? 'completed'
        : 'ongoing'),
    coverUrl:
      row.coverAssetId && coverBucket && coverKey
        ? await assetUrl(
            row.coverAssetId,
            coverBucket,
            coverKey,
            display && coverHasCardImage === true
              ? 'card'
              : display && coverHasDisplayImage === true,
          )
        : null,
  };
}
export async function signAsset(row: repo.AssetRow): Promise<Asset> {
  const { bucket, objectKey, ...rest } = row;
  return {
    ...rest,
    url:
      row.status === 'ready' ? await assetUrl(row.id, bucket, objectKey) : null,
  };
}
export async function signDramaEditor<T extends repo.DramaEditorRow>(row: T) {
  const { cpCoverBucket, cpCoverKey, ...drama } = row;
  return {
    ...(await signDrama(drama)),
    cpCoverUrl:
      drama.cpCoverAssetId && cpCoverBucket && cpCoverKey
        ? await assetUrl(drama.cpCoverAssetId, cpCoverBucket, cpCoverKey)
        : null,
  };
}
export async function signBanner(
  row: repo.BannerRow,
  display = false,
): Promise<Banner> {
  const { bucket, objectKey, hasDisplayImage, ...rest } = row;
  return {
    ...rest,
    imageUrl: await assetUrl(
      row.imageAssetId,
      bucket,
      objectKey,
      display && hasDisplayImage === true,
    ),
  };
}
async function verifyAssets(db: Db, coverId: string | null) {
  if (coverId) {
    const [a] = await query(
      "SELECT id FROM operation_assets WHERE id=$1 AND status='ready' FOR SHARE",
      [coverId],
      db,
    );
    if (!a) throw new ApiError(400, 'INVALID_COVER', '请选择可用封面');
  }
}
async function verifyCreator(db: Db, id: string | null) {
  if (id && !(await activeCreator(id, db)))
    throw new ApiError(
      409,
      'CREATOR_UNAVAILABLE',
      '请选择已开通创作者身份的正常账号',
    );
}
async function verifyCategory(db: Db, id: string | null) {
  if (id && !(await repo.enabledCategory(db, id)))
    throw new ApiError(409, 'CATEGORY_UNAVAILABLE', '请选择已启用的题材');
}
export async function createCategory(
  actor: Actor,
  requestId: string,
  requestKey: string,
  input: z.infer<typeof categoryInput>,
) {
  const { row, revision } = await transaction((db) =>
    idempotent(db, actor.id, 'category.create', requestKey, input, async () => {
      const row = requireRow(await repo.createCategory(db, input));
      const revision = await changed(db, 'categories', 'default');
      await audit(
        db,
        actor,
        requestId,
        'category.create',
        'category',
        row.id,
        input,
      );
      return { row, revision };
    }),
  );
  await advanceCacheRevision(redis, key('categories:default'), revision).catch(
    () => {},
  );
  invalidateCatalog('categories');
  return row;
}
export async function updateCategory(
  actor: Actor,
  requestId: string,
  id: string,
  version: string,
  input: z.infer<typeof categoryInput>,
) {
  const { row, revision, homeRevision } = await transaction(async (db) => {
    const row = await repo.updateCategory(db, id, version, input);
    if (!row) throw conflict();
    const revision = await changed(db, 'categories', 'default');
    const homeRevision = await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'category.update', 'category', id, input);
    return { row, revision, homeRevision };
  });
  await Promise.allSettled([
    advanceCacheRevision(redis, key('categories:default'), revision),
    advanceCacheRevision(redis, key('home:default'), homeRevision),
  ]);
  invalidateCatalog('categories');
  invalidateCatalog('home');
  return row;
}
export async function createDrama(
  actor: Actor,
  requestId: string,
  key: string,
  input: z.infer<typeof dramaInput>,
) {
  return transaction((db) =>
    idempotent(db, actor.id, 'drama.create', key, input, async () => {
      await verifyAssets(db, input.coverAssetId);
      await verifyCategory(db, input.categoryId);
      const creatorUserId = input.creatorUserId ?? null;
      const cpCover = input.cpName ? (input.cpCoverAssetId ?? null) : null;
      await verifyAssets(db, cpCover);
      await verifyCreator(db, creatorUserId);
      const row = requireRow(
        (
          await query<{ id: string }>(
            `INSERT INTO dramas(title,summary,category_id,cover_asset_id,creator_user_id,creator_bound_at,cp_name,cp_cover_asset_id)
             VALUES($1,$2,$3,$4,$5,CASE WHEN $5::uuid IS NOT NULL THEN now() END,$6,$7) RETURNING id`,
            [
              input.title,
              input.summary,
              input.categoryId,
              input.coverAssetId,
              creatorUserId,
              input.cpName ?? null,
              cpCover,
            ],
            db,
          )
        )[0],
      );
      await audit(db, actor, requestId, 'drama.create', 'drama', row.id, {
        creatorUserId,
      });
      return row;
    }),
  );
}
export async function updateDrama(
  actor: Actor,
  requestId: string,
  id: string,
  version: string,
  input: z.infer<typeof dramaInput>,
) {
  const { row, cpChanged } = await transaction(async (db) => {
    const binding = await repo.lockDramaBinding(db, id, version);
    if (!binding) throw conflict();
    const cpName = input.cpName === undefined ? binding.cpName : input.cpName;
    const cpCover = cpName
      ? input.cpCoverAssetId === undefined
        ? binding.cpCoverAssetId
        : input.cpCoverAssetId
      : null;
    if (cpCover !== binding.cpCoverAssetId) await verifyAssets(db, cpCover);
    const cpChanged =
      cpName !== binding.cpName || cpCover !== binding.cpCoverAssetId;
    if (input.categoryId !== binding.categoryId)
      await verifyCategory(db, input.categoryId);
    const creatorUserId =
      input.creatorUserId === undefined
        ? binding.creatorUserId
        : input.creatorUserId;
    const creatorChanged = creatorUserId !== binding.creatorUserId;
    if (creatorChanged) {
      if (binding.locked)
        throw new ApiError(
          409,
          'CREATOR_BINDING_LOCKED',
          '剧目已申请原片上传或已发布，无法更改创作者',
        );
      await verifyCreator(db, creatorUserId);
    }
    await verifyAssets(db, input.coverAssetId);
    const [row] = await query<{ id: string }>(
      `UPDATE dramas SET title=$2,summary=$3,category_id=$4,cover_asset_id=$5,
       creator_user_id=$6,creator_bound_at=CASE
         WHEN $6::uuid IS NULL THEN NULL WHEN $7 THEN clock_timestamp() ELSE creator_bound_at END,
       cp_name=$8,cp_cover_asset_id=$9,row_version=row_version+1,updated_at=now() WHERE id=$1 RETURNING id`,
      [
        id,
        input.title,
        input.summary,
        input.categoryId,
        input.coverAssetId,
        creatorUserId,
        creatorChanged,
        cpName,
        cpCover,
      ],
      db,
    );
    if (!row) throw conflict();
    await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'drama.update', 'drama', id, {
      ...(creatorChanged
        ? { previousCreatorUserId: binding.creatorUserId, creatorUserId }
        : {}),
      ...(cpChanged ? { cpName, cpCoverAssetId: cpCover } : {}),
    });
    return { row, cpChanged };
  });
  if (cpChanged) invalidateCpRanking();
  return row;
}
export async function updateDramaSeriesStatus(
  actor: Actor,
  requestId: string,
  id: string,
  input: z.infer<typeof dramaSeriesStatusInput>,
) {
  const { row, homeRevision } = await transaction(async (db) => {
    const row = await repo.updateDramaSeriesStatus(
      db,
      id,
      input.rowVersion,
      input.seriesStatus,
    );
    if (!row) throw conflict();
    await enqueueCacheInvalidation(db, 'drama', id, row.rowVersion);
    const homeRevision = await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'drama.series_status', 'drama', id, {
      seriesStatus: row.seriesStatus,
    });
    return { row, homeRevision };
  });
  await Promise.allSettled([
    advanceCacheRevision(redis, key('drama:' + id), row.rowVersion),
    advanceCacheRevision(redis, key('home:default'), homeRevision),
  ]);
  return row;
}
export async function createEpisode(
  actor: Actor,
  requestId: string,
  dramaId: string,
  key: string,
  input: z.infer<typeof episodeInput>,
) {
  return transaction((db) =>
    idempotent(
      db,
      actor.id,
      'episode.create:' + dramaId,
      key,
      input,
      async () => {
        await repo.lockEpisodeList(db, dramaId);
        requireRow(await repo.episodeListBounds(db, dramaId));
        const [row] = await repo.insertEpisodes(db, dramaId, [input]);
        const { id } = requireRow(row);
        await audit(db, actor, requestId, 'episode.create', 'episode', id);
        return { id };
      },
    ),
  );
}
export async function appendEpisodes(
  db: Db,
  dramaId: string,
  titles: string[],
) {
  const { count, lastEpisodeNo } = requireRow(
    await repo.episodeListBounds(db, dramaId),
  );
  if (
    count + titles.length > maxDramaEpisodes ||
    lastEpisodeNo + titles.length > maxEpisodeNo
  )
    throw new ApiError(
      409,
      'EPISODE_LIMIT',
      '本剧剩余可追加的集数不足，请减少本批分集数',
    );
  const episodes = await repo.insertEpisodes(
    db,
    dramaId,
    titles.map((title, index) => ({
      episodeNo: lastEpisodeNo + 1 + index,
      title,
    })),
  );
  return episodes.map(({ id, episodeNo }) => ({ id, episodeNo }));
}

// The caller holds the drama's episode-list lock for validation and insertion.
export async function resolveEpisodeBatch(
  db: Db,
  dramaId: string,
  input: z.infer<typeof episodeBatchInput>,
) {
  if ('titles' in input) return appendEpisodes(db, dramaId, input.titles);
  const { count } = requireRow(await repo.episodeListBounds(db, dramaId));
  const additions = input.entries.filter(({ target }) => target === null);
  if (additions.length && count + additions.length > maxDramaEpisodes)
    throw new ApiError(
      409,
      'EPISODE_LIMIT',
      '剩余可新建的分集数不足，请减少本批新建分集数',
    );

  const current = await repo.episodesForUpload(
    db,
    dramaId,
    input.entries.map(({ episodeNo }) => episodeNo),
  );
  const byNumber = new Map(
    current.map((episode) => [episode.episodeNo, episode]),
  );
  const resolved = new Map<number, EpisodeUploadTarget>();
  for (const { episodeNo, target } of input.entries) {
    const currentEpisode = byNumber.get(episodeNo);
    if (!target) {
      if (currentEpisode) throw conflict();
      continue;
    }
    if (
      !currentEpisode ||
      currentEpisode.id !== target.id.toLowerCase() ||
      currentEpisode.rowVersion !== target.rowVersion
    )
      throw conflict();
    if (currentEpisode.hasMedia && !target.replaceMedia)
      throw new ApiError(
        409,
        'EPISODE_HAS_MEDIA',
        '请确认已有视频的分集将提交新版',
      );
    const { id, rowVersion } = currentEpisode;
    resolved.set(episodeNo, { id, episodeNo, rowVersion });
  }
  if (additions.length)
    for (const episode of await repo.insertEpisodes(db, dramaId, additions))
      resolved.set(episode.episodeNo, episode);
  return input.entries.map(({ episodeNo }) =>
    requireRow(resolved.get(episodeNo)),
  );
}

export async function createEpisodeBatch(
  actor: Actor,
  requestId: string,
  dramaId: string,
  requestKey: string,
  input: z.infer<typeof episodeBatchInput>,
) {
  return transaction((db) =>
    idempotent(
      db,
      actor.id,
      'episode.batch:' + dramaId,
      requestKey,
      input,
      async () => {
        await repo.lockEpisodeList(db, dramaId);
        const episodes = await resolveEpisodeBatch(db, dramaId, input);
        await audit(db, actor, requestId, 'episode.batch', 'drama', dramaId, {
          episodes,
        });
        return { episodes };
      },
    ),
  );
}
export async function editEpisodeList(
  actor: Actor,
  requestId: string,
  dramaId: string,
  input: z.infer<typeof episodeEditInput>,
) {
  const { updatedCount, revision } = await transaction(async (db) => {
    await repo.lockEpisodeList(db, dramaId);
    const current = await repo.episodesForEdit(db, dramaId);
    const versions = new Map(current.map((e) => [e.id, e.rowVersion]));
    if (
      input.episodes.length !== current.length ||
      input.episodes.some(
        (e) => versions.get(e.id.toLowerCase()) !== e.rowVersion,
      )
    )
      throw conflict();
    const updated = await repo.editEpisodes(
      db,
      dramaId,
      input.episodes,
      current.map((e) => e.episodeNo),
    );
    if (!updated.length) return { updatedCount: 0, revision: null };
    const revision = await changed(db, 'episodes', dramaId);
    await audit(db, actor, requestId, 'episode.edit', 'drama', dramaId, {
      episodes: updated,
    });
    return { updatedCount: updated.length, revision };
  });
  if (revision)
    await advanceCacheRevision(
      redis,
      key('episodes:' + dramaId),
      revision,
    ).catch(() => {});
  return { updatedCount };
}
export async function deleteEpisodeBatch(
  actor: Actor,
  requestId: string,
  dramaId: string,
  requestKey: string,
  input: z.infer<typeof episodeDeleteInput>,
): Promise<DeletedEpisodeBatch> {
  const { result, dramaRevision, episodeRevision, homeRevision } =
    await transaction((db) =>
      idempotent(
        db,
        actor.id,
        'episode.delete:' + dramaId,
        requestKey,
        input,
        async () => {
          await repo.lockEpisodeList(db, dramaId);
          const ids = input.episodes.map((episode) => episode.id.toLowerCase());
          const current = await repo.lockEpisodesForDeletion(db, dramaId, ids);
          const versions = new Map(
            current.map((episode) => [episode.id, episode.rowVersion]),
          );
          if (
            input.episodes.some(
              (episode) =>
                versions.get(episode.id.toLowerCase()) !== episode.rowVersion,
            )
          )
            throw conflict();
          const removedPublished = current.some(
            (episode) => episode.status === 'published',
          );
          if (
            removedPublished &&
            !actor.permissions.includes('content:publish')
          )
            throw new ApiError(403, 'FORBIDDEN', '删除已发布分集需要发布权限');

          await repo.archiveEpisodes(db, ids);
          const renumbered = await repo.compactEpisodeNumbers(db, dramaId);
          const drama = requireRow(
            await repo.refreshDramaAfterEpisodeDeletion(
              db,
              dramaId,
              removedPublished,
            ),
          );
          const episodeRevision = await changed(db, 'episodes', dramaId);
          const homeRevision = await changed(db, 'home', 'default');
          await enqueueCacheInvalidation(
            db,
            'drama',
            dramaId,
            drama.rowVersion,
          );
          await audit(
            db,
            actor,
            requestId,
            'episode.delete',
            'drama',
            dramaId,
            {
              deleted: current.map(({ id, episodeNo }) => ({ id, episodeNo })),
              renumbered,
              dramaOffline: drama.dramaOffline,
            },
          );
          return {
            result: {
              deletedCount: current.length,
              dramaOffline: drama.dramaOffline,
            },
            dramaRevision: drama.rowVersion,
            episodeRevision,
            homeRevision,
          };
        },
      ),
    );
  await Promise.allSettled([
    advanceCacheRevision(redis, key('drama:' + dramaId), dramaRevision),
    advanceCacheRevision(redis, key('episodes:' + dramaId), episodeRevision),
    advanceCacheRevision(redis, key('home:default'), homeRevision),
  ]);
  invalidateCatalog('home');
  return result;
}
export async function publishEpisode(
  actor: Actor,
  requestId: string,
  id: string,
  key: string,
  input: {
    rowVersion: string;
    versionId: string;
    checks: boolean[];
    note: string;
  },
) {
  if (input.checks.length !== 4 || input.checks.some((v) => !v))
    throw new ApiError(400, 'REVIEW_REQUIRED', '请先完成四项验收');
  const [output] = await query<{ bucket: string; object_key: string }>(
    "SELECT o.bucket,o.object_key FROM media_outputs o JOIN media_hls h ON h.media_version_id=o.media_version_id WHERE o.media_version_id=$1 AND o.format='hls' LIMIT 1",
    [input.versionId],
  );
  if (!output) throw new ApiError(409, 'MEDIA_NOT_READY', '成片尚未就绪');
  await storage.head(output.bucket, output.object_key);
  return transaction((db) =>
    idempotent(db, actor.id, 'episode.publish:' + id, key, input, async () => {
      const e = requireRow(
        (
          await query<{
            drama_id: string;
            row_version: string;
            pending_media_asset_id: string | null;
            media_asset_id: string | null;
          }>(
            'SELECT drama_id,row_version::text,pending_media_asset_id,media_asset_id FROM episodes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
            [id],
            db,
          )
        )[0],
      );
      if (e.row_version !== input.rowVersion) throw conflict();
      const v = requireRow(
        (
          await query<{ media_asset_id: string }>(
            `SELECT v.media_asset_id FROM media_versions v JOIN media_outputs o ON o.media_version_id=v.id JOIN media_hls h ON h.media_version_id=v.id WHERE v.id=$1 AND v.status='ready' AND v.media_asset_id=$2 AND o.format='hls' FOR SHARE OF v`,
            [input.versionId, e.pending_media_asset_id ?? e.media_asset_id],
            db,
          )
        )[0],
        '请选择当前待验收版本',
      );
      const d = requireRow(
        (
          await query<{ cover_asset_id: string | null }>(
            'SELECT cover_asset_id FROM dramas WHERE id=$1 FOR UPDATE',
            [e.drama_id],
            db,
          )
        )[0],
      );
      if (!d.cover_asset_id)
        throw new ApiError(409, 'COVER_REQUIRED', '请先为剧目设置封面');
      await verifyAssets(db, d.cover_asset_id);
      await db.query(
        `UPDATE episodes SET media_asset_id=$2,active_media_version_id=$3,pending_media_asset_id=NULL,status='published',published_at=now(),row_version=row_version+1,updated_at=now() WHERE id=$1`,
        [id, v.media_asset_id, input.versionId],
      );
      await db.query(
        `UPDATE dramas SET status='published',published_at=COALESCE(published_at,now()),row_version=row_version+1,updated_at=now() WHERE id=$1`,
        [e.drama_id],
      );
      await changed(db, 'home', 'default');
      await changed(db, 'episodes', e.drama_id);
      await audit(db, actor, requestId, 'episode.publish', 'episode', id, {
        versionId: input.versionId,
        note: input.note,
      });
      return { id };
    }),
  );
}
export async function offlineDrama(
  actor: Actor,
  requestId: string,
  id: string,
  rowVersion: string,
) {
  return transaction(async (db) => {
    const [d] = await query<{ id: string }>(
      `UPDATE dramas SET status='offline',row_version=row_version+1,updated_at=now() WHERE id=$1 AND row_version=$2 RETURNING id`,
      [id, rowVersion],
      db,
    );
    if (!d) throw conflict();
    await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'drama.offline', 'drama', id);
    return d;
  });
}
export async function saveBanner(
  actor: Actor,
  requestId: string,
  id: string | null,
  rowVersion: string | null,
  input: z.infer<typeof bannerInput>,
) {
  return transaction(async (db) => {
    await verifyAssets(db, input.imageAssetId);
    const d = requireRow(await repo.dramaById(input.targetDramaId, db));
    if (input.status === 'enabled' && d.status !== 'published')
      throw new ApiError(
        409,
        'TARGET_NOT_PUBLISHED',
        '启用轮播前请先发布目标剧目',
      );
    const values = [
      input.title,
      input.imageAssetId,
      input.targetDramaId,
      input.sortOrder,
      input.startsAt,
      input.endsAt,
      input.status,
    ];
    const [b] = id
      ? await query<{ id: string }>(
          `UPDATE banners SET title=$1,image_asset_id=$2,target_drama_id=$3,sort_order=$4,starts_at=$5,ends_at=$6,status=$7,row_version=row_version+1,updated_at=now() WHERE id=$8 AND row_version=$9 RETURNING id`,
          [...values, id, rowVersion],
          db,
        )
      : await query<{ id: string }>(
          `INSERT INTO banners(title,image_asset_id,target_drama_id,sort_order,starts_at,ends_at,status,placement,target_type) VALUES($1,$2,$3,$4,$5,$6,$7,'home','drama') RETURNING id`,
          values,
          db,
        );
    if (!b) throw conflict();
    await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'banner.save', 'banner', b.id);
    return b;
  });
}
export async function saveRecommendation(
  actor: Actor,
  requestId: string,
  id: string,
  input: z.infer<typeof recommendationInput>,
) {
  return transaction(async (db) => {
    const ids = [...new Set(input.dramaIds)];
    const valid = await query<{ id: string }>(
      `SELECT id FROM dramas WHERE id=ANY($1::uuid[]) AND status='published' FOR SHARE`,
      [ids],
      db,
    );
    if (valid.length !== ids.length)
      throw new ApiError(
        400,
        'INVALID_RECOMMENDATION',
        '推荐项只能选择已发布剧目',
      );
    const [s] = await query<{ id: string }>(
      `UPDATE recommendation_slots SET title=$2,enabled=$3,row_version=row_version+1,updated_at=now() WHERE id=$1 AND row_version=$4 RETURNING id`,
      [id, input.title, input.enabled, input.rowVersion],
      db,
    );
    if (!s) throw conflict();
    await db.query('DELETE FROM recommendation_items WHERE slot_id=$1', [id]);
    await db.query(
      'INSERT INTO recommendation_items(slot_id,drama_id,sort_order) SELECT $1,id,ord-1 FROM unnest($2::uuid[]) WITH ORDINALITY AS v(id,ord)',
      [id, ids],
    );
    await changed(db, 'home', 'default');
    await audit(db, actor, requestId, 'recommendation.save', 'slot', id);
    return s;
  });
}

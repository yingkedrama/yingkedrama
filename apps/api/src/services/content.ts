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
  CatalogPage,
  Drama,
  Asset,
  Banner,
  DeletedEpisodeBatch,
  EpisodeUploadTarget,
  ReturnedEpisode,
} from '@shortvideo/contracts';
import {
  isFeaturedCover,
  isPortraitCover,
} from '@shortvideo/contracts/cover-profiles';
import type { z } from 'zod';
import {
  catalogQuery,
  dramaInput,
  draftArchiveInput,
  dramaSeriesStatusInput,
  episodeInput,
  episodeBatchInput,
  episodeEditInput,
  episodeDeleteInput,
  episodeReturnInput,
  maxDramaEpisodes,
  maxEpisodeNo,
  bannerInput,
  categoryInput,
  recommendationInput,
} from '@shortvideo/contracts';
import * as repo from '../repositories/content';
import { syncDramaPricing } from '../repositories/drama-pricing';
import { activeCreator } from '../repositories/creators';
import type { CreatorActor } from '../repositories/auth';
import { audit } from '../repositories/auth';
import { ApiError, conflict, requireRow } from '../errors';
import { idempotent } from './idempotency';
import { invalidateCatalog } from './catalog-snapshot';
import { assetUrl } from './asset-delivery';
import { dramaCast, saveDramaCast } from './drama-cast';
import { invalidateCpRanking, invalidateRankings } from './hulahoop';

export async function catalog(
  filters: z.infer<typeof catalogQuery>,
  likedBy?: string,
): Promise<CatalogPage> {
  const rows = await repo.dramas({ ...filters, likedBy }, true);
  const items = rows.slice(0, filters.limit);
  const term = filters.q.trim();
  const includeCreators =
    !likedBy &&
    !filters.cursor &&
    !filters.categoryId &&
    !filters.era &&
    !filters.plot &&
    (!filters.series || filters.series === 'all') &&
    term.length > 0;
  return {
    items: await Promise.all(items.map((row) => signDrama(row, true))),
    nextCursor: rows.length > filters.limit ? (items.at(-1)?.id ?? null) : null,
    ...(includeCreators ? { creators: await repo.matchingCreators(term) } : {}),
  };
}

export async function signDrama<T extends repo.DramaRow>(
  row: T,
  display = false,
): Promise<
  Omit<
    T,
    | 'featuredCover'
    | 'coverBucket'
    | 'coverKey'
    | 'coverHasDisplayImage'
    | 'coverHasCardImage'
  > &
    Drama
> {
  const {
    featuredCover,
    coverBucket,
    coverKey,
    coverHasDisplayImage,
    coverHasCardImage,
    ...rest
  } = row;
  return {
    ...rest,
    featuredCoverUrl: featuredCover
      ? await assetUrl(
          featuredCover.id,
          featuredCover.bucket,
          featuredCover.objectKey,
          display && featuredCover.hasDisplayImage === true,
        )
      : null,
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
export async function signDramaEditor<T extends repo.DramaEditorRow>(
  row: T,
  creatorId?: string,
) {
  const { cpCoverBucket, cpCoverKey, sourceCover, rankingCover, ...drama } =
    await signDrama(row);
  return {
    ...drama,
    cast: await dramaCast(row.id, creatorId ? { creatorId } : 'admin'),
    coverSourceAssetId: sourceCover?.id ?? null,
    rankingCoverAssetId: rankingCover?.id ?? null,
    featuredCoverAssetId: row.featuredCover?.id ?? null,
    coverSourceUrl: sourceCover
      ? await assetUrl(
          sourceCover.id,
          sourceCover.bucket,
          sourceCover.objectKey,
        )
      : null,
    rankingCoverUrl: rankingCover
      ? await assetUrl(
          rankingCover.id,
          rankingCover.bucket,
          rankingCover.objectKey,
        )
      : null,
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
  const { featuredCover, bucket, objectKey, hasDisplayImage, ...rest } = row;
  if (display && featuredCover)
    return {
      ...rest,
      imageAssetId: featuredCover.id,
      imageUrl: await assetUrl(
        featuredCover.id,
        featuredCover.bucket,
        featuredCover.objectKey,
        featuredCover.hasDisplayImage === true,
      ),
    };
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
export function requirePortraitCover(asset: { width: number; height: number }) {
  if (!isPortraitCover(asset))
    throw new ApiError(400, 'INVALID_COVER_SIZE', '请使用 3:4 竖版封面');
}
async function verifyAssets(
  db: Db,
  coverId: string | null,
  requirePortrait = false,
) {
  if (coverId) {
    const [a] = await query<{ width: number; height: number }>(
      "SELECT width,height FROM operation_assets WHERE id=$1 AND status='ready' FOR SHARE",
      [coverId],
      db,
    );
    if (!a) throw new ApiError(400, 'INVALID_COVER', '请选择可用封面');
    if (requirePortrait) requirePortraitCover(a);
    return a;
  }
  return null;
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
      await verifyAssets(db, input.coverAssetId, true);
      await verifyCategory(db, input.categoryId);
      const creatorUserId = input.creatorUserId ?? null;
      const cpCover = input.cpName ? (input.cpCoverAssetId ?? null) : null;
      await verifyAssets(db, cpCover, true);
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
      if (input.cast) await saveDramaCast(db, row.id, input.cast);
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
  const result = await transaction(async (db) => {
    const binding = await repo.lockDramaBinding(db, id, version);
    if (!binding) throw conflict();
    const cpName = input.cpName === undefined ? binding.cpName : input.cpName;
    const cpCover = cpName
      ? input.cpCoverAssetId === undefined
        ? binding.cpCoverAssetId
        : input.cpCoverAssetId
      : null;
    if (cpCover !== binding.cpCoverAssetId)
      await verifyAssets(db, cpCover, true);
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
    const coverChanged = input.coverAssetId !== binding.coverAssetId;
    await verifyAssets(db, input.coverAssetId, coverChanged);
    const [row] = await query<{ id: string; rowVersion: string }>(
      `UPDATE dramas SET title=$2,summary=$3,category_id=$4,cover_asset_id=$5,
       cover_source_asset_id=CASE WHEN cover_asset_id IS DISTINCT FROM $5 THEN NULL ELSE cover_source_asset_id END,
       ranking_cover_asset_id=CASE WHEN cover_asset_id IS DISTINCT FROM $5 THEN NULL ELSE ranking_cover_asset_id END,
       creator_user_id=$6,creator_bound_at=CASE
         WHEN $6::uuid IS NULL THEN NULL WHEN $7 THEN clock_timestamp() ELSE creator_bound_at END,
       cp_name=$8,cp_cover_asset_id=$9,row_version=row_version+1,updated_at=now() WHERE id=$1 RETURNING id,row_version::text AS "rowVersion"`,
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
    if (input.cast) await saveDramaCast(db, id, input.cast);
    const homeRevision = await changed(db, 'home', 'default');
    if (coverChanged)
      await enqueueCacheInvalidation(db, 'drama', id, row.rowVersion);
    await audit(db, actor, requestId, 'drama.update', 'drama', id, {
      ...(creatorChanged
        ? { previousCreatorUserId: binding.creatorUserId, creatorUserId }
        : {}),
      ...(cpChanged ? { cpName, cpCoverAssetId: cpCover } : {}),
    });
    return { row, cpChanged, coverChanged, homeRevision };
  });
  const { row, cpChanged, coverChanged, homeRevision } = result;
  if (coverChanged) {
    invalidateRankings();
    invalidateCatalog('home');
    await Promise.allSettled([
      advanceCacheRevision(redis, key('drama:' + id), row.rowVersion),
      advanceCacheRevision(redis, key('home:default'), homeRevision),
    ]);
  } else if (cpChanged || input.cast) invalidateCpRanking();
  return { id: row.id };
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
        await syncDramaPricing(db, dramaId);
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
  await syncDramaPricing(db, dramaId);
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
  if (additions.length) {
    for (const episode of await repo.insertEpisodes(db, dramaId, additions))
      resolved.set(episode.episodeNo, episode);
    await syncDramaPricing(db, dramaId);
  }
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
    await syncDramaPricing(db, dramaId);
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
          await syncDramaPricing(db, dramaId);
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
async function publicationRevisions(
  db: Db,
  dramaId: string,
  rowVersion: string,
) {
  await enqueueCacheInvalidation(db, 'drama', dramaId, rowVersion);
  return {
    dramaId,
    dramaRevision: rowVersion,
    episodeRevision: await changed(db, 'episodes', dramaId),
    homeRevision: await changed(db, 'home', 'default'),
  };
}

async function refreshPublicationCache(
  revisions: Awaited<ReturnType<typeof publicationRevisions>>,
) {
  const { dramaId, dramaRevision, episodeRevision, homeRevision } = revisions;
  invalidateCatalog('home');
  invalidateCpRanking();
  await Promise.allSettled([
    advanceCacheRevision(redis, key('drama:' + dramaId), dramaRevision),
    advanceCacheRevision(redis, key('episodes:' + dramaId), episodeRevision),
    advanceCacheRevision(redis, key('home:default'), homeRevision),
  ]);
}

async function activateEpisode(
  db: Db,
  id: string,
  dramaId: string,
  assetId: string,
  versionId: string,
  status: Drama['status'],
) {
  await repo.setEpisodePublished(db, id, assetId, versionId);
  const updated = requireRow(
    await repo.setDramaPublication(
      db,
      dramaId,
      status === 'offline' ? 'offline' : 'published',
    ),
  );

  return publicationRevisions(db, dramaId, updated.rowVersion);
}

// A short database lease avoids holding a transaction across object storage I/O.
export async function publishDueEpisodes(episodeId?: string) {
  const jobs = await repo.duePublications(episodeId);
  const results = await Promise.allSettled(
    jobs.map(async (job) => {
      const [output] = await query<{ bucket: string; object_key: string }>(
        "SELECT bucket,object_key FROM media_outputs WHERE media_version_id=$1 AND format='hls' LIMIT 1",
        [job.versionId],
      );
      if (!output) throw conflict();
      await storage.head(output.bucket, output.object_key);
      const revisions = await transaction(async (db) => {
        const episode = requireRow(await repo.lockEpisodeForReview(db, job.id));
        if (
          episode.rowVersion !== job.rowVersion ||
          episode.future ||
          episode.approvedVersionId !== job.versionId ||
          episode.candidateVersionId !== job.versionId
        )
          throw conflict();
        const drama = requireRow(
          await repo.lockDramaForPublication(db, episode.dramaId),
        );
        const version = requireRow(
          await repo.readyPublicationVersion(db, job.versionId),
        );
        if (!drama.coverAssetId) throw conflict();
        await verifyAssets(db, drama.coverAssetId);
        const changes = await activateEpisode(
          db,
          job.id,
          episode.dramaId,
          version.assetId,
          job.versionId,
          drama.status,
        );
        await audit(
          db,
          { role: 'system' },
          crypto.randomUUID(),
          'episode.schedule.publish',
          'episode',
          job.id,
          { versionId: job.versionId },
        );
        return changes;
      });
      await refreshPublicationCache(revisions);
    }),
  );
  return {
    claimed: jobs.length,
    published: results.filter((r) => r.status === 'fulfilled').length,
  };
}

export async function publishEpisode(
  actor: Actor,
  requestId: string,
  id: string,
  requestKey: string,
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
  const { revisions } = await transaction((db) =>
    idempotent(
      db,
      actor.id,
      'episode.publish:' + id,
      requestKey,
      input,
      async () => {
        const episode = requireRow(await repo.lockEpisodeForReview(db, id));
        if (episode.rowVersion !== input.rowVersion) throw conflict();
        if (
          episode.candidateVersionId !== input.versionId ||
          (episode.status === 'published' &&
            episode.activeVersionId === input.versionId)
        )
          throw new ApiError(
            409,
            'REVIEW_VERSION_CHANGED',
            '请选择当前待验收版本',
          );
        const drama = requireRow(
          await repo.lockDramaForPublication(db, episode.dramaId),
        );
        const version = await repo.readyPublicationVersion(db, input.versionId);
        if (!version)
          throw new ApiError(409, 'MEDIA_NOT_READY', '成片尚未就绪');
        if (!drama.coverAssetId)
          throw new ApiError(409, 'COVER_REQUIRED', '请先为剧目设置封面');
        await verifyAssets(db, drama.coverAssetId);
        if (episode.approvedVersionId === input.versionId) throw conflict();
        if (episode.future) {
          await db.query(
            'UPDATE episodes SET approved_version_id=$2,row_version=row_version+1,updated_at=now(),publication_retry_at=NULL WHERE id=$1',
            [id, input.versionId],
          );
          await audit(
            db,
            actor,
            requestId,
            'episode.schedule.approve',
            'episode',
            id,
            {
              versionId: input.versionId,
              scheduledAt: episode.scheduledAt,
              note: input.note,
            },
          );
          return { id, revisions: null };
        }
        const revisions = await activateEpisode(
          db,
          id,
          episode.dramaId,
          version.assetId,
          input.versionId,
          drama.status,
        );
        await audit(db, actor, requestId, 'episode.publish', 'episode', id, {
          versionId: input.versionId,
          note: input.note,
        });
        return {
          id,
          revisions,
        };
      },
    ),
  );
  // Older idempotency records contain only the episode ID.
  if (revisions) await refreshPublicationCache(revisions);
  return { id };
}

export async function returnEpisode(
  actor: Actor,
  requestId: string,
  id: string,
  requestKey: string,
  input: z.infer<typeof episodeReturnInput>,
): Promise<ReturnedEpisode> {
  const { result, revisions } = await transaction((db) =>
    idempotent(
      db,
      actor.id,
      'episode.return:' + id,
      requestKey,
      input,
      async () => {
        const episode = requireRow(await repo.lockEpisodeForReview(db, id));
        if (episode.rowVersion !== input.rowVersion) throw conflict();
        const active = episode.activeVersionId === input.versionId;
        if (!active && episode.candidateVersionId !== input.versionId)
          throw new ApiError(
            409,
            'REVIEW_VERSION_CHANGED',
            '视频版本已变化，请刷新后重试',
          );
        const drama = requireRow(
          await repo.lockDramaForPublication(db, episode.dramaId),
        );
        if (
          !(await repo.revokeReviewVersion(db, input.versionId, input.reason))
        )
          throw new ApiError(
            409,
            'MEDIA_NOT_READY',
            '只有已处理完成的成片可以打回',
          );
        await repo.recordEpisodeReturn(db, id, active);
        const dramaOffline =
          active &&
          drama.status === 'published' &&
          !(await repo.hasPublishedEpisode(db, episode.dramaId));
        const updated = requireRow(
          await repo.setDramaPublication(
            db,
            episode.dramaId,
            dramaOffline ? 'offline' : drama.status,
          ),
        );
        await audit(db, actor, requestId, 'episode.return', 'episode', id, {
          versionId: input.versionId,
          reason: input.reason,
          active,
          dramaOffline,
        });
        return {
          result: { id, dramaOffline },
          revisions: await publicationRevisions(
            db,
            episode.dramaId,
            updated.rowVersion,
          ),
        };
      },
    ),
  );
  await refreshPublicationCache(revisions);
  return result;
}

export async function changeDraftArchive(
  actor: Actor | CreatorActor,
  requestId: string,
  id: string,
  requestKey: string,
  input: z.infer<typeof draftArchiveInput>,
  action: 'archive' | 'recover',
) {
  const creator = actor.role === 'creator' ? actor : null;
  const archive = action === 'archive';
  const revisions = await transaction(async (db) => {
    if (creator && (!archive || !(await activeCreator(creator.id, db))))
      throw new ApiError(403, 'FORBIDDEN', '没有执行此操作的权限');
    await repo.lockEpisodeList(db, id);
    const row = requireRow(
      await repo.lockArchiveDraft(db, id, creator?.id ?? null),
      '剧目不存在',
    );
    return idempotent(
      db,
      creator ? 'creator:' + creator.id : actor.id,
      'drama.' + action + ':' + id,
      requestKey,
      input,
      async () => {
        if (row.rowVersion !== input.rowVersion || row.archived === archive)
          throw conflict();
        if (!row.draft)
          throw new ApiError(409, 'DRAFT_REQUIRED', '仅可删除从未发布的草稿');
        if (archive) {
          const blockers = requireRow(
            await repo.archiveBlockers(db, id).catch((error: unknown) => {
              if (
                error instanceof Error &&
                'code' in error &&
                error.code === '55P03'
              )
                throw conflict();
              throw error;
            }),
          );
          if (blockers.history)
            throw new ApiError(
              409,
              'DRAFT_HAS_HISTORY',
              '存在发布、订单或打榜记录，不能删除',
            );
          if (blockers.approved)
            throw new ApiError(
              409,
              'DRAFT_SCHEDULED',
              '请先取消已通过验收的定时发布',
            );
          if (blockers.quote)
            throw new ApiError(
              409,
              'DRAFT_PENDING_QUOTE',
              '请先处理待审核的报价',
            );
          if (blockers.processing)
            throw new ApiError(
              409,
              'DRAFT_MEDIA_BUSY',
              '请在上传、转码或付费切换任务结束后重试。未完成的上传也可等到过期',
            );
        }
        const { drama, count } = await repo.setDraftArchive(db, id, archive);
        if (count !== input.episodeCount) throw conflict();
        await audit(db, actor, requestId, 'drama.' + action, 'drama', id, {
          episodeCount: count,
        });
        return publicationRevisions(db, id, requireRow(drama).rowVersion);
      },
    );
  });
  await refreshPublicationCache(revisions);
  return { id, rowVersion: revisions.dramaRevision };
}

export async function changeDramaAvailability(
  actor: Actor,
  requestId: string,
  id: string,
  rowVersion: string,
  status: 'offline' | 'published',
) {
  const revisions = await transaction(async (db) => {
    const drama = requireRow(await repo.lockDramaForPublication(db, id));
    if (drama.rowVersion !== rowVersion) throw conflict();
    if (status === 'offline' && drama.status !== 'published')
      throw new ApiError(409, 'DRAMA_NOT_PUBLISHED', '该剧目当前未上架');
    if (status === 'published') {
      if (drama.status !== 'offline')
        throw new ApiError(
          409,
          'DRAMA_NOT_OFFLINE',
          '只有已下架剧目可以重新上架',
        );
      if (!drama.coverAssetId)
        throw new ApiError(409, 'COVER_REQUIRED', '请先为剧目设置封面');
      await verifyAssets(db, drama.coverAssetId);
      if (!(await repo.hasPublishedEpisode(db, id)))
        throw new ApiError(
          409,
          'NO_PUBLISHED_EPISODES',
          '请先完成至少一集的验收发布',
        );
    }
    const updated = requireRow(await repo.setDramaPublication(db, id, status));
    await audit(
      db,
      actor,
      requestId,
      status === 'offline' ? 'drama.offline' : 'drama.restore',
      'drama',
      id,
    );
    return publicationRevisions(db, id, updated.rowVersion);
  });
  await refreshPublicationCache(revisions);
  return { id };
}
export async function saveBanner(
  actor: Actor,
  requestId: string,
  id: string | null,
  rowVersion: string | null,
  input: z.infer<typeof bannerInput>,
) {
  return transaction(async (db) => {
    const fallback = await verifyAssets(db, input.imageAssetId);
    const d = requireRow(await repo.dramaById(input.targetDramaId, db));
    if (input.status === 'enabled' && d.status !== 'published')
      throw new ApiError(
        409,
        'TARGET_NOT_PUBLISHED',
        '启用轮播前请先发布目标剧目',
      );
    if (input.status === 'enabled') {
      const effective = d.featuredCover
        ? await verifyAssets(db, d.featuredCover.id)
        : fallback;
      if (!effective || !isFeaturedCover(effective)) {
        // Allow scheduling/title edits on existing live banners without forcing
        // a historical asset replacement. A new placement needs landscape art.
        const unchanged =
          id &&
          (
            await query(
              `SELECT 1 FROM banners WHERE id=$1 AND row_version=$2 AND status='enabled'
             AND target_drama_id=$3 AND image_asset_id=$4`,
              [id, rowVersion, input.targetDramaId, input.imageAssetId],
              db,
            )
          )[0];
        if (!unchanged)
          throw new ApiError(
            400,
            'FEATURED_COVER_REQUIRED',
            d.featuredCover
              ? '请先将剧目的精选封面更换为 4:3 横图'
              : '启用轮播前请为剧目上传精选封面，或选择 4:3 横版轮播图片',
          );
      }
    }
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

export async function saveOfficialGroup(
  actor: Actor,
  requestId: string,
  input: import('@shortvideo/contracts').OfficialGroup,
) {
  return transaction(async (db) => {
    if (!(await repo.updateOfficialGroup(db, input)))
      throw new ApiError(409, 'VERSION_CONFLICT', '配置已变更，请刷新后再试');
    await audit(
      db,
      actor,
      requestId,
      'official_group.save',
      'official_group',
      'default',
      { enabled: input.enabled },
    );
    return { ok: true };
  });
}

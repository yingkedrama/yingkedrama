import {
  changed,
  enqueueCacheInvalidation,
  transaction,
} from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  CreatorCoverSlot,
  CreatorCoverPreview,
  CreatorDramaDetail,
  creatorDramaInput,
  creatorDramaSearch,
  creatorEpisodeEdit,
  creatorDramaUpdate,
  episodeBatchInput,
} from '@shortvideo/contracts';
import { key, redis } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import type { z } from 'zod';
import { ApiError, conflict, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import type { CreatorActor } from '../repositories/auth';
import * as studio from '../repositories/creator-studio';
import * as content from '../repositories/content';
import { activeCreator } from '../repositories/creators';
import { assetUrl, episodeCovers } from './asset-delivery';
import {
  appendEpisodes,
  resolveEpisodeBatch,
  signDrama,
  signDramaEditor,
  requirePortraitCover,
} from './content';
import { idempotent } from './idempotency';
import { invalidateCatalog } from './catalog-snapshot';
import { saveDramaCast } from './drama-cast';
import { invalidateCpRanking, invalidateRankings } from './hulahoop';

export const creatorKey = (actor: CreatorActor) => 'creator:' + actor.id;

export async function requireCreator(actor: CreatorActor, db?: Db) {
  if (!(await activeCreator(actor.id, db)))
    throw new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');
}

export async function requireOwnedDrama(
  db: Db,
  actor: CreatorActor,
  dramaId: string,
  editing = false,
) {
  return requireRow(
    await studio.creatorDrama(db, actor.id, dramaId, editing),
    '剧目不存在',
  );
}

async function requireCategory(db: Db, id: string | null) {
  if (id && !(await content.enabledCategory(db, id)))
    throw new ApiError(409, 'CATEGORY_UNAVAILABLE', '请选择已启用的题材');
}

export async function listDramas(
  actor: CreatorActor,
  { cursor, q, status }: z.infer<typeof creatorDramaSearch>,
) {
  const limit = 12;
  const rows = await content.dramas({
    creatorUserId: actor.id,
    limit,
    cursor,
    q,
    status,
  });
  const page = rows.slice(0, limit);
  return {
    items: await Promise.all(page.map((row) => signDrama(row, true))),
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function coverPreview(
  actor: CreatorActor,
  dramaId: string,
  slot: CreatorCoverSlot,
): Promise<CreatorCoverPreview> {
  const asset = requireRow(
    await studio.previewAsset(actor.id, dramaId, slot),
    '图片不可用',
  );
  // Retry the selected asset itself even if a card/display rendition is missing.
  return { url: await assetUrl(asset.id, asset.bucket, asset.objectKey) };
}

export async function dramaDetail(
  actor: CreatorActor,
  dramaId: string,
): Promise<CreatorDramaDetail> {
  const { drama, episodes } = await transaction(async (db) => {
    await requireOwnedDrama(db, actor, dramaId);
    return {
      drama: requireRow(await content.creatorDramaById(dramaId, db)),
      episodes: await content.episodes(dramaId, false, db),
    };
  });
  const covers = await episodeCovers(episodes);
  return {
    drama: await signDramaEditor(drama, actor.id),
    episodes: episodes.map(
      ({
        id,
        episodeNo,
        title,
        rowVersion,
        status,
        versionStatus,
        jobStatus,
        progress,
        activeMediaVersionId,
        candidateVersionId,
        mediaAssetId,
        rejectionReason,
        sourceFilename,
        trialSeconds,
        trialReady,
        accessPolicy,
        durationMs,
        scheduledAt,
        scheduledApproved,
        coverAssetId,
      }) => ({
        trialSeconds: trialSeconds ?? 0,
        trialReady: !!trialReady,
        accessPolicy,
        durationMs,
        scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        scheduledApproved: !!scheduledApproved,
        coverAssetId: coverAssetId ?? null,
        coverUrl: coverAssetId ? (covers.get(coverAssetId) ?? null) : null,
        id,
        episodeNo,
        title,
        rowVersion,
        status,
        versionStatus,
        jobStatus,
        progress,
        rejectionReason: rejectionReason ?? null,
        sourceFilename: sourceFilename ?? null,
        hasMedia: Boolean(
          mediaAssetId || activeMediaVersionId || candidateVersionId,
        ),
        pendingReview:
          !scheduledApproved &&
          versionStatus === 'ready' &&
          (candidateVersionId !== activeMediaVersionId ||
            status !== 'published'),
      }),
    ),
  };
}

export async function createDrama(
  actor: CreatorActor,
  requestId: string,
  key: string,
  input: z.infer<typeof creatorDramaInput>,
) {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    return idempotent(
      db,
      creatorKey(actor),
      'drama.create',
      key,
      input,
      async () => {
        await requireCategory(db, input.categoryId);
        const row = requireRow(
          await studio.insertCreatorDrama(db, actor.id, input),
        );
        await audit(db, actor, requestId, 'drama.create', 'drama', row.id);
        return row;
      },
    );
  });
}

export async function editDrama(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  input: z.infer<typeof creatorDramaUpdate>,
) {
  const result = await transaction(async (db) => {
    await requireCreator(actor, db);
    const existing = await requireOwnedDrama(db, actor, dramaId, true);
    if (existing.rowVersion !== input.rowVersion) throw conflict();
    if (existing.status === 'published' && !input.coverAssetId)
      throw new ApiError(409, 'COVER_REQUIRED', '已发布剧目必须保留封面');
    if (input.categoryId !== existing.categoryId)
      await requireCategory(db, input.categoryId);
    async function checkPortrait(assetId: string, label: string) {
      const asset = await studio.creatorCover(
        db,
        assetId,
        dramaId,
        creatorKey(actor),
      );
      if (!asset)
        throw new ApiError(
          400,
          'INVALID_COVER',
          '请选择为当前剧目上传的' + label,
        );
      requirePortraitCover(asset);
    }
    const coverChanged = input.coverAssetId !== existing.coverAssetId;
    if (coverChanged && input.coverAssetId)
      await checkPortrait(input.coverAssetId, '封面');
    const cpName = input.cpName === undefined ? existing.cpName : input.cpName;
    const cpCoverAssetId = cpName
      ? input.cpCoverAssetId === undefined
        ? existing.cpCoverAssetId
        : input.cpCoverAssetId
      : null;
    if (cpCoverAssetId && cpCoverAssetId !== existing.cpCoverAssetId)
      await checkPortrait(cpCoverAssetId, ' CP 榜图片');
    const cpChanged =
      cpName !== existing.cpName || cpCoverAssetId !== existing.cpCoverAssetId;
    const row = requireRow(
      await studio.updateCreatorDrama(db, dramaId, {
        ...input,
        cpName,
        cpCoverAssetId,
      }),
    );
    if (input.cast) await saveDramaCast(db, dramaId, input.cast, actor.id);
    const homeRevision =
      existing.status === 'published'
        ? await changed(db, 'home', 'default')
        : null;
    if (homeRevision)
      await enqueueCacheInvalidation(db, 'drama', dramaId, row.rowVersion);
    await audit(db, actor, requestId, 'drama.update', 'drama', dramaId, {
      ...(row.seriesStatus !== existing.seriesStatus
        ? {
            previousSeriesStatus: existing.seriesStatus,
            seriesStatus: row.seriesStatus,
          }
        : {}),
      ...(cpChanged ? { cpName, cpCoverAssetId } : {}),
    });
    return { row, homeRevision, cpChanged, coverChanged };
  });
  const { row, homeRevision, cpChanged, coverChanged } = result;
  if (homeRevision) {
    if (coverChanged) invalidateRankings();
    else if (cpChanged || input.cast) invalidateCpRanking();
    await Promise.allSettled([
      advanceCacheRevision(redis, key('drama:' + dramaId), row.rowVersion),
      advanceCacheRevision(redis, key('home:default'), homeRevision),
    ]);
    invalidateCatalog('home');
  }
  return { id: row.id };
}

export async function editEpisode(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  id: string,
  input: z.infer<typeof creatorEpisodeEdit>,
) {
  const revision = await transaction(async (db) => {
    await requireCreator(actor, db);
    const episode = requireRow(await content.lockEpisodeForReview(db, id));
    if (episode.dramaId !== dramaId)
      throw new ApiError(404, 'NOT_FOUND', '分集不存在');
    await requireOwnedDrama(db, actor, dramaId);
    if (episode.rowVersion !== input.rowVersion) throw conflict();
    const timeChanged =
      (input.scheduledAt ? Date.parse(input.scheduledAt) : null) !==
      (episode.scheduledAt ? Date.parse(episode.scheduledAt) : null);
    if (timeChanged && input.scheduledAt) {
      if (Date.parse(input.scheduledAt) <= Date.now())
        throw new ApiError(400, 'INVALID_SCHEDULE', '请选择未来的发布时间');
      if (
        episode.status === 'published' &&
        episode.activeVersionId === episode.candidateVersionId
      )
        throw new ApiError(409, 'ALREADY_PUBLISHED', '请先上传待发布的新版本');
    }
    if (input.coverAssetId && input.coverAssetId !== episode.coverAssetId) {
      const cover = await studio.creatorCover(
        db,
        input.coverAssetId,
        dramaId,
        creatorKey(actor),
      );
      if (!cover)
        throw new ApiError(400, 'INVALID_COVER', '请选择为当前剧目上传的图片');
      requirePortraitCover(cover);
    }
    if (
      input.trialSeconds &&
      !(await studio.trialFits(db, id, input.trialSeconds))
    )
      throw new ApiError(400, 'INVALID_TRIAL', '试看时长需比正片至少短 1 秒');
    await studio.updateEpisode(db, id, input);
    await audit(db, actor, requestId, 'episode.update', 'episode', id, {
      scheduledAt: input.scheduledAt,
      coverAssetId: input.coverAssetId,
      trialSeconds: input.trialSeconds,
    });
    return changed(db, 'episodes', dramaId);
  });
  await advanceCacheRevision(redis, key('episodes:' + dramaId), revision).catch(
    () => {
      /* durable outbox retries */
    },
  );
  return { id };
}

export async function appendEpisode(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  key: string,
  title: string,
) {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await content.lockEpisodeList(db, dramaId);
    await requireOwnedDrama(db, actor, dramaId);
    return idempotent(
      db,
      creatorKey(actor),
      'episode.create:' + dramaId,
      key,
      { title },
      async () => {
        const [row] = await appendEpisodes(db, dramaId, [title]);
        const episode = requireRow(row);
        await audit(
          db,
          actor,
          requestId,
          'episode.create',
          'episode',
          episode.id,
        );
        return episode;
      },
    );
  });
}

export async function appendEpisodeBatch(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  key: string,
  input: z.infer<typeof episodeBatchInput>,
) {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await content.lockEpisodeList(db, dramaId);
    await requireOwnedDrama(db, actor, dramaId);
    return idempotent(
      db,
      creatorKey(actor),
      'episode.batch:' + dramaId,
      key,
      input,
      async () => {
        const episodes = await resolveEpisodeBatch(db, dramaId, input);
        await audit(db, actor, requestId, 'episode.batch', 'drama', dramaId, {
          episodes,
        });
        return { episodes };
      },
    );
  });
}

export async function requireCreatorUpload(
  db: Db,
  actor: CreatorActor & { dramaId: string },
  episodeId: string | null,
) {
  await requireCreator(actor, db);
  if (episodeId)
    requireRow(
      await studio.creatorEpisodeInDrama(db, episodeId, actor.dramaId),
      '分集不存在',
    );
  await requireOwnedDrama(db, actor, actor.dramaId);
}

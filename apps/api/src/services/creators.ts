import { transaction } from '@shortvideo/database';
import type {
  Actor,
  CreatorExport,
  AdminCreatorReport,
} from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import * as repo from '../repositories/creators';
import { ApiError } from '../errors';
import { assetUrl } from './asset-delivery';

async function withCover<
  T extends {
    cover: { id: string; bucket: string; key: string; display: boolean } | null;
  },
>(row: T) {
  const { cover, ...work } = row;
  return {
    ...work,
    coverUrl: cover
      ? await assetUrl(cover.id, cover.bucket, cover.key, cover.display)
      : null,
  };
}

export async function overview(userId: string, days: number) {
  const result = await repo.creatorOverview(userId, days);
  if (!result)
    throw new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');
  return {
    ...result,
    topWorks: await Promise.all(result.topWorks.map(withCover)),
  };
}

export function adminCreatorReport(
  actor: Actor,
  userId: string,
  days: number,
  cursor: string | null,
): Promise<AdminCreatorReport> {
  return transaction(async (db) => {
    await db.query(
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
    );
    const summary = await repo.creatorOverview(userId, days, db);
    if (!summary)
      throw new ApiError(404, 'CREATOR_NOT_FOUND', '未找到可查询的创作者');
    const page = await repo.creatorWorks(userId, cursor, days, db);
    if (!page?.enabled)
      throw new ApiError(404, 'CREATOR_NOT_FOUND', '未找到可查询的创作者');
    const money = actor.permissions.some(
      (p) => p === 'orders:read' || p === 'finance:reconcile',
    );
    return {
      workCount: summary.workCount,
      plays: summary.plays,
      viewers: summary.viewers,
      favorites: summary.favorites,
      sales: money ? summary.sales : null,
      items: page.works
        .slice(0, 10)
        .map(({ id, title, plays, viewers, favorites, sales }) => ({
          id,
          title,
          plays,
          viewers,
          favorites,
          sales: money ? sales : null,
        })),
      nextCursor: page.works.length > 10 ? (page.works[9]?.id ?? null) : null,
    };
  });
}

export async function setCreatorEnabled(
  actor: Actor,
  requestId: string,
  userId: string,
  enabled: boolean,
) {
  return transaction(async (db) => {
    if (!(await repo.setCreatorEnabled(db, userId, enabled)))
      throw new ApiError(
        409,
        'USER_UNAVAILABLE',
        '开通创作者需要正常使用的正式账号',
      );
    await audit(db, actor, requestId, 'user.creator', 'user', userId, {
      enabled,
    });
    return { ok: true };
  });
}

export async function works(
  userId: string,
  cursor: string | null,
  days: number,
) {
  const result = await repo.creatorWorks(userId, cursor, days);
  if (!result?.enabled)
    throw new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');
  return {
    items: await Promise.all(result.works.slice(0, 10).map(withCover)),
    nextCursor: result.works.length > 10 ? (result.works[9]?.id ?? null) : null,
    workCount: result.workCount,
  };
}

// Keep the rolling windows, ownership and refunds identical across every batch.
export async function exportReport(
  userId: string,
  days: number,
): Promise<CreatorExport> {
  return transaction(async (db) => {
    await db.query(
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
    );
    const summary = await repo.creatorOverview(userId, days, db);
    if (!summary)
      throw new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');
    const { workCount, plays, viewers, favorites, sales, salesDays } = summary;
    if (workCount === 0)
      throw new ApiError(404, 'NO_WORKS', '暂无可导出的作品');
    if (!salesDays || salesDays.length !== days)
      throw new ApiError(503, 'REPORT_INCOMPLETE', '统计数据不完整，请重试');
    const works: CreatorExport['works'] = [];
    let cursor: string | null = null;
    while (works.length < workCount) {
      const page = await repo.creatorWorks(userId, cursor, days, db, 200);
      const last = page?.works.at(-1);
      if (!page?.enabled || !last || last.id === cursor)
        throw new ApiError(503, 'REPORT_INCOMPLETE', '统计数据不完整，请重试');
      for (const { cover: _cover, boundAt: _boundAt, ...work } of page.works)
        works.push(work);
      cursor = last.id;
    }
    return {
      overview: { workCount, plays, viewers, favorites, sales, salesDays },
      works,
    };
  });
}

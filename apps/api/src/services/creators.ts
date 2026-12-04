import { transaction } from '@shortvideo/database';
import type { Actor } from '@shortvideo/contracts';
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

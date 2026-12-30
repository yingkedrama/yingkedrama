import type { Db } from '@shortvideo/database';
import { maxRelatedDramas } from '@shortvideo/contracts';
import type { CastInput, CastMember } from '@shortvideo/contracts';
import { ApiError, conflict } from '../errors';
import { withCover } from './community';
import * as repo from '../repositories/drama-cast';

export async function dramaCast(
  dramaId: string,
  audience: 'public' | 'admin' | { creatorId: string } = 'public',
): Promise<CastMember[]> {
  return Promise.all(
    (await repo.castRows(dramaId, undefined, audience)).map(async (row) => {
      const { coverUrl, links, ...member } = await withCover(row);
      const relatedDramas = links
        .filter((link) => !link.managed)
        .map(({ id, title }) => ({ id, title }));
      return {
        ...member,
        imageUrl: coverUrl,
        relatedDramas,
        ...(links.length > relatedDramas.length
          ? { managedCount: links.length - relatedDramas.length }
          : {}),
      };
    }),
  );
}

export async function saveDramaCast(
  db: Db,
  dramaId: string,
  input: CastInput,
  creatorId: string | null = null,
) {
  const retained = new Map(
    (await repo.castRows(dramaId, db, creatorId ? { creatorId } : 'admin')).map(
      (row) => [row.id, row],
    ),
  );
  const targets = [...new Set(input.flatMap((row) => row.relatedDramaIds))];
  if (targets.length) {
    try {
      if (
        targets.includes(dramaId.toLowerCase()) ||
        (await repo.lockRelatedDramas(db, targets, creatorId)).length !==
          targets.length
      )
        throw new ApiError(
          400,
          'INVALID_RELATED_DRAMA',
          '请选择其他有权管理的剧目',
        );
    } catch (error) {
      // Two editors may link their dramas to each other simultaneously.
      if (error instanceof Error && 'code' in error && error.code === '55P03')
        throw conflict();
      throw error;
    }
  }
  const cast = input.map((row) => {
    const id = row.id.toLowerCase();
    const relatedDramaIds = [...row.relatedDramaIds];
    // Preserve operations-only links in their original slots without exposing private titles.
    retained.get(id)?.links.forEach((link, index) => {
      if (link.managed) relatedDramaIds.splice(index, 0, link.id);
    });
    if (relatedDramaIds.length > maxRelatedDramas)
      throw new ApiError(
        400,
        'TOO_MANY_RELATED_DRAMAS',
        '每个角色最多关联 10 部剧（含运营配置）',
      );
    return {
      ...row,
      id,
      relatedDramaIds,
      imageAssetId: row.imageAssetId?.toLowerCase() ?? null,
    };
  });
  const assets = [
    ...new Set(
      cast.flatMap((row) =>
        row.imageAssetId &&
        retained.get(row.id)?.imageAssetId !== row.imageAssetId
          ? [row.imageAssetId]
          : [],
      ),
    ),
  ];
  if (
    assets.length &&
    (
      await repo.castAssets(
        db,
        assets,
        dramaId,
        creatorId ? 'creator:' + creatorId : null,
      )
    ).length !== assets.length
  )
    throw new ApiError(400, 'INVALID_CAST_IMAGE', '请选择有权使用的角色官方图');
  if (!(await repo.replaceCastRows(db, dramaId, cast)))
    throw new ApiError(400, 'INVALID_CAST_ID', '角色编号已被其他剧目使用');
}

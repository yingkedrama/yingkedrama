import type { Db } from '@shortvideo/database';
import type { CastInput, CastMember } from '@shortvideo/contracts';
import { ApiError } from '../errors';
import { withCover } from './community';
import * as repo from '../repositories/drama-cast';

export async function dramaCast(
  dramaId: string,
  db?: Db,
): Promise<CastMember[]> {
  return Promise.all(
    (await repo.castRows(dramaId, db)).map(async (row) => {
      const { coverUrl, ...member } = await withCover(row);
      return { ...member, imageUrl: coverUrl };
    }),
  );
}

export async function saveDramaCast(
  db: Db,
  dramaId: string,
  input: CastInput,
  creator: string | null = null,
) {
  const retained = new Map(
    (await repo.castRows(dramaId, db)).map((row) => [row.id, row.imageAssetId]),
  );
  const cast = input.map((row) => ({
    ...row,
    id: row.id.toLowerCase(),
    imageAssetId: row.imageAssetId?.toLowerCase() ?? null,
  }));
  const assets = [
    ...new Set(
      cast.flatMap((row) =>
        row.imageAssetId && retained.get(row.id) !== row.imageAssetId
          ? [row.imageAssetId]
          : [],
      ),
    ),
  ];
  if (
    assets.length &&
    (await repo.castAssets(db, assets, dramaId, creator)).length !==
      assets.length
  )
    throw new ApiError(400, 'INVALID_CAST_IMAGE', '请选择有权使用的角色官方图');
  await repo.replaceCastRows(db, dramaId, cast);
}

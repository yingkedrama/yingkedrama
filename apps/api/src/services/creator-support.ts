import { rewardFor } from '@shortvideo/contracts/reward';
import { transaction } from '@shortvideo/database';
import type { CircleReceipt, ReviewPage } from '@shortvideo/contracts';
import { ApiError, requireRow } from '../errors';
import * as repo from '../repositories/creator-support';
import { publicCreator } from '../repositories/mobile-social';
import { page, unavailable, withCover } from './community';

export function gift(
  sender: string,
  creator: string,
  key: string,
): Promise<CircleReceipt> {
  if (sender === creator)
    throw new ApiError(
      400,
      'SELF_GIFT',
      '不能给自己送' + rewardFor(process.env.NEXT_PUBLIC_REWARD_BRAND).name,
    );
  return transaction(async (db) => {
    const accounts = await repo.lockAccounts(db, sender, creator);
    if (!accounts.some((a) => a.id === sender))
      throw new ApiError(401, 'ACCOUNT_REQUIRED', '请登录正式账号');
    const prior = await repo.receipt(db, sender, key);
    if (prior) {
      if (prior.creator !== creator)
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '本次赠送对象已改变');
      return { id: prior.id, balance: prior.balance };
    }
    if (!accounts.some((a) => a.id === creator && a.creator))
      throw unavailable();
    const receipt = await repo.spend(db, sender, creator, key);
    if (!receipt)
      throw new ApiError(
        409,
        'CIRCLES_INSUFFICIENT',
        rewardFor(process.env.NEXT_PUBLIC_REWARD_BRAND).name +
          '不足，去签到领取吧',
      );
    return receipt;
  });
}
export const ledger = async (user: string) =>
  requireRow(await repo.ledger(user));
export async function guardians(creator: string) {
  if (!(await publicCreator(creator, null))) throw unavailable();
  return repo.guardians(creator);
}
export async function updates(
  creator: string,
  viewer: string | null,
  cursor: string | null,
  mixed = false,
) {
  if (!(await publicCreator(creator, viewer))) throw unavailable();
  const { items, nextCursor } = page(
    await repo.updates(creator, viewer, cursor, mixed),
    12,
  );
  return { items: await Promise.all(items.map(withCover)), nextCursor };
}
export async function reviews(
  id: string,
  viewer: string | null,
  cursor: string | null,
): Promise<ReviewPage> {
  const state = await repo.reviewStats(id, viewer);
  if (!state) throw unavailable();
  const latest = page(await repo.reviews(id, viewer, cursor));
  const popular =
    cursor || state.commentCount <= 1
      ? latest.items.slice(0, 2)
      : await repo.reviews(id, viewer, null, true);
  return { ...state, ...latest, popular };
}
export async function rate(user: string, id: string, score: number) {
  await transaction(async (db) => {
    if (!(await repo.rate(db, user, id, score)).rowCount)
      throw new ApiError(
        403,
        'RATING_UNAVAILABLE',
        '仅可为其他创作者的已发布作品评分',
      );
  });
  return requireRow(await repo.reviewStats(id, user));
}

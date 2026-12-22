import { transaction } from '@shortvideo/database';
import { budget } from '@shortvideo/runtime/security';
import type { CheckinState, RankingKind } from '@shortvideo/contracts';
import { ApiError, requireRow } from '../errors';
import * as repo from '../repositories/hulahoop';
import { withCover } from './community';

const rewards = [2, 3, 5, 5, 7, 8, 10, 10];

export function dailyCheckin(userId: string, claim: boolean) {
  return transaction(async (db): Promise<CheckinState> => {
    if (claim) {
      const { rowCount } = await db.query(
        "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
        [userId],
      );
      if (!rowCount)
        throw new ApiError(401, 'ACCOUNT_REQUIRED', '请登录正式账号');
    }
    const rewardDate = requireRow(await repo.checkinDate(db)).day;
    const state = requireRow(
      await repo.checkinSnapshot(db, userId, rewardDate),
    );
    const priorDay = state.cycleDay ?? 0;
    const cycleDay = state.claimedToday
      ? priorDay
      : (priorDay % rewards.length) + 1;
    const reward = rewards[cycleDay - 1] ?? rewards[0] ?? 2;
    const added = claim && !state.claimedToday;
    if (added) await repo.addCheckin(db, userId, rewardDate, cycleDay, reward);
    return {
      rewardDate,
      claimedToday: state.claimedToday || added,
      cycleDay,
      reward,
      rewardSchedule: rewards,
      balance: state.balance + (added ? reward : 0),
    };
  });
}

const ranks = new Map<
  RankingKind,
  {
    pending: ReturnType<typeof repo.ranking>;
    month: string;
    expiresAt: number;
  }
>();

export function invalidateRankings() {
  ranks.clear();
}

export function invalidateCpRanking() {
  ranks.delete('cp');
}

export async function ranking(kind: RankingKind) {
  const month = repo.currentRankingMonth();
  let entry = ranks.get(kind);
  if (!entry || entry.month !== month || entry.expiresAt <= Date.now()) {
    const next = {
      pending: budget('hulahoop:ranking', 2, () => repo.ranking(kind, month)),
      month,
      expiresAt: Infinity,
    };
    ranks.set(kind, next);
    void next.pending.then(
      () => {
        next.expiresAt = Date.now() + 15_000 + Math.random() * 5000;
      },
      () => {
        if (ranks.get(kind) === next) ranks.delete(kind);
      },
    );
    entry = next;
  }
  return Promise.all(
    (await entry.pending).map(async ({ avatars, cpMonth, ...row }) => {
      const item = await withCover(row);
      if (kind !== 'cp') return item;
      const cpAvatars = await Promise.all(
        (avatars ?? []).map(async (avatar) => {
          const { name, coverUrl } = await withCover(avatar);
          return { name, url: coverUrl };
        }),
      );
      return { ...item, cpMonth, cpAvatars };
    }),
  );
}

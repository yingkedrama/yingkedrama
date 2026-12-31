import { rewardFor } from '@shortvideo/contracts/reward';
import { transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { cpRewards } from '@shortvideo/contracts';
import type {
  Actor,
  CpVoteReceipt,
  CpEntryFilter,
  cpAdjustmentInput,
  cpEntryInput,
  cpVoteInput,
} from '@shortvideo/contracts';
import type { z } from 'zod';
import { ApiError, conflict, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import { castRows } from '../repositories/drama-cast';
import * as repo from '../repositories/cp-ranking';
import { invalidateCpRanking } from './hulahoop';

export async function cpAdminList(
  month: string | undefined,
  cursor: string | null,
  term: string,
  filter: CpEntryFilter,
) {
  const currentMonth = await repo.currentCpMonth();
  const period = month ?? currentMonth;
  const [rows, result] = await Promise.all([
    repo.cpEntries(period, cursor, term, filter),
    repo.cpResult(period),
  ]);
  const items = rows.slice(0, 50);
  return {
    month: period,
    currentMonth,
    result,
    items,
    nextCursor: rows.length > 50 ? (items.at(-1)?.id ?? null) : null,
  };
}

export async function saveCpEntry(
  actor: Actor,
  requestId: string,
  id: string,
  input: z.infer<typeof cpEntryInput>,
) {
  const saved = await transaction(async (db) => {
    const row = requireRow(await repo.cpEntryDetails(db, id), '剧目不存在');
    if (row.rowVersion !== input.rowVersion) throw conflict();
    if (input.enabled && row.status !== 'published')
      throw new ApiError(409, 'CP_DRAMA_UNPUBLISHED', '只有已发布剧目可以参榜');
    const first = input.firstCastId?.toLowerCase() ?? null;
    const second = input.secondCastId?.toLowerCase() ?? null;
    if (first && second) {
      const cast = await castRows(id, db);
      if (
        !cast.some((member) => member.id === first) ||
        !cast.some((member) => member.id === second)
      )
        throw new ApiError(
          400,
          'INVALID_CP_CAST',
          '请选择当前剧目中的两位角色',
        );
    }
    const [saved] = await repo.updateCpEntry(
      db,
      id,
      input.name,
      input.enabled,
      first,
      second,
    );
    await audit(db, actor, requestId, 'cp.entry.update', 'drama', id, {
      ...input,
    });
    return requireRow(saved);
  });
  invalidateCpRanking();
  return saved;
}

export async function voteForCp(
  user: string,
  id: string,
  input: z.infer<typeof cpVoteInput>,
): Promise<CpVoteReceipt> {
  const receipt = await transaction(async (db) => {
    const found = await db.query(
      "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
      [user],
    );
    if (!found.rowCount)
      throw new ApiError(401, 'ACCOUNT_REQUIRED', '请登录正式账号');
    const prior = await repo.cpVoteReceipt(db, user, input.clientId);
    if (prior) {
      const { dramaId, circles, ...receipt } = prior;
      if (
        dramaId !== id ||
        circles !== input.circles ||
        receipt.month !== input.month
      )
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          '本次打榜内容已改变，请重新提交',
        );
      return receipt;
    }
    await repo.lockCpMonth(db, input.month);
    if (input.month !== (await repo.currentCpMonth(db)))
      throw new ApiError(409, 'CP_MONTH_CHANGED', '本期打榜已截止，请刷新榜单');
    if (!(await repo.cpEligible(db, id)))
      throw new ApiError(409, 'CP_UNAVAILABLE', '该剧目当前未参榜');
    await repo.ensureScore(db, input.month, id);
    await repo.lockScore(db, input.month, id);
    if (input.month !== (await repo.currentCpMonth(db)))
      throw new ApiError(409, 'CP_MONTH_CHANGED', '本期打榜已截止，请刷新榜单');
    const result = await repo.spendVote(
      db,
      user,
      id,
      input.month,
      input.clientId,
      input.circles,
    );
    if (!result)
      throw new ApiError(
        409,
        'CIRCLES_INSUFFICIENT',
        rewardFor(process.env.NEXT_PUBLIC_REWARD_BRAND).name +
          '不足，去签到领取吧',
      );
    return result;
  });
  invalidateCpRanking();
  return receipt;
}

async function requireAdjustable(db: Db, month: string) {
  if (month > (await repo.currentCpMonth(db)))
    throw new ApiError(409, 'CP_FUTURE_MONTH', '该榜期尚未开始');
  if (await repo.cpResult(month, db))
    throw new ApiError(409, 'CP_MONTH_SETTLED', '本期已核定');
}

export async function adjustCpScore(
  actor: Actor,
  requestId: string,
  month: string,
  id: string,
  input: z.infer<typeof cpAdjustmentInput>,
) {
  const updated = await transaction(async (db) => {
    await repo.lockCpMonth(db, month);
    await requireAdjustable(db, month);
    if (!(await repo.cpEligible(db, id)))
      throw new ApiError(409, 'CP_UNAVAILABLE', '该剧目当前未参榜');
    const current = await repo.lockScore(db, month, id);
    if ((current?.scoreVersion ?? '0') !== input.rowVersion) throw conflict();
    const before = current?.score ?? 0;
    if (before === input.score) return { score: before };
    if (!current) {
      await repo.ensureScore(db, month, id);
      const initialized = requireRow(await repo.lockScore(db, month, id));
      if (initialized.scoreVersion !== '1') throw conflict();
    }
    await repo.changeScore(
      db,
      month,
      id,
      before,
      input.score,
      input.reason,
      actor.role === 'operator' ? actor.id : null,
    );
    await audit(db, actor, requestId, 'cp.score.adjust', 'drama', id, {
      month,
      before,
      after: input.score,
      reason: input.reason,
    });
    return { score: input.score };
  });
  invalidateCpRanking();
  return updated;
}

export async function settleCpMonth(
  actor: Actor,
  requestId: string,
  month: string,
) {
  return transaction(async (db) => {
    await repo.lockCpMonth(db, month, true);
    if (month >= (await repo.currentCpMonth(db)))
      throw new ApiError(409, 'CP_MONTH_OPEN', '当期用户打榜尚未截止');
    const prior = await repo.cpResult(month, db);
    if (prior) return prior;
    const candidates = await repo.winnerCandidates(db, month);
    const winners = cpRewards.flatMap((reward, index) => {
      const item = candidates[index];
      return item
        ? [
            {
              rank: index + 1,
              dramaId: item.id,
              dramaTitle: item.title,
              cpName: item.name,
              score: item.score,
              userCircles: item.userCircles,
              ...reward,
            },
          ]
        : [];
    });
    const result = requireRow((await repo.saveCpResult(db, month, winners))[0]);
    await audit(db, actor, requestId, 'cp.month.settle', 'cp_month', month, {
      winners,
    });
    return result;
  });
}

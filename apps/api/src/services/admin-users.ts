import { transaction } from '@shortvideo/database';
import type { Actor, AdminUser, Page } from '@shortvideo/contracts';
import { ApiError, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import * as repo from '../repositories/admin-users';
import {
  insertRegisteredUser,
  revokeUserSessions,
} from '../repositories/identity';
import { closeAccount } from './identity';

export async function listUsers(
  search: string,
  cursor: string | null,
): Promise<Page<AdminUser>> {
  const rows = await repo.listUsers(search, cursor);
  const items = rows.slice(0, repo.userPageSize);
  return {
    items,
    nextCursor:
      rows.length > repo.userPageSize ? (items.at(-1)?.id ?? null) : null,
  };
}

export function createUser(
  actor: Actor,
  requestId: string,
  input: { displayName: string; email: string },
) {
  return transaction(async (db) => {
    const user = requireRow(await insertRegisteredUser(db, input.displayName));
    if (!(await repo.reserveEmail(db, user.id, input.email)))
      throw new ApiError(409, 'EMAIL_IN_USE', '该邮箱已有账号');
    await audit(db, actor, requestId, 'user.create', 'user', user.id);
    return user;
  });
}

export function setUserStatus(
  actor: Actor,
  requestId: string,
  userId: string,
  status: 'active' | 'disabled',
) {
  return transaction(async (db) => {
    if (!(await repo.changeUserStatus(db, userId, status)))
      throw new ApiError(409, 'USER_UNAVAILABLE', '用户不存在或已注销');
    await revokeUserSessions(db, userId);
    await audit(db, actor, requestId, 'user.status', 'user', userId, {
      status,
    });
    return { ok: true };
  });
}

export function closeUser(actor: Actor, requestId: string, userId: string) {
  return transaction(async (db) => {
    const user = requireRow(
      await repo.lockRegisteredUser(db, userId),
      '用户不存在',
    );
    if (user.status !== 'closed') {
      await closeAccount(db, userId);
      await audit(db, actor, requestId, 'user.close', 'user', userId);
    }
    return { ok: true };
  });
}

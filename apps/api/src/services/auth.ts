import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { env, redis, key, digest, rateLimit } from '@shortvideo/runtime';
import { permissions } from '@shortvideo/contracts';
import type { Actor, Session } from '@shortvideo/contracts';
import * as repo from '../repositories/auth';
import { ApiError } from '../errors';
import { budget } from '@shortvideo/runtime/security';

interface StoredSession {
  actorId: string;
  role: 'system_admin' | 'operator';
  version: string;
  csrfToken: string;
  expiresAt: number;
}
const generation = () => digest(env.ADMIN_USERNAME + '\0' + env.ADMIN_PASSWORD);
const equal = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
export const hashPassword = (password: string) =>
  budget('password', 2, () =>
    hash(password, {
      algorithm: 2,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    }),
  );
let dummyHash: string;
export async function initializeAuth() {
  dummyHash = await hashPassword(randomBytes(32).toString('hex'));
}
export async function login(
  username: string,
  password: string,
  remote: string,
): Promise<{ session: Session; token: string }> {
  if (
    !(await rateLimit('login:ip:' + digest(remote), 30, 300)) ||
    !(await rateLimit('login:user:' + digest(username.toLowerCase()), 10, 300))
  )
    throw new ApiError(429, 'LOGIN_LIMIT', '尝试次数过多，请稍后重试');
  let actor: Actor;
  let version: string;
  if (username.toLowerCase() === env.ADMIN_USERNAME.toLowerCase()) {
    await budget('password', 2, () => verify(dummyHash, password));
    if (!equal(password, env.ADMIN_PASSWORD))
      throw new ApiError(401, 'INVALID_LOGIN', '账号或密码不正确');
    actor = {
      id: 'system_admin',
      username: env.ADMIN_USERNAME,
      role: 'system_admin',
      permissions: [...permissions],
    };
    version = generation();
  } else {
    const row = await repo.findLogin(username);
    const valid = await budget('password', 2, () =>
      verify(row?.passwordHash ?? dummyHash, password),
    );
    if (!row || !valid || row.status !== 'active')
      throw new ApiError(401, 'INVALID_LOGIN', '账号或密码不正确');
    actor = {
      id: row.id,
      username: row.username,
      role: 'operator',
      permissions: row.permissions,
    };
    version = row.tokenVersion;
  }
  const token = randomBytes(32).toString('hex'),
    csrfToken = randomBytes(32).toString('hex');
  const stored: StoredSession = {
    actorId: actor.id,
    role: actor.role,
    version,
    csrfToken,
    expiresAt: Date.now() + 12 * 3600000,
  };
  await redis.set(
    key('session:' + digest(token)),
    JSON.stringify(stored),
    'EX',
    1800,
  );
  return { session: { actor, csrfToken }, token };
}
export async function authenticate(
  token: string | undefined,
): Promise<Session> {
  if (!token || !/^[a-f0-9]{64}$/.test(token))
    throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
  return authenticateHash(digest(token));
}
export async function readAdminSession(hash: string): Promise<StoredSession> {
  const raw = await redis.get(key('session:' + hash));
  if (!raw)
    throw new ApiError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
  const stored = JSON.parse(raw) as StoredSession;
  if (stored.expiresAt < Date.now())
    throw new ApiError(401, 'SESSION_EXPIRED', '登录已过期');
  if (stored.role === 'system_admin' && !equal(stored.version, generation()))
    throw new ApiError(401, 'SESSION_REVOKED', '管理员配置已变更，请重新登录');
  return stored;
}

export async function authenticateHash(hash: string): Promise<Session> {
  const stored = await readAdminSession(hash);
  let actor: Actor;
  if (stored.role === 'system_admin') {
    actor = {
      id: 'system_admin',
      username: env.ADMIN_USERNAME,
      role: 'system_admin',
      permissions: [...permissions],
    };
  } else {
    const row = await repo.findOperator(stored.actorId);
    if (!row || row.status !== 'active' || row.tokenVersion !== stored.version)
      throw new ApiError(
        401,
        'SESSION_REVOKED',
        '账号状态或权限已变更，请重新登录',
      );
    actor = {
      id: row.id,
      username: row.username,
      role: 'operator',
      permissions: row.permissions,
    };
  }
  await redis.expire(
    key('session:' + hash),
    Math.max(
      1,
      Math.min(1800, Math.floor((stored.expiresAt - Date.now()) / 1000)),
    ),
  );
  return { actor, csrfToken: stored.csrfToken };
}
export const logout = (token: string) =>
  redis.del(key('session:' + digest(token)));
export const verifyCsrf = (actual: string | undefined, expected: string) => {
  if (!actual || !equal(actual, expected))
    throw new ApiError(403, 'CSRF_INVALID', '页面验证已失效，请刷新后重试');
};

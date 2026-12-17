import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { verify as argonVerify } from '@node-rs/argon2';
const verify: typeof argonVerify = (hash, password, options) =>
  budget('password', 2, () => argonVerify(hash, password, options));
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { digest, rateLimit } from '@shortvideo/runtime';
import { creatorWebToken } from '@shortvideo/contracts';
import type { EmailChallenge } from '@shortvideo/contracts';
import type { UserTokens } from '@shortvideo/contracts';
import { hashPassword } from './auth';
import { ApiError, requireRow } from '../errors';
import { budget } from '@shortvideo/runtime/security';
import * as repo from '../repositories/identity';
import type { CodeDelivery } from '../adapters/delivery';
import {
  consumeDeviceChallenge,
  lockDeviceAccount,
  verifiedDevice,
  verifyDeviceAction,
} from './verified-devices';
import type { DeviceActionProof } from './verified-devices';
const token = () => randomBytes(32).toString('hex');
const invalid = () =>
  new ApiError(400, 'INVALID_CODE', '验证码无效、过期或已使用');
const dummy = hashPassword(randomBytes(32).toString('hex'));
type ProofInput = { challengeId: string; code: string };
interface Challenge {
  id: string;
  kind: 'email';
  identifier: string;
  purpose: string;
  actor_id: string | null;
  code_hash: string;
}
export interface Identity {
  userId: string;
  sessionId: string | null;
  registered: boolean;
}
export async function identify(
  bearer: string | undefined,
  scope: 'app' | 'creator' | 'creator_web' = 'app',
): Promise<Identity> {
  const credential = bearer?.startsWith('Bearer ') ? bearer.slice(7) : '';
  const web = creatorWebToken.test(credential);
  if (
    web
      ? scope === 'app'
      : scope === 'creator_web' || !/^[a-f0-9]{64}$/.test(credential)
  )
    throw new ApiError(401, 'LOGIN_REQUIRED', '请先登录');
  return identifyHash(digest(credential), !web);
}

export function identifyCreatorHash(hash: string) {
  return identifyHash(hash, false);
}

async function identifyHash(
  hash: string,
  allowGuest: boolean,
): Promise<Identity> {
  // Registered credentials take precedence. Web credentials must never fall
  // through to a guest identity; both branches use the same database snapshot.
  const [identity] = await query<{
    user_id: string;
    id: string | null;
    registered: boolean;
  }>(
    `WITH registered_session AS (SELECT s.user_id,s.id FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.access_hash=$1 AND s.revoked_at IS NULL AND s.access_expires_at>now() AND s.expires_at>now() AND u.status='active' AND u.account_kind='registered')
SELECT user_id,id,true AS registered FROM registered_session
UNION ALL
SELECT d.user_id,NULL::uuid AS id,false AS registered FROM user_devices d JOIN users u ON u.id=d.user_id WHERE $2::boolean AND d.token_hash=$1 AND d.expires_at>now() AND u.status='active' AND u.account_kind='guest' AND NOT EXISTS(SELECT 1 FROM registered_session)`,
    [hash, allowGuest],
  );
  if (!identity)
    throw new ApiError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
  return {
    userId: identity.user_id,
    sessionId: identity.id,
    registered: identity.registered,
  };
}
export function registered(identity: Identity) {
  if (!identity.registered)
    throw new ApiError(401, 'ACCOUNT_REQUIRED', '请登录正式账号');
  return identity;
}
async function limited(remote: string, name: string, max = 10) {
  if (
    !(await rateLimit('user:ip:' + digest(remote), 40, 600)) ||
    !(await rateLimit('user:subject:' + digest(name), max, 600))
  )
    throw new ApiError(429, 'AUTH_LIMIT', '操作过于频繁，请稍后重试');
}
export function identityService(delivery: CodeDelivery) {
  async function deviceContact(userId: string) {
    const [contact] = await query<{
      kind: 'email';
      identifier: string;
    }>(
      "SELECT kind,identifier FROM user_identities WHERE user_id=$1 AND kind='email'",
      [userId],
    );
    if (!contact)
      throw new ApiError(403, 'DEVICE_CONTACT_REQUIRED', '请先绑定并验证邮箱');
    return contact;
  }
  return {
    deviceContact,
    async verifyDeviceReplacement(actor: Identity, proof: ProofInput) {
      const verified = await consume(
        proof.challengeId,
        proof.code,
        'replace_device',
        actor.userId,
      );
      const contact = await deviceContact(actor.userId);
      if (
        verified.kind !== contact.kind ||
        verified.identifier !== contact.identifier
      )
        throw new ApiError(
          403,
          'DEVICE_CONTACT_REQUIRED',
          '请验证账号绑定邮箱',
        );
      return verified;
    },
    async challenge(input: EmailChallenge, remote: string, actor?: Identity) {
      const { identifier, purpose } = input;
      if (purpose !== 'register' && purpose !== 'reset')
        registered(requireRow(actor));
      if (purpose === 'close' || purpose === 'replace_device') {
        const contact = await deviceContact(requireRow(actor).userId);
        if (contact.identifier !== identifier)
          throw new ApiError(
            400,
            'INVALID_IDENTITY',
            '请使用当前账号绑定的邮箱',
          );
      }
      await limited(remote, identifier, 8);
      if (!(await rateLimit('user:send:' + digest(identifier), 1, 60)))
        throw new ApiError(429, 'CODE_COOLDOWN', '请在一分钟后重试');
      const code = String(randomInt(0, 1000000)).padStart(6, '0');
      const [row] = await query<{ id: string }>(
        `INSERT INTO identity_challenges(kind,identifier,purpose,actor_id,code_hash) VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [
          input.kind,
          identifier,
          input.purpose,
          actor?.userId ?? null,
          digest(identifier + ':' + input.purpose + ':' + code),
        ],
      );
      const id = requireRow(row).id;
      try {
        await delivery.send('email', identifier, code);
        await query(
          "UPDATE identity_challenges SET state='ready' WHERE id=$1",
          [id],
        );
      } catch {
        await query(
          "UPDATE identity_challenges SET state='failed' WHERE id=$1",
          [id],
        );
        throw new ApiError(
          503,
          'DELIVERY_UNAVAILABLE',
          '验证码暂时无法发送，请稍后重试',
        );
      }
      return { challengeId: id, expiresIn: 600 };
    },
    async register(input: {
      challengeId: string;
      code: string;
      password: string;
      displayName: string;
      deviceLabel: string;
      guestToken?: string | undefined;
    }) {
      const proof = await consume(input.challengeId, input.code, 'register');
      const hash = await hashPassword(input.password);
      return transaction(async (db) => {
        const [u] = await query<{ id: string }>(
          `INSERT INTO users(display_name,account_kind,password_hash) VALUES($1,'registered',$2) RETURNING id`,
          [input.displayName, hash],
          db,
        );
        const id = requireRow(u).id;
        await db.query(
          "INSERT INTO user_identities(user_id,kind,identifier) VALUES($1,'email',$2)",
          [id, proof.identifier],
        );
        await repo.mergeGuest(db, id, input.guestToken);
        return session(db, id, input.deviceLabel);
      });
    },
    async login(
      input: {
        email: string;
        password: string;
        deviceLabel: string;
        guestToken?: string | undefined;
        deviceProof?: DeviceActionProof | undefined;
      },
      remote: string,
      mode: 'app' | 'creator_web' = 'app',
    ) {
      await limited(remote, input.email);
      const [u] = await query<{ id: string; password_hash: string | null }>(
        `SELECT u.id,u.password_hash FROM users u JOIN user_identities i ON i.user_id=u.id WHERE i.kind='email' AND i.identifier=$1 AND u.status='active'`,
        [input.email],
      );
      const valid = await verify(
        u?.password_hash ?? (await dummy),
        input.password,
      );
      if (!valid || !u?.password_hash)
        throw new ApiError(401, 'INVALID_LOGIN', '邮箱或密码不正确');
      if (input.deviceProof)
        await consumeDeviceChallenge(input.deviceProof.challenge, 'login');
      return transaction(async (db) => {
        const [current] = await query<{ password_hash: string }>(
          `SELECT password_hash FROM users WHERE id=$1 AND status='active' FOR UPDATE`,
          [u.id],
          db,
        );
        if (current?.password_hash !== u.password_hash)
          throw new ApiError(
            401,
            'LOGIN_CHANGED',
            '账号状态发生变化，请重新登录',
          );
        await repo.mergeGuest(db, u.id, input.guestToken);
        if (input.deviceProof && mode === 'app') {
          const device = await verifiedDevice(
            db,
            u.id,
            input.deviceProof.deviceId,
          );
          await verifyDeviceAction(
            db,
            device,
            input.deviceProof,
            'login',
            input.email,
          );
        }
        return session(
          db,
          u.id,
          input.deviceLabel,
          mode,
          mode === 'app' ? input.deviceProof?.deviceId : undefined,
        );
      });
    },
    async reset(input: {
      challengeId: string;
      code: string;
      password: string;
    }) {
      const proof = await consume(input.challengeId, input.code, 'reset');
      const hash = await hashPassword(input.password);
      await transaction(async (db) => {
        const [u] = await query<{ id: string }>(
          `SELECT u.id FROM users u JOIN user_identities i ON i.user_id=u.id WHERE i.kind='email' AND i.identifier=$1 AND u.status='active' FOR UPDATE OF u`,
          [proof.identifier],
          db,
        );
        if (u) {
          await db.query(
            'UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1',
            [u.id, hash],
          );
          await db.query(
            'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1',
            [u.id],
          );
        }
      });
      return { ok: true };
    },
    async bind(actor: Identity, input: { challengeId: string; code: string }) {
      const proof = await consume(
        input.challengeId,
        input.code,
        'bind',
        actor.userId,
      );
      await transaction(async (db) => {
        await lockUser(db, actor.userId);
        await db.query(
          'INSERT INTO user_identities(user_id,kind,identifier) VALUES($1,$2,$3)',
          [actor.userId, proof.kind, proof.identifier],
        );
      });
      return { ok: true };
    },
    async changePassword(
      actor: Identity,
      input: { oldPassword: string; password: string },
    ) {
      const [u] = await query<{ password_hash: string | null }>(
        'SELECT password_hash FROM users WHERE id=$1',
        [actor.userId],
      );
      if (
        !u?.password_hash ||
        !(await verify(u.password_hash, input.oldPassword))
      )
        throw new ApiError(
          401,
          'INVALID_LOGIN',
          '原密码不正确；未设置密码请先通过邮箱找回设置',
        );
      const hash = await hashPassword(input.password);
      await transaction(async (db) => {
        await lockUser(db, actor.userId);
        const result = await db.query(
          'UPDATE users SET password_hash=$2 WHERE id=$1 AND password_hash=$3',
          [actor.userId, hash, u.password_hash],
        );
        if (!result.rowCount)
          throw new ApiError(409, 'PASSWORD_CHANGED', '密码已变更，请重新登录');
        await db.query(
          'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1',
          [actor.userId],
        );
      });
      return { ok: true };
    },
    async close(actor: Identity, input: { challengeId: string; code: string }) {
      await consume(input.challengeId, input.code, 'close', actor.userId);
      await transaction(async (db) => {
        await lockUser(db, actor.userId);
        const [pending] = await query(
          `SELECT id FROM purchase_orders WHERE user_id=$1 AND status='pending' AND expires_at>now() LIMIT 1`,
          [actor.userId],
          db,
        );
        if (pending)
          throw new ApiError(409, 'ORDER_PENDING', '请先完成或取消待付款订单');
        await db.query(
          "UPDATE users SET status='closed',closed_at=now(),display_name='已注销用户',password_hash=NULL,avatar_id=NULL,avatar_image=NULL,updated_at=now() WHERE id=$1",
          [actor.userId],
        );
        await db.query('DELETE FROM user_identities WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query(
          'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1',
          [actor.userId],
        );
        await db.query('DELETE FROM favorites WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM drama_ratings WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM daily_checkins WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM rainbow_circle_balances WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM watch_progress WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM fan_members WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query(
          'DELETE FROM creator_follows WHERE user_id=$1 OR creator_id=$1',
          [actor.userId],
        );
        await db.query('DELETE FROM drama_likes WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM community_inbox_reads WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM discussion_likes WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM discussion_posts WHERE author_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM discussion_reports WHERE reporter_id=$1', [
          actor.userId,
        ]);
        await db.query(
          'DELETE FROM creator_applications WHERE applicant_id=$1',
          [actor.userId],
        );
        await db.query('DELETE FROM support_tickets WHERE user_id=$1', [
          actor.userId,
        ]);
        await db.query('DELETE FROM identity_challenges WHERE actor_id=$1', [
          actor.userId,
        ]);
      });
      return { ok: true };
    },
  };
}
async function lockUser(db: Db, id: string) {
  const [u] = await query(
    "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
    [id],
    db,
  );
  if (!u) throw new ApiError(401, 'ACCOUNT_DISABLED', '账号当前不可用');
}
async function verifyChallenge(
  db: Db,
  input: ProofInput,
  purpose: string,
  actorId?: string,
): Promise<Challenge | null> {
  const [row] = await query<Challenge>(
    "SELECT id,kind,identifier,purpose,actor_id,code_hash FROM identity_challenges WHERE id=$1 AND kind='email' AND purpose=$2 AND actor_id IS NOT DISTINCT FROM $3::uuid AND state='ready' AND attempts<5 AND expires_at>now() FOR UPDATE",
    [input.challengeId, purpose, actorId ?? null],
    db,
  );
  if (!row) return null;
  const actual = digest(row.identifier + ':' + row.purpose + ':' + input.code);
  if (timingSafeEqual(Buffer.from(actual), Buffer.from(row.code_hash)))
    return row;
  await db.query(
    'UPDATE identity_challenges SET attempts=attempts+1 WHERE id=$1',
    [row.id],
  );
  return null;
}
async function consume(
  id: string,
  code: string,
  purpose: string,
  actorId?: string,
): Promise<Challenge> {
  const result = await transaction(async (db) => {
    const proof = await verifyChallenge(
      db,
      { challengeId: id, code },
      purpose,
      actorId,
    );
    if (proof)
      await db.query(
        "UPDATE identity_challenges SET state='used' WHERE id=$1",
        [id],
      );
    return proof;
  });
  if (!result) throw invalid();
  return result;
}
async function session(
  db: Db,
  id: string,
  label: string,
  mode: 'app' | 'creator_web' = 'app',
  verifiedDeviceId?: string,
): Promise<UserTokens> {
  await lockUser(db, id);
  const user = requireRow(await repo.profile(id, db));
  const web = mode === 'creator_web';
  if (web && !user.creatorEnabled)
    throw new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');
  const accessToken = (web ? 'ykcw.' : '') + token(),
    refreshToken = (web ? 'disabled.' : '') + token();
  const expiresAt = new Date(
    Date.now() + (web ? 12 * 3600000 : 900000),
  ).toISOString();
  if (verifiedDeviceId)
    await db.query(
      'UPDATE user_sessions SET revoked_at=now() WHERE verified_device_id=$1 AND revoked_at IS NULL',
      [verifiedDeviceId],
    );
  await db.query(
    `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at,verified_device_id)
     VALUES($1,$2,$3,$4,$5,CASE WHEN $6 THEN $5::timestamptz ELSE now()+interval '30 days' END,$7)`,
    [
      id,
      digest(accessToken),
      digest(refreshToken),
      label,
      expiresAt,
      web,
      verifiedDeviceId ?? null,
    ],
  );
  await db.query(
    `UPDATE user_sessions SET revoked_at=now() WHERE id IN (SELECT id FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC,id DESC OFFSET 10)`,
    [id],
  );
  return {
    accessToken,
    refreshToken,
    expiresAt,
    user,
    ...(verifiedDeviceId ? { verifiedDeviceId } : {}),
  };
}
export async function refresh(
  refreshToken: string,
  proof?: DeviceActionProof,
): Promise<UserTokens> {
  if (proof) await consumeDeviceChallenge(proof.challenge, 'refresh');
  const hashed = digest(refreshToken);
  const result = await transaction(async (db) => {
    const [owner] = await query<{ user_id: string }>(
      'SELECT user_id FROM user_sessions s WHERE s.refresh_hash=$1 OR s.id=(SELECT session_id FROM user_refresh_uses WHERE token_hash=$1)',
      [hashed],
      db,
    );
    if (!owner) return null;
    await lockDeviceAccount(db, owner.user_id);
    const [old] = await query<{
      id: string;
      user_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      verified_device_id: string | null;
    }>(
      `SELECT s.id,s.user_id,s.expires_at,s.revoked_at,s.verified_device_id FROM user_sessions s WHERE s.refresh_hash=$1 OR s.id=(SELECT session_id FROM user_refresh_uses WHERE token_hash=$1) FOR UPDATE`,
      [hashed],
      db,
    );
    if (!old || old.revoked_at || old.expires_at.getTime() < Date.now())
      return null;
    if (old.verified_device_id) {
      if (!proof) return null;
      const device = await verifiedDevice(
        db,
        old.user_id,
        old.verified_device_id,
      );
      await verifyDeviceAction(db, device, proof, 'refresh', refreshToken);
    }
    const [replayed] = await query(
      'SELECT token_hash FROM user_refresh_uses WHERE token_hash=$1',
      [digest(refreshToken)],
      db,
    );
    if (replayed) {
      await db.query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [
        old.id,
      ]);
      return null;
    }
    const user = await repo.profile(old.user_id, db);
    if (!user || user.kind !== 'registered') return null;
    const accessToken = token(),
      newRefresh = token(),
      expiresAt = new Date(Date.now() + 900000).toISOString();
    await db.query(
      'INSERT INTO user_refresh_uses(token_hash,session_id) VALUES($1,$2)',
      [digest(refreshToken), old.id],
    );
    await db.query(
      'UPDATE user_sessions SET access_hash=$2,refresh_hash=$3,access_expires_at=$4,last_seen_at=now() WHERE id=$1',
      [old.id, digest(accessToken), digest(newRefresh), expiresAt],
    );
    return {
      accessToken,
      refreshToken: newRefresh,
      expiresAt,
      user,
      ...(old.verified_device_id
        ? { verifiedDeviceId: old.verified_device_id }
        : {}),
    };
  });
  if (!result)
    throw new ApiError(401, 'REFRESH_EXPIRED', '登录已过期，请重新登录');
  return result;
}

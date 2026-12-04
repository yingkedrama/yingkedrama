import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { verify as argonVerify } from '@node-rs/argon2';
const verify: typeof argonVerify = (hash, password, options) =>
  budget('password', 2, () => argonVerify(hash, password, options));
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { digest, rateLimit } from '@shortvideo/runtime';
import { creatorWebToken, email, phone } from '@shortvideo/contracts';
import type { UserTokens } from '@shortvideo/contracts';
import { hashPassword } from './auth';
import { ApiError, requireRow } from '../errors';
import { budget } from '@shortvideo/runtime/security';
import * as repo from '../repositories/identity';
import type { CodeDelivery, DeliveryReceipt } from '../adapters/delivery';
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
  kind: 'email' | 'phone';
  identifier: string;
  purpose: string;
  actor_id: string | null;
  code_hash: string;
  delivery_receipt: DeliveryReceipt | null;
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
  async function consumeCode(
    id: string,
    code: string,
    purpose: string,
    actorId?: string,
  ) {
    const proof = await consume(id, code, purpose, actorId);
    if (proof.delivery_receipt && delivery.approved) {
      // Provider feedback must never invalidate a locally accepted code.
      await delivery.approved(proof.delivery_receipt).catch(() => {});
    }
    return proof;
  }
  async function deviceContact(userId: string) {
    const [contact] = await query<{
      kind: 'email' | 'phone';
      identifier: string;
    }>(
      'SELECT kind,identifier FROM user_identities WHERE user_id=$1 ORDER BY verified_at,id LIMIT 1',
      [userId],
    );
    if (!contact)
      throw new ApiError(
        403,
        'DEVICE_CONTACT_REQUIRED',
        '请先验证账号联系方式',
      );
    return contact;
  }
  return {
    deviceContact,
    async verifyDeviceReplacement(actor: Identity, proof: ProofInput) {
      const verified = await consumeCode(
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
          '请验证账号最早绑定的联系方式',
        );
      return verified;
    },
    async challenge(
      input: { kind: 'email' | 'phone'; identifier: string; purpose: string },
      remote: string,
      actor?: Identity,
    ) {
      const identifier = (input.kind === 'email' ? email : phone).parse(
        input.identifier,
      );
      if (
        (input.purpose === 'register' || input.purpose === 'reset') &&
        input.kind !== 'email'
      )
        throw new ApiError(
          400,
          'INVALID_PURPOSE',
          '邮箱用于注册或密码找回，手机号使用验证码登录',
        );
      if (input.purpose === 'login' && input.kind !== 'phone')
        throw new ApiError(400, 'INVALID_PURPOSE', '邮箱请使用密码登录');
      const changingPhone =
        input.purpose === 'change_phone_old' ||
        input.purpose === 'change_phone_new';
      if (changingPhone && input.kind !== 'phone')
        throw new ApiError(400, 'INVALID_PURPOSE', '请使用手机号验证');
      if (
        changingPhone ||
        ['bind', 'close', 'replace_device'].includes(input.purpose)
      )
        registered(requireRow(actor));
      if (
        ['close', 'change_phone_old', 'replace_device'].includes(input.purpose)
      ) {
        const [own] = await query(
          'SELECT id FROM user_identities WHERE user_id=$1 AND kind=$2 AND identifier=$3',
          [actor?.userId, input.kind, identifier],
        );
        const contact =
          input.purpose === 'replace_device' && actor
            ? await deviceContact(actor.userId)
            : null;
        if (
          !own ||
          (contact &&
            (contact.kind !== input.kind || contact.identifier !== identifier))
        )
          throw new ApiError(
            400,
            'INVALID_IDENTITY',
            '请使用当前账号绑定的邮箱或手机号',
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
        const receipt = await delivery.send(input.kind, identifier, code);
        await query(
          "UPDATE identity_challenges SET state='ready',delivery_receipt=$2 WHERE id=$1",
          [id, receipt ?? null],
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
      const proof = await consumeCode(
        input.challengeId,
        input.code,
        'register',
      );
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
    async phoneLogin(
      input: {
        challengeId: string;
        code: string;
        deviceLabel: string;
        guestToken?: string | undefined;
      },
      mode: 'app' | 'creator_web' = 'app',
    ) {
      const proof = await consumeCode(input.challengeId, input.code, 'login');
      return transaction(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          'phone:' + proof.identifier,
        ]);
        let [u] = await query<{ id: string; status: string }>(
          'SELECT u.id,u.status FROM users u JOIN user_identities i ON i.user_id=u.id WHERE i.kind=$1 AND i.identifier=$2 FOR UPDATE OF u',
          [proof.kind, proof.identifier],
          db,
        );
        if (!u && mode === 'creator_web')
          throw new ApiError(
            403,
            'CREATOR_REQUIRED',
            '请先在 App 注册并联系运营开通创作者身份',
          );
        if (!u) {
          const [newUser] = await query<{ id: string; status: string }>(
            `INSERT INTO users(display_name,account_kind) VALUES('故事收藏家','registered') RETURNING id,status`,
            [],
            db,
          );
          u = requireRow(newUser);
          await db.query(
            "INSERT INTO user_identities(user_id,kind,identifier) VALUES($1,'phone',$2)",
            [u.id, proof.identifier],
          );
        }
        if (u.status !== 'active')
          throw new ApiError(403, 'ACCOUNT_DISABLED', '账号当前不可用');
        await repo.mergeGuest(db, u.id, input.guestToken);
        return session(db, u.id, input.deviceLabel, mode);
      });
    },
    async reset(input: {
      challengeId: string;
      code: string;
      password: string;
    }) {
      const proof = await consumeCode(input.challengeId, input.code, 'reset');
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
      const proof = await consumeCode(
        input.challengeId,
        input.code,
        'bind',
        actor.userId,
      );
      await transaction(async (db) => {
        if (proof.kind === 'phone')
          await db.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            ['phone:' + proof.identifier],
          );
        await lockUser(db, actor.userId);
        await db.query(
          'INSERT INTO user_identities(user_id,kind,identifier) VALUES($1,$2,$3)',
          [actor.userId, proof.kind, proof.identifier],
        );
      });
      return { ok: true };
    },
    async changePhone(
      actor: Identity,
      input: { current: ProofInput; replacement: ProofInput },
    ) {
      const result = await transaction(async (db) => {
        // Lock both proofs in a stable order. Wrong attempts commit without consuming the valid proof.
        await db.query(
          'SELECT id FROM identity_challenges WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
          [[input.current.challengeId, input.replacement.challengeId]],
        );
        const current = await verifyChallenge(
          db,
          input.current,
          'change_phone_old',
          actor.userId,
        );
        if (!current) return 'invalid_current';
        const replacement = await verifyChallenge(
          db,
          input.replacement,
          'change_phone_new',
          actor.userId,
        );
        if (!replacement) return 'invalid_replacement';
        if (current.identifier === replacement.identifier) return 'same';
        for (const identifier of [
          current.identifier,
          replacement.identifier,
        ].sort())
          await db.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            ['phone:' + identifier],
          );
        await lockUser(db, actor.userId);
        const [owner] = await query(
          "SELECT id FROM user_identities WHERE kind='phone' AND identifier=$1",
          [replacement.identifier],
          db,
        );
        if (owner) return 'taken';
        const updated = await db.query(
          "UPDATE user_identities SET identifier=$3,verified_at=now() WHERE user_id=$1 AND kind='phone' AND identifier=$2",
          [actor.userId, current.identifier, replacement.identifier],
        );
        if (!updated.rowCount) return 'changed';
        await db.query(
          "UPDATE identity_challenges SET state='used' WHERE id=ANY($1::uuid[])",
          [[current.id, replacement.id]],
        );
        await db.query(
          'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
          [actor.userId],
        );
        return 'ok';
      });
      if (result === 'invalid_current')
        throw new ApiError(
          400,
          'PHONE_CHANGE_OLD_CODE_INVALID',
          '原手机号验证码无效、过期或已使用',
        );
      if (result === 'invalid_replacement') throw invalid();
      if (result !== 'ok')
        throw new ApiError(
          409,
          'PHONE_CHANGE_CONFLICT',
          result === 'taken'
            ? '该手机号已绑定其他账号'
            : result === 'same'
              ? '请填写不同的新手机号'
              : '当前绑定已变更，请重新验证',
        );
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
      await consumeCode(input.challengeId, input.code, 'close', actor.userId);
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
          "UPDATE users SET status='closed',closed_at=now(),display_name='已注销用户',password_hash=NULL,updated_at=now() WHERE id=$1",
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
    "SELECT id,kind,identifier,purpose,actor_id,code_hash,delivery_receipt FROM identity_challenges WHERE id=$1 AND purpose=$2 AND actor_id IS NOT DISTINCT FROM $3::uuid AND state='ready' AND attempts<5 AND expires_at>now() FOR UPDATE",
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

import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { verifyAssertion } from 'node-app-attest';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { key, redis } from '@shortvideo/runtime';
import { z } from 'zod';
import { ApiError } from '../errors';
import {
  attestationProof,
  iosAssertionPolicy,
  verifyDeviceAttestation,
} from '../security/device-attestation';
import type { Identity } from './identity';

const challengePattern = z.string().regex(/^[a-f0-9]{64}$/);
const deviceId = z.uuid();
export const actionProof = z
  .object({
    challenge: challengePattern,
    deviceId,
    assertion: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(2048),
  })
  .strict();
export type DeviceActionProof = z.infer<typeof actionProof>;
export const enrollment = z
  .object({
    challenge: challengePattern,
    attestation: attestationProof,
    replaceDeviceId: deviceId.optional(),
    verification: z
      .object({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/) })
      .strict(),
  })
  .strict();

export const deviceChallengePurpose = z.enum([
  'enroll',
  'login',
  'refresh',
  'play',
  'renew',
  'play-p2p',
  'renew-p2p',
  'p2p',
]);
type Purpose = z.infer<typeof deviceChallengePurpose>;
export async function issueDeviceChallenge(
  purpose: Purpose,
  sessionId?: string,
) {
  const challenge = randomBytes(32).toString('hex');
  await redis.set(
    key('device-challenge:v1:' + challenge),
    purpose + ':' + (sessionId ?? ''),
    'EX',
    120,
    'NX',
  );
  return { challenge, expiresIn: 120 };
}

export async function consumeDeviceChallenge(
  challenge: string,
  purpose: Purpose,
  sessionId?: string,
) {
  const stored = await redis.getdel(key('device-challenge:v1:' + challenge));
  if (stored !== purpose + ':' + (sessionId ?? ''))
    throw new ApiError(
      403,
      'DEVICE_CHALLENGE_INVALID',
      '设备验证已过期，请重试',
    );
}

export interface VerifiedDevice {
  id: string;
  platform: 'ios' | 'android';
  publicKey: string;
  mediaPublicKey: string;
  assertionCounter: string;
}
const untrusted = () =>
  new ApiError(403, 'DEVICE_PROOF_REQUIRED', '请在已验证的设备上继续');
const columns =
  'vd.id,vd.platform,vd.public_key AS "publicKey",vd.media_public_key AS "mediaPublicKey",vd.assertion_counter::text AS "assertionCounter"';
export async function verifiedDevice(db: Db, userId: string, id: string) {
  const [device] = await query<VerifiedDevice>(
    `SELECT ${columns} FROM verified_devices vd WHERE vd.id=$1 AND vd.user_id=$2 AND vd.revoked_at IS NULL FOR UPDATE`,
    [id, userId],
    db,
  );
  if (!device) throw untrusted();
  return device;
}

export async function verifyDeviceAction(
  db: Db,
  device: VerifiedDevice,
  proof: DeviceActionProof,
  purpose: Exclude<Purpose, 'enroll'>,
  context: string,
) {
  if (proof.deviceId !== device.id) throw untrusted();
  const payload = ['yk-device-v1', purpose, proof.challenge, context].join(
    '\n',
  );
  const signature = Buffer.from(proof.assertion, 'base64url');
  const publicKey = createPublicKey({
    key: Buffer.from(device.publicKey, 'base64url'),
    format: 'der',
    type: 'spki',
  });
  if (device.platform === 'android') {
    if (!verify('sha256', Buffer.from(payload), publicKey, signature))
      throw untrusted();
    return;
  }
  let next: number;
  try {
    const { teamIdentifier, bundleIdentifier } = iosAssertionPolicy(signature);
    next = verifyAssertion({
      assertion: signature,
      payload,
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      teamIdentifier,
      bundleIdentifier,
      signCount: Number(device.assertionCounter),
    }).signCount;
  } catch {
    throw untrusted();
  }
  await db.query(
    'UPDATE verified_devices SET assertion_counter=$2 WHERE id=$1',
    [device.id, next],
  );
}

export async function lockDeviceAccount(db: Db, userId: string) {
  const [user] = await query(
    "SELECT id FROM users WHERE id=$1 AND account_kind='registered' AND status='active' FOR UPDATE",
    [userId],
    db,
  );
  if (!user) throw untrusted();
}

export async function deviceForSession(
  db: Db,
  identity: Identity,
  proof: DeviceActionProof,
) {
  const [device] = await query<VerifiedDevice>(
    `SELECT ${columns} FROM user_sessions a
     JOIN verified_devices vd ON vd.id=a.verified_device_id AND vd.user_id=a.user_id AND vd.revoked_at IS NULL
     WHERE a.id=$1 AND a.user_id=$2 AND vd.id=$3 AND a.revoked_at IS NULL
       AND a.access_expires_at>now() AND a.expires_at>now() FOR UPDATE OF a,vd`,
    [identity.sessionId, identity.userId, proof.deviceId],
    db,
  );
  if (!device) throw untrusted();
  return device;
}

export function listVerifiedDevices(userId: string) {
  return query(
    'SELECT id,slot,platform,created_at AS "createdAt" FROM verified_devices WHERE user_id=$1 AND revoked_at IS NULL ORDER BY slot',
    [userId],
  );
}

export async function enrollDevice(
  identity: Identity,
  input: z.infer<typeof enrollment>,
  verifyReplacement: () => Promise<unknown>,
) {
  if (!identity.sessionId || !identity.registered) throw untrusted();
  await consumeDeviceChallenge(input.challenge, 'enroll', identity.sessionId);
  const { publicKey, mediaPublicKey } = await verifyDeviceAttestation(
    input.attestation,
    input.challenge,
  );
  await verifyReplacement();
  return transaction(async (db) => {
    await lockDeviceAccount(db, identity.userId);
    const [session] = await query(
      'SELECT id FROM user_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() AND access_expires_at>now() AND (verified_device_id IS NULL OR verified_device_id IN (SELECT id FROM verified_devices WHERE user_id=$2 AND public_key=$3 AND revoked_at IS NULL)) FOR UPDATE',
      [identity.sessionId, identity.userId, publicKey],
      db,
    );
    if (!session) throw untrusted();
    const active = await query<{
      id: string;
      slot: number;
      public_key: string;
    }>(
      'SELECT id,slot,public_key FROM verified_devices WHERE user_id=$1 AND revoked_at IS NULL ORDER BY slot',
      [identity.userId],
      db,
    );
    let id = active.find((row) => row.public_key === publicKey)?.id;
    if (!id) {
      let slot = [1, 2].find(
        (value) => !active.some((row) => row.slot === value),
      );
      if (input.replaceDeviceId) {
        const target = active.find((row) => row.id === input.replaceDeviceId);
        if (!target) throw new ApiError(404, 'DEVICE_NOT_FOUND', '设备已移除');
        await removeVerifiedDevice(db, identity.userId, target.id);
        slot = target.slot;
      }
      if (!slot)
        throw new ApiError(
          409,
          'DEVICE_SLOTS_FULL',
          '已绑定两台设备，请先验证并移除旧设备',
        );
      const [created] = await query<{ id: string }>(
        'INSERT INTO verified_devices(user_id,slot,platform,public_key,media_public_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT (public_key) WHERE revoked_at IS NULL DO NOTHING RETURNING id',
        [
          identity.userId,
          slot,
          input.attestation.platform,
          publicKey,
          mediaPublicKey,
        ],
        db,
      );
      if (!created) throw untrusted();
      id = created.id;
    }
    if (!id) throw new Error('Device was not recorded');
    await db.query(
      'UPDATE user_sessions SET verified_device_id=$2 WHERE id=$1',
      [identity.sessionId, id],
    );
    return { deviceId: id };
  });
}

export async function removeVerifiedDevice(db: Db, userId: string, id: string) {
  await lockDeviceAccount(db, userId);
  const recent = await query(
    "SELECT 1 FROM verified_devices WHERE user_id=$1 AND revoked_at>now()-interval '30 days' LIMIT 1",
    [userId],
    db,
  );
  if (recent.length)
    throw new ApiError(
      409,
      'DEVICE_REPLACEMENT_LIMIT',
      '每 30 天仅可更换一次绑定设备',
    );
  const [removed] = await query(
    'UPDATE verified_devices SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id',
    [id, userId],
    db,
  );
  if (!removed) throw new ApiError(404, 'DEVICE_NOT_FOUND', '设备已移除');
  await db.query(
    'UPDATE user_sessions SET revoked_at=now() WHERE verified_device_id=$1 AND revoked_at IS NULL',
    [id],
  );
  await db.query(
    'UPDATE playback_sessions SET revoked_at=now() WHERE verified_device_id=$1 AND revoked_at IS NULL',
    [id],
  );
}

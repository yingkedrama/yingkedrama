import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { redis, key, digest, env, rateLimit } from '@shortvideo/runtime';
import { uuid } from '@shortvideo/contracts';
import { authenticateHash } from './auth';
import { relayTarget } from './uploads';
import { releaseUploadTarget } from './app-releases';
import { ApiError } from '../errors';

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const record = z
  .object({
    scope: z.enum(['media', 'app']).default('media'),
    sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    uploadId: uuid,
    partNumber: z.number().int().min(1).max(10000).nullable(),
    expiresAt: z.number().int(),
  })
  .strict();

export async function uploadRelayUrl(
  adminToken: string,
  uploadId: string,
  partNumber: number | null,
  scope: 'media' | 'app' = 'media',
) {
  const value = process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
  if (!value) return null;
  const origin = new URL(value);
  if (
    origin.origin !== value ||
    !['http:', 'https:'].includes(origin.protocol) ||
    (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:')
  )
    throw new ApiError(503, 'UPLOAD_RELAY_CONFIGURATION', '上传入口配置无效');
  if (!/^[a-f0-9]{64}$/.test(adminToken))
    throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
  const token = randomBytes(32).toString('hex');
  const data = record.parse({
    scope,
    sessionHash: digest(adminToken),
    uploadId,
    partNumber,
    expiresAt: Date.now() + 180000,
  });
  await redis.set(
    key('upload-relay:' + hash(token)),
    JSON.stringify(data),
    'EX',
    180,
  );
  return origin.origin + '/uploads/' + token;
}

export async function authorizeUploadRelay(
  token: string,
  length: string,
  origin: string,
) {
  if (!/^[a-f0-9]{64}$/.test(token) || origin !== env.ADMIN_ORIGIN)
    throw new ApiError(403, 'UPLOAD_UNAUTHORIZED', '上传凭证无效');
  if (!/^[1-9][0-9]{0,8}$/.test(length))
    throw new ApiError(400, 'UPLOAD_LENGTH', '上传大小无效');
  const raw = await redis.get(key('upload-relay:' + hash(token)));
  if (!raw) throw new ApiError(401, 'UPLOAD_EXPIRED', '上传凭证已过期');
  const data = record.parse(JSON.parse(raw));
  if (data.expiresAt <= Date.now())
    throw new ApiError(401, 'UPLOAD_EXPIRED', '上传凭证已过期');
  const session = await authenticateHash(data.sessionHash);
  await rateLimit('upload-relay:' + session.actor.id, 120, 60);
  const target = await (
    data.scope === 'app' ? releaseUploadTarget : relayTarget
  )(session.actor, data.uploadId, data.partNumber);
  if (
    target.sizeBytes !== Number(length) ||
    target.sizeBytes > 20 * 1024 * 1024
  )
    throw new ApiError(400, 'UPLOAD_LENGTH', '上传大小不匹配');
  return target;
}

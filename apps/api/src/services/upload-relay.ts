import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { redis, key, digest, env, rateLimit } from '@shortvideo/runtime';
import { creatorWebToken, uuid } from '@shortvideo/contracts';
import { authenticateHash } from './auth';
import { relayTarget } from './uploads';
import { releaseUploadTarget } from './app-releases';
import { ApiError } from '../errors';
import { identifyCreatorHash } from './identity';

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const record = z
  .object({
    scope: z.enum(['media', 'app', 'creator']).default('media'),
    creatorDramaId: uuid.optional(),
    sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    uploadId: uuid,
    partNumber: z.number().int().min(1).max(10000).nullable(),
    expiresAt: z.number().int(),
  })
  .strict();

export async function uploadRelayUrl(
  sessionToken: string,
  uploadId: string,
  partNumber: number | null,
  scope: 'media' | 'app' | { creatorDramaId: string } = 'media',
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
  const creator = typeof scope === 'object';
  if (!(creator ? creatorWebToken : /^[a-f0-9]{64}$/).test(sessionToken))
    throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
  const token = randomBytes(32).toString('hex');
  const data = record.parse({
    scope: creator ? 'creator' : scope,
    ...(creator ? scope : {}),
    sessionHash: digest(sessionToken),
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
  const creatorOrigin =
    process.env.CREATOR_WEB_ORIGIN ?? 'http://localhost:3001';
  if (
    !/^[a-f0-9]{64}$/.test(token) ||
    (origin !== env.ADMIN_ORIGIN && origin !== creatorOrigin)
  )
    throw new ApiError(403, 'UPLOAD_UNAUTHORIZED', '上传凭证无效');
  if (!/^[1-9][0-9]{0,8}$/.test(length))
    throw new ApiError(400, 'UPLOAD_LENGTH', '上传大小无效');
  const raw = await redis.get(key('upload-relay:' + hash(token)));
  if (!raw) throw new ApiError(401, 'UPLOAD_EXPIRED', '上传凭证已过期');
  const data = record.parse(JSON.parse(raw));
  if (data.expiresAt <= Date.now())
    throw new ApiError(401, 'UPLOAD_EXPIRED', '上传凭证已过期');
  if (origin !== (data.scope === 'creator' ? creatorOrigin : env.ADMIN_ORIGIN))
    throw new ApiError(403, 'UPLOAD_UNAUTHORIZED', '上传凭证无效');
  let target: Awaited<ReturnType<typeof relayTarget>>;
  if (data.scope === 'creator') {
    if (!data.creatorDramaId)
      throw new ApiError(403, 'UPLOAD_UNAUTHORIZED', '上传凭证无效');
    const identity = await identifyCreatorHash(data.sessionHash);
    await rateLimit('upload-relay:creator:' + identity.userId, 120, 60);
    target = await relayTarget(
      { id: identity.userId, role: 'creator', dramaId: data.creatorDramaId },
      data.uploadId,
      data.partNumber,
    );
  } else {
    const { actor } = await authenticateHash(data.sessionHash);
    await rateLimit('upload-relay:' + actor.id, 120, 60);
    target = await (data.scope === 'app' ? releaseUploadTarget : relayTarget)(
      actor,
      data.uploadId,
      data.partNumber,
    );
  }
  if (
    target.sizeBytes !== Number(length) ||
    target.sizeBytes > 20 * 1024 * 1024
  )
    throw new ApiError(400, 'UPLOAD_LENGTH', '上传大小不匹配');
  return target;
}

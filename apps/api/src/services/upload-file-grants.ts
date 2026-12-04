import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  digest,
  env,
  key,
  rateLimit,
  redis,
  storage,
} from '@shortvideo/runtime';
import { secretEqual } from '@shortvideo/runtime/security';
import { fragmentKey } from '@shortvideo/runtime/upload-source';
import { ApiError } from '../errors';
import { readAdminSession } from './auth';

const grantSeconds = 15 * 60;
const fenceSeconds = grantSeconds + 60;
const contentType = 'application/octet-stream';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.object({
  tokenHash: hash,
  sessionHash: hash,
  bucket: z.string().min(1),
  objectKey: z.string().min(1),
  sizeBytes: z.number().int().min(1).max(2_147_483_648),
  chunkBytes: z
    .number()
    .int()
    .min(1)
    .max(20 * 1024 * 1024),
  expiresAt: z.number().int(),
});
const uploadKey = (id: string) => key('admin-upload-grant:' + id);
const operatorKey = (id: string) => key('admin-upload-operator:' + id);

// Versions are decimal bigint strings; Lua numbers cannot compare the full range.
const advanceOperator = `
  local previous=redis.call('GET',KEYS[1])
  local version=ARGV[1]
  if previous and (#previous>#version or (#previous==#version and previous>version)) then return 0 end
  redis.call('SET',KEYS[1],version,'EX',ARGV[2])
  return 1
`;
const writeGrant = `
  if redis.call('GET',KEYS[1])=='closed' then return 0 end
  redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2])
  return 1
`;

export const advanceOperatorFileVersion = (id: string, version: string) =>
  redis.eval(advanceOperator, 1, operatorKey(id), version, fenceSeconds);

export const fileGrantsEnabled = () =>
  process.env.UPLOAD_RELAY_FILE_GRANT_ENABLED !== 'false' &&
  Boolean(process.env.UPLOAD_RELAY_PUBLIC_BASE_URL);

export async function issueFileGrant(
  origin: string,
  id: string,
  sessionHash: string,
  session: Awaited<ReturnType<typeof readAdminSession>>,
  target: Pick<
    z.infer<typeof record>,
    'bucket' | 'objectKey' | 'sizeBytes' | 'chunkBytes' | 'expiresAt'
  >,
) {
  const now = Date.now();
  const expiresAt = Math.min(
    target.expiresAt,
    session.expiresAt,
    now + grantSeconds * 1000,
  );
  const seconds = Math.ceil((expiresAt - now) / 1000);
  if (seconds < 1)
    throw new ApiError(409, 'UPLOAD_EXPIRED', '上传已过期，请重新选择文件');
  const token = randomBytes(32).toString('hex');
  const grant = record.parse({
    ...target,
    expiresAt,
    sessionHash,
    tokenHash: digest(token),
  });
  // Locks serialize issuance with account changes and upload completion. The
  // Redis checks also reject delayed writes after an ambiguous connection timeout.
  if (
    session.role === 'operator' &&
    (await advanceOperatorFileVersion(session.actorId, session.version)) !== 1
  )
    return null;
  if (
    (await redis.eval(
      writeGrant,
      1,
      uploadKey(id),
      JSON.stringify(grant),
      seconds,
    )) !== 1
  )
    return null;
  return { url: origin + '/uploads/' + token + '?upload=' + id, expiresAt };
}

export const revokeFileGrant = (id: string) =>
  redis.set(uploadKey(id), 'closed', 'EX', fenceSeconds);

export async function authorizeFilePart(
  uploadId: string,
  token: string,
  part: number,
  length: string,
  origin: string,
) {
  if (!fileGrantsEnabled() || origin !== env.ADMIN_ORIGIN)
    throw new ApiError(403, 'UPLOAD_UNAUTHORIZED', '上传凭证无效');
  const raw = await redis.get(uploadKey(uploadId));
  const grant = raw && raw !== 'closed' ? record.parse(JSON.parse(raw)) : null;
  if (
    !grant ||
    grant.expiresAt <= Date.now() ||
    !secretEqual(grant.tokenHash, digest(token))
  )
    throw new ApiError(401, 'UPLOAD_EXPIRED', '上传凭证已过期');
  const remaining = grant.sizeBytes - (part - 1) * grant.chunkBytes;
  const sizeBytes = Math.min(grant.chunkBytes, remaining);
  if (
    !Number.isSafeInteger(part) ||
    part < 1 ||
    sizeBytes <= 0 ||
    String(sizeBytes) !== length
  )
    throw new ApiError(400, 'UPLOAD_LENGTH', '上传分片或大小不匹配');
  const session = await readAdminSession(grant.sessionHash);
  if (
    session.role === 'operator' &&
    (await redis.get(operatorKey(session.actorId))) !== session.version
  )
    throw new ApiError(
      401,
      'SESSION_REVOKED',
      '账号状态或权限已变更，请重新登录',
    );
  await rateLimit('upload-relay:video:' + session.actorId, 180, 60);
  return {
    url: await storage.putUrl(
      grant.bucket,
      fragmentKey(grant.objectKey, part),
      contentType,
      true,
      sizeBytes,
    ),
    contentType,
  };
}

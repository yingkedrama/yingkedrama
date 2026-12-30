import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { digest, env, storage } from '@shortvideo/runtime';
import {
  fragmentKey,
  sourceEtags,
  sourceSha256,
} from '@shortvideo/runtime/upload-source';
import {
  blobUploadBucket,
  blobFileUploadUrl,
  blobMultipartGrant,
  blobUploadUrl,
  headBlobUpload,
  isBlobUpload,
} from '@shortvideo/runtime/upload-blob';
import type { Actor, UploadTicket } from '@shortvideo/contracts';
import type { z } from 'zod';
import {
  uploadInput,
  completedParts,
  maxCreatorVideoBytes,
} from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import type { CreatorActor } from '../repositories/auth';
import { episodeCreator } from '../repositories/content';
import { idempotent } from './idempotency';
import { ApiError, conflict, requireRow } from '../errors';
import { saveCardImage, saveDisplayImage } from './asset-images';
import { creatorKey, requireCreatorUpload } from './creator-studio';
import { issueFileGrant, revokeFileGrant } from './upload-file-grants';
import { readAdminSession } from './auth';

const DIRECT_CHUNK = 10 * 1024 * 1024;
const RELAY_CHUNK = 3 * 1024 * 1024;
// Blob recommends multipart above 100 MB. Keep the transport fixed on retries.
const BLOB_SINGLE_PUT_BYTES = 100_000_000;
type UploadActor = Actor | (CreatorActor & { dramaId: string });
const uploadActorKey = (actor: UploadActor) =>
  actor.role === 'creator' ? creatorKey(actor) : actor.id;
interface UploadRow {
  id: string;
  kind: 'image' | 'video';
  bucket: string;
  object_key: string;
  expected_bytes: string;
  status: string;
  multipart_upload_id: string | null;
  created_by_actor: string;
  creator_drama_id: string | null;
  expires_at: Date;
  episode_id: string | null;
  mime_type: string;
  original_name: string;
  chunk_bytes: number;
  transport: 'multipart' | 'objects' | 'blob-multipart' | 'blob-put';
  source_etags: string[] | null;
  source_blob_etag: string | null;
}
async function requireUploadCreator(episodeId: string, db?: Db) {
  const { creatorUserId } = requireRow(await episodeCreator(episodeId, db));
  if (!creatorUserId)
    throw new ApiError(
      409,
      'CREATOR_BINDING_REQUIRED',
      '请先为剧目绑定创作者账号',
    );
}
async function owned(actor: UploadActor, id: string, lockedDb?: Db) {
  const u = requireRow(
    (
      await query<UploadRow>(
        lockedDb
          ? 'SELECT * FROM upload_sessions WHERE id=$1 FOR UPDATE'
          : 'SELECT * FROM upload_sessions WHERE id=$1',
        [id],
        lockedDb,
      )
    )[0],
  );
  if (actor.role === 'creator') {
    if (
      u.creator_drama_id !== actor.dramaId ||
      u.created_by_actor !== creatorKey(actor)
    )
      throw new ApiError(404, 'NOT_FOUND', '上传记录不存在');
    await transaction((db) => requireCreatorUpload(db, actor, u.episode_id));
  } else if (
    u.creator_drama_id ||
    (actor.role !== 'system_admin' && u.created_by_actor !== actor.id)
  )
    throw new ApiError(403, 'UPLOAD_OWNER', '不能操作其他账号的上传');
  if (u.expires_at.getTime() < Date.now() && u.status !== 'verified')
    throw new ApiError(409, 'UPLOAD_EXPIRED', '上传凭证已过期，请重新选择文件');
  if (actor.role !== 'creator' && u.episode_id && u.status !== 'verified')
    await requireUploadCreator(u.episode_id, lockedDb);
  return u;
}

export async function authorizeFile(
  actor: Actor,
  id: string,
  sessionToken: string,
  relayOrigin: string,
) {
  if (
    !actor.permissions.includes('media:upload') ||
    !/^[a-f0-9]{64}$/.test(sessionToken)
  )
    throw new ApiError(403, 'FORBIDDEN', '没有上传权限');
  const sessionHash = digest(sessionToken);
  const session = await readAdminSession(sessionHash);
  if (session.actorId !== actor.id || session.role !== actor.role)
    throw new ApiError(401, 'SESSION_REVOKED', '登录已失效，请重新登录');
  return transaction(async (db) => {
    const upload = await owned(actor, id, db);
    if (
      upload.kind !== 'video' ||
      upload.transport !== 'objects' ||
      upload.status === 'verified' ||
      isBlobUpload(upload.bucket)
    )
      return null;
    if (!['uploading', 'uploaded'].includes(upload.status))
      throw new ApiError(409, 'UPLOAD_FINISHED', '上传已结束');
    if (actor.role === 'operator') {
      const [account] = await query<{ version: string }>(
        "SELECT token_version::text AS version FROM admin_users WHERE id=$1 AND status='active' FOR SHARE",
        [actor.id],
        db,
      );
      if (account?.version !== session.version)
        throw new ApiError(
          401,
          'SESSION_REVOKED',
          '账号状态或权限已变更，请重新登录',
        );
    }
    return issueFileGrant(relayOrigin, id, sessionHash, session, {
      bucket: upload.bucket,
      objectKey: upload.object_key,
      sizeBytes: Number(upload.expected_bytes),
      chunkBytes: upload.chunk_bytes,
      expiresAt: upload.expires_at.getTime(),
    });
  });
}
export async function ticket(
  actor: UploadActor,
  requestId: string,
  key: string,
  input: z.infer<typeof uploadInput>,
  preferDirect = false,
  supportsBlob = false,
  supportsBlobMultipart = false,
): Promise<UploadTicket> {
  const configuredChunk = Number(
    process.env.UPLOAD_RELAY_CHUNK_BYTES ?? DIRECT_CHUNK,
  );
  if (![DIRECT_CHUNK, RELAY_CHUNK].includes(configuredChunk))
    throw new ApiError(503, 'UPLOAD_RELAY_CONFIGURATION', '上传分片配置无效');
  const chunk = process.env.UPLOAD_RELAY_PUBLIC_BASE_URL
    ? configuredChunk
    : DIRECT_CHUNK;
  const { id } = await transaction((db) =>
    idempotent(
      db,
      uploadActorKey(actor),
      'upload.create',
      key,
      actor.role === 'creator' ? { ...input, dramaId: actor.dramaId } : input,
      async () => {
        if (actor.role === 'creator')
          await requireCreatorUpload(db, actor, input.episodeId ?? null);
        else if (input.episodeId)
          await requireUploadCreator(input.episodeId, db);
        if (
          actor.role === 'creator' &&
          input.kind === 'video' &&
          input.sizeBytes > maxCreatorVideoBytes
        )
          throw new ApiError(413, 'VIDEO_TOO_LARGE', '单集视频不能超过 900 MB');
        if (
          input.kind === 'image' &&
          chunk === RELAY_CHUNK &&
          input.sizeBytes > RELAY_CHUNK
        )
          throw new ApiError(
            413,
            'IMAGE_TOO_LARGE',
            '当前上传入口单张图片最大 3 MiB，请压缩后上传',
          );
        const blobBucket =
          input.kind === 'video' &&
          preferDirect &&
          supportsBlob &&
          directEnabled(actor)
            ? blobUploadBucket()
            : null;
        const uploadChunk = blobBucket ? DIRECT_CHUNK : chunk;
        const blobTransport =
          supportsBlobMultipart && input.sizeBytes > BLOB_SINGLE_PUT_BYTES
            ? 'blob-multipart'
            : 'blob-put';
        const id = randomUUID(),
          bucket =
            blobBucket ??
            (input.kind === 'video'
              ? env.S3_BUCKET_ORIGINALS
              : env.S3_BUCKET_MEDIA);
        const objectKey =
          input.kind === 'video'
            ? `originals/${id}/source`
            : `assets/${id}/image`;
        await db.query(
          `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,episode_id,mime_type,original_name,chunk_bytes,transport,creator_drama_id) VALUES($1,$2,$3,$4,$5,$6,now()+interval '24 hours',$7,$8,$9,$10,$11,$12)`,
          [
            id,
            input.kind,
            bucket,
            objectKey,
            input.sizeBytes,
            uploadActorKey(actor),
            input.episodeId ?? null,
            input.mimeType,
            input.name,
            uploadChunk,
            blobBucket
              ? blobTransport
              : input.kind === 'video' && uploadChunk === RELAY_CHUNK
                ? 'objects'
                : 'multipart',
            actor.role === 'creator' ? actor.dramaId : null,
          ],
        );
        await audit(db, actor, requestId, 'upload.create', 'upload', id);
        return { id };
      },
    ),
  );
  let u = await owned(actor, id);
  if (u.transport === 'blob-put') {
    if (!['uploading', 'verified'].includes(u.status))
      throw new ApiError(409, 'UPLOAD_FINISHED', '上传已结束');
    return {
      id,
      method: 'PUT',
      url:
        u.status === 'verified'
          ? null
          : await blobFileUploadUrl(
              u.bucket,
              u.object_key,
              Number(u.expected_bytes),
              u.expires_at.getTime(),
              u.mime_type,
            ),
      chunkBytes: Number(u.expected_bytes),
      partCount: 1,
      directFile: true,
    };
  }
  if (u.status === 'verified')
    return {
      id,
      method: input.kind === 'image' ? 'PUT' : 'MULTIPART',
      url: null,
      chunkBytes: u.chunk_bytes,
      partCount: Math.ceil(Number(u.expected_bytes) / u.chunk_bytes),
    };
  if (u.transport === 'blob-multipart')
    return {
      id,
      method: 'MULTIPART',
      url: null,
      chunkBytes: u.chunk_bytes,
      partCount: Math.ceil(Number(u.expected_bytes) / u.chunk_bytes),
      directParts: true,
      blobMultipart: await grantBlobMultipart(u),
    };
  if (
    u.kind === 'video' &&
    u.transport === 'multipart' &&
    !u.multipart_upload_id
  ) {
    const created = await storage.multipart(
      u.bucket,
      u.object_key,
      u.mime_type,
    );
    if (!created.UploadId) throw new Error('Missing multipart ID');
    const rows = await query(
      'UPDATE upload_sessions SET multipart_upload_id=$2 WHERE id=$1 AND multipart_upload_id IS NULL RETURNING id',
      [id, created.UploadId],
    );
    if (!rows.length)
      await storage.abort(u.bucket, u.object_key, created.UploadId);
    u = await owned(actor, id);
  }
  return {
    id,
    method: u.kind === 'video' ? 'MULTIPART' : 'PUT',
    url:
      u.kind === 'image'
        ? await storage.putUrl(
            u.bucket,
            u.object_key,
            u.mime_type,
            false,
            actor.role === 'creator' ? Number(u.expected_bytes) : undefined,
          )
        : null,
    chunkBytes: u.chunk_bytes,
    partCount: Math.ceil(Number(u.expected_bytes) / u.chunk_bytes),
    ...(preferDirect && directVideoParts(actor, u)
      ? { directParts: true }
      : {}),
    ...(isBlobUpload(u.bucket) ? { partChecksum: 'sha256' as const } : {}),
  };
}
export async function part(actor: UploadActor, id: string, partNumber: number) {
  const u = await videoParts(actor, id, [partNumber]);
  return { url: await signPart(u, partNumber, actor.role === 'creator') };
}

function directEnabled(actor: UploadActor) {
  const setting = process.env.DIRECT_VIDEO_UPLOAD;
  const surface = actor.role === 'creator' ? 'creator' : 'admin';
  return setting === 'both' || setting === surface;
}

export function directVideoParts(actor: UploadActor, upload: UploadRow) {
  return (
    upload.transport === 'objects' &&
    (isBlobUpload(upload.bucket) || directEnabled(actor))
  );
}

export function blobVideoParts(upload: UploadRow) {
  return isBlobUpload(upload.bucket);
}

function grantBlobMultipart(u: UploadRow) {
  if (u.transport !== 'blob-multipart' || u.status !== 'uploading')
    throw new ApiError(409, 'UPLOAD_FINISHED', '上传已结束');
  return blobMultipartGrant(
    u.bucket,
    u.object_key,
    Number(u.expected_bytes),
    u.expires_at.getTime(),
  );
}

export async function renewBlobMultipart(actor: UploadActor, id: string) {
  return grantBlobMultipart(await owned(actor, id));
}

export async function videoParts(
  actor: UploadActor,
  id: string,
  partNumbers: readonly number[],
) {
  const u = await owned(actor, id);
  const count = Math.ceil(Number(u.expected_bytes) / u.chunk_bytes);
  if (
    u.transport === 'blob-put' ||
    u.transport === 'blob-multipart' ||
    (u.transport === 'multipart' && !u.multipart_upload_id) ||
    u.kind !== 'video' ||
    !['uploading', 'uploaded'].includes(u.status) ||
    partNumbers.some((partNumber) => partNumber < 1 || partNumber > count)
  )
    throw new ApiError(400, 'INVALID_PART', '无效的上传分段');
  if (
    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL &&
    process.env.UPLOAD_RELAY_CHUNK_BYTES === String(RELAY_CHUNK) &&
    u.transport === 'multipart' &&
    Number(u.expected_bytes) > RELAY_CHUNK
  )
    throw new ApiError(
      409,
      'UPLOAD_RESTART_REQUIRED',
      '上传入口已更新，请重新选择文件开始上传',
    );
  return u;
}

export function signPart(
  u: UploadRow,
  partNumber: number,
  signLength: boolean,
  direct = false,
) {
  if (isBlobUpload(u.bucket))
    return blobUploadUrl(
      u.bucket,
      fragmentKey(u.object_key, partNumber),
      partSize(u, partNumber),
      u.expires_at.getTime(),
    );
  const length = signLength || direct ? partSize(u, partNumber) : undefined;
  return u.transport === 'objects'
    ? storage.putUrl(
        u.bucket,
        fragmentKey(u.object_key, partNumber),
        'application/octet-stream',
        false,
        length,
        direct ? 180 : undefined,
      )
    : storage.partUrl(
        u.bucket,
        u.object_key,
        u.multipart_upload_id ?? '',
        partNumber,
        false,
        length,
      );
}
function partSize(upload: UploadRow, partNumber: number) {
  return Math.min(
    upload.chunk_bytes,
    Number(upload.expected_bytes) - (partNumber - 1) * upload.chunk_bytes,
  );
}
export async function relayTarget(
  actor: UploadActor,
  id: string,
  partNumber: number | null,
) {
  const u = await owned(actor, id);
  if (isBlobUpload(u.bucket))
    throw new ApiError(403, 'DIRECT_UPLOAD_REQUIRED', '请使用原片直传入口');
  if (u.status === 'verified' || !['uploading', 'uploaded'].includes(u.status))
    throw new ApiError(409, 'UPLOAD_FINISHED', '上传已结束');
  if (
    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL &&
    process.env.UPLOAD_RELAY_CHUNK_BYTES === String(RELAY_CHUNK) &&
    u.kind === 'video' &&
    u.transport === 'multipart' &&
    Number(u.expected_bytes) > RELAY_CHUNK
  )
    throw new ApiError(
      409,
      'UPLOAD_RESTART_REQUIRED',
      '上传入口已更新，请重新选择文件开始上传',
    );
  const permission = u.kind === 'video' ? 'media:upload' : 'asset:write';
  if (actor.role !== 'creator' && !actor.permissions.includes(permission))
    throw new ApiError(403, 'FORBIDDEN', '没有上传权限');
  if (u.kind === 'image') {
    if (partNumber !== null)
      throw new ApiError(400, 'INVALID_PART', '无效的上传分段');
    return {
      url: await storage.putUrl(u.bucket, u.object_key, u.mime_type, true),
      sizeBytes: Number(u.expected_bytes),
      contentType: u.mime_type,
    };
  }
  if (
    !partNumber ||
    !Number.isSafeInteger(partNumber) ||
    partNumber < 1 ||
    (u.transport === 'multipart' && !u.multipart_upload_id) ||
    partNumber > Math.ceil(Number(u.expected_bytes) / u.chunk_bytes)
  )
    throw new ApiError(400, 'INVALID_PART', '无效的上传分段');
  return {
    url: await (u.transport === 'objects'
      ? storage.putUrl(
          u.bucket,
          fragmentKey(u.object_key, partNumber),
          'application/octet-stream',
          true,
        )
      : storage.partUrl(
          u.bucket,
          u.object_key,
          u.multipart_upload_id ?? '',
          partNumber,
          true,
        )),
    sizeBytes: partSize(u, partNumber),
    contentType: 'application/octet-stream',
  };
}
export async function complete(
  actor: UploadActor,
  requestId: string,
  id: string,
  key: string,
  input: z.infer<typeof completedParts>,
) {
  const u = await owned(actor, id);
  if (input.episodeRowVersion && !u.episode_id)
    throw new ApiError(
      400,
      'INVALID_EPISODE_VERSION',
      '只有视频上传可以指定分集版本',
    );
  const wholeBlob =
    u.transport === 'blob-put' || u.transport === 'blob-multipart';
  let manifest: string[] | null = u.source_etags;
  if (u.status !== 'verified' && u.kind === 'video' && !wholeBlob) {
    const parts = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
    if (
      parts.length !== Math.ceil(Number(u.expected_bytes) / u.chunk_bytes) ||
      parts.some((p, i) => p.partNumber !== i + 1) ||
      (u.transport === 'multipart' && !u.multipart_upload_id)
    )
      throw new ApiError(400, 'INCOMPLETE_UPLOAD', '上传分段不完整');
    if (isBlobUpload(u.bucket)) {
      // Blob stores SHA-256 values in the existing part manifest column.
      manifest = sourceSha256.parse(
        parts.map((p) => ('sha256' in p ? p.sha256 : null)),
      );
    } else {
      const etagParts = parts.map((p) => {
        if (!('etag' in p))
          throw new ApiError(400, 'INVALID_PART', '缺少上传分片 ETag');
        return p;
      });
      if (u.transport === 'objects') {
        manifest = sourceEtags.parse(etagParts.map((p) => p.etag));
      } else {
        try {
          await storage.complete(
            u.bucket,
            u.object_key,
            u.multipart_upload_id ?? '',
            etagParts,
          );
        } catch (error) {
          if (error instanceof Error && error.name === 'EntityTooSmall')
            throw new ApiError(
              409,
              'UPLOAD_PART_TOO_SMALL',
              '存储服务不支持当前分片大小',
            );
          if (!(error instanceof Error) || error.name !== 'NoSuchUpload')
            throw error;
        }
      }
    }
  }
  const blobHead =
    wholeBlob && u.status !== 'verified'
      ? await headBlobUpload(u.bucket, u.object_key)
      : null;
  if (
    wholeBlob &&
    u.status !== 'verified' &&
    (input.parts.length || !blobHead?.ETag)
  )
    throw new ApiError(409, 'INCOMPLETE_UPLOAD', '原片尚未完成上传');
  const head =
    u.transport === 'objects'
      ? { ContentLength: Number(u.expected_bytes) }
      : wholeBlob
        ? (blobHead ?? { ContentLength: Number(u.expected_bytes) })
        : await storage.head(u.bucket, u.object_key);
  if (head.ContentLength !== Number(u.expected_bytes))
    throw new ApiError(400, 'SIZE_MISMATCH', '文件大小校验失败，请重新上传');
  let meta: { width: number; height: number; sha256: string } | null = null;
  let verifiedKey = u.object_key;
  let hasDisplayImage: boolean | null = null;
  let hasCardImage: boolean | null = null;
  if (u.kind === 'image') {
    const object = await storage.get(u.bucket, u.object_key);
    if (!object.Body) throw new Error('Missing image');
    const bytes = await object.Body.transformToByteArray();
    const m = await sharp(bytes, { limitInputPixels: 40_000_000 })
      .metadata()
      .catch(() => {
        throw new ApiError(400, 'INVALID_IMAGE', '图片无法读取或像素尺寸过大');
      });
    const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    if (
      !m.width ||
      !m.height ||
      !m.format ||
      !(m.format in mime) ||
      mime[m.format as keyof typeof mime] !== u.mime_type
    )
      throw new ApiError(400, 'INVALID_IMAGE', '图片格式或尺寸无效');
    meta = {
      width: m.autoOrient.width,
      height: m.autoOrient.height,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    verifiedKey = `assets/${id}/verified-${meta.sha256}`;
    await storage.put(u.bucket, verifiedKey, bytes, u.mime_type);
    hasCardImage = await saveCardImage(u.bucket, verifiedKey, bytes).catch(
      () => null,
    );
    hasDisplayImage = await saveDisplayImage(
      u.bucket,
      verifiedKey,
      bytes,
    ).catch(() => null);
  }
  return transaction((db) =>
    idempotent(
      db,
      uploadActorKey(actor),
      'upload.complete:' + id,
      key,
      input,
      async () => {
        const locked = requireRow(
          (
            await query<UploadRow>(
              'SELECT * FROM upload_sessions WHERE id=$1 FOR UPDATE',
              [id],
              db,
            )
          )[0],
        );
        if (actor.role === 'creator')
          await requireCreatorUpload(db, actor, locked.episode_id);
        if (locked.status === 'verified') {
          const [existing] = await query<{ id: string }>(
            u.kind === 'image'
              ? 'SELECT id FROM operation_assets WHERE upload_session_id=$1'
              : 'SELECT id FROM media_assets WHERE upload_session_id=$1',
            [id],
            db,
          );
          return { assetId: requireRow(existing).id };
        }
        if (locked.expires_at.getTime() < Date.now())
          throw new ApiError(409, 'UPLOAD_EXPIRED', '上传已过期');
        if (
          locked.transport === 'objects' &&
          !isBlobUpload(locked.bucket) &&
          actor.role !== 'creator'
        )
          await revokeFileGrant(id);
        await db.query(
          `UPDATE upload_sessions SET status='verified',actual_bytes=$2,source_etags=$3::jsonb,source_blob_etag=$4,updated_at=now() WHERE id=$1`,
          [
            id,
            u.transport === 'objects' ? null : head.ContentLength,
            manifest ? JSON.stringify(manifest) : null,
            blobHead?.ETag ?? null,
          ],
        );
        let assetId: string;
        if (u.kind === 'image' && meta) {
          assetId = requireRow(
            (
              await query<{ id: string }>(
                `INSERT INTO operation_assets(upload_session_id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor,name,has_display_image,has_card_image) VALUES($1,'upload',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
                [
                  id,
                  u.bucket,
                  verifiedKey,
                  u.mime_type,
                  u.expected_bytes,
                  meta.width,
                  meta.height,
                  meta.sha256,
                  uploadActorKey(actor),
                  u.original_name,
                  hasDisplayImage,
                  hasCardImage,
                ],
                db,
              )
            )[0],
          ).id;
        } else {
          assetId = requireRow(
            (
              await query<{ id: string }>(
                'INSERT INTO media_assets(upload_session_id) VALUES($1) RETURNING id',
                [id],
                db,
              )
            )[0],
          ).id;
          const versionId = requireRow(
            (
              await query<{ id: string }>(
                `INSERT INTO media_versions(media_asset_id,version_no,template_version) VALUES($1,1,'vertical-hls-aes128-v1') RETURNING id`,
                [assetId],
                db,
              )
            )[0],
          ).id;
          await db.query(
            'INSERT INTO transcode_jobs(media_version_id) VALUES($1)',
            [versionId],
          );
          const [episode] = await query(
            `UPDATE episodes SET approved_version_id=NULL,publication_retry_at=NULL,pending_media_asset_id=$2,row_version=row_version+1,updated_at=now()
             WHERE id=$1 AND deleted_at IS NULL AND ($3::bigint IS NULL OR row_version=$3) RETURNING id`,
            [u.episode_id, assetId, input.episodeRowVersion ?? null],
            db,
          );
          if (!episode && input.episodeRowVersion) throw conflict();
          requireRow(episode, '分集不存在');
        }
        await audit(db, actor, requestId, 'upload.complete', 'upload', id, {
          assetId,
        });
        return { assetId };
      },
    ),
  );
}

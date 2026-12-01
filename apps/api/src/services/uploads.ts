import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { env, storage } from '@shortvideo/runtime';
import type { Actor, UploadTicket } from '@shortvideo/contracts';
import type { z } from 'zod';
import { uploadInput, completedParts } from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import { episodeCreator } from '../repositories/content';
import { idempotent } from './idempotency';
import { ApiError, requireRow } from '../errors';

const CHUNK = 10 * 1024 * 1024;
interface UploadRow {
  id: string;
  kind: 'image' | 'video';
  bucket: string;
  object_key: string;
  expected_bytes: string;
  status: string;
  multipart_upload_id: string | null;
  created_by_actor: string;
  expires_at: Date;
  episode_id: string | null;
  mime_type: string;
  original_name: string;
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
async function owned(actor: Actor, id: string) {
  const u = requireRow(
    (
      await query<UploadRow>('SELECT * FROM upload_sessions WHERE id=$1', [id])
    )[0],
  );
  if (actor.role !== 'system_admin' && u.created_by_actor !== actor.id)
    throw new ApiError(403, 'UPLOAD_OWNER', '不能操作其他账号的上传');
  if (u.expires_at.getTime() < Date.now() && u.status !== 'verified')
    throw new ApiError(409, 'UPLOAD_EXPIRED', '上传凭证已过期，请重新选择文件');
  if (u.episode_id && u.status !== 'verified')
    await requireUploadCreator(u.episode_id);
  return u;
}
export async function ticket(
  actor: Actor,
  requestId: string,
  key: string,
  input: z.infer<typeof uploadInput>,
): Promise<UploadTicket> {
  const { id } = await transaction((db) =>
    idempotent(db, actor.id, 'upload.create', key, input, async () => {
      if (input.episodeId) await requireUploadCreator(input.episodeId, db);
      const id = randomUUID(),
        bucket =
          input.kind === 'video'
            ? env.S3_BUCKET_ORIGINALS
            : env.S3_BUCKET_MEDIA;
      const objectKey =
        input.kind === 'video'
          ? `originals/${id}/source`
          : `assets/${id}/image`;
      await db.query(
        `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,episode_id,mime_type,original_name) VALUES($1,$2,$3,$4,$5,$6,now()+interval '24 hours',$7,$8,$9)`,
        [
          id,
          input.kind,
          bucket,
          objectKey,
          input.sizeBytes,
          actor.id,
          input.episodeId ?? null,
          input.mimeType,
          input.name,
        ],
      );
      await audit(db, actor, requestId, 'upload.create', 'upload', id);
      return { id };
    }),
  );
  let u = await owned(actor, id);
  if (u.status === 'verified')
    return {
      id,
      method: input.kind === 'image' ? 'PUT' : 'MULTIPART',
      url: null,
      chunkBytes: CHUNK,
      partCount: Math.ceil(input.sizeBytes / CHUNK),
    };
  if (u.kind === 'video' && !u.multipart_upload_id) {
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
        ? await storage.putUrl(u.bucket, u.object_key, u.mime_type)
        : null,
    chunkBytes: CHUNK,
    partCount: Math.ceil(Number(u.expected_bytes) / CHUNK),
  };
}
export async function part(actor: Actor, id: string, partNumber: number) {
  const u = await owned(actor, id);
  if (
    !u.multipart_upload_id ||
    u.status === 'verified' ||
    partNumber > Math.ceil(Number(u.expected_bytes) / CHUNK)
  )
    throw new ApiError(400, 'INVALID_PART', '无效的上传分段');
  return {
    url: await storage.partUrl(
      u.bucket,
      u.object_key,
      u.multipart_upload_id,
      partNumber,
    ),
  };
}
export async function complete(
  actor: Actor,
  requestId: string,
  id: string,
  key: string,
  input: z.infer<typeof completedParts>,
) {
  const u = await owned(actor, id);
  if (u.status !== 'verified' && u.kind === 'video') {
    const parts = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
    if (
      parts.length !== Math.ceil(Number(u.expected_bytes) / CHUNK) ||
      parts.some((p, i) => p.partNumber !== i + 1) ||
      !u.multipart_upload_id
    )
      throw new ApiError(400, 'INCOMPLETE_UPLOAD', '上传分段不完整');
    try {
      await storage.complete(
        u.bucket,
        u.object_key,
        u.multipart_upload_id,
        parts,
      );
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'NoSuchUpload')
        throw error;
    }
  }
  const head = await storage.head(u.bucket, u.object_key);
  if (head.ContentLength !== Number(u.expected_bytes))
    throw new ApiError(400, 'SIZE_MISMATCH', '文件大小校验失败，请重新上传');
  let meta: { width: number; height: number; sha256: string } | null = null;
  let verifiedKey = u.object_key;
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
      width: m.width,
      height: m.height,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    verifiedKey = `assets/${id}/verified-${meta.sha256}`;
    await storage.put(u.bucket, verifiedKey, bytes, u.mime_type);
  }
  return transaction((db) =>
    idempotent(db, actor.id, 'upload.complete:' + id, key, input, async () => {
      const locked = requireRow(
        (
          await query<UploadRow>(
            'SELECT * FROM upload_sessions WHERE id=$1 FOR UPDATE',
            [id],
            db,
          )
        )[0],
      );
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
      await db.query(
        `UPDATE upload_sessions SET status='verified',actual_bytes=$2,updated_at=now() WHERE id=$1`,
        [id, head.ContentLength],
      );
      let assetId: string;
      if (u.kind === 'image' && meta) {
        assetId = requireRow(
          (
            await query<{ id: string }>(
              `INSERT INTO operation_assets(upload_session_id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor,name) VALUES($1,'upload',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
              [
                id,
                u.bucket,
                verifiedKey,
                u.mime_type,
                u.expected_bytes,
                meta.width,
                meta.height,
                meta.sha256,
                actor.id,
                u.original_name,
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
        await db.query(
          `UPDATE episodes SET pending_media_asset_id=$2,row_version=row_version+1,updated_at=now() WHERE id=$1`,
          [u.episode_id, assetId],
        );
      }
      await audit(db, actor, requestId, 'upload.complete', 'upload', id, {
        assetId,
      });
      return { assetId };
    }),
  );
}

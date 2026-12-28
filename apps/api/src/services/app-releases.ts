import { brand } from '../brand';
import { createHash, randomUUID } from 'node:crypto';
import { query, transaction } from '@shortvideo/database';
import { env, storage, digest } from '@shortvideo/runtime';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import type {
  Actor,
  AppRelease,
  AppUpdate,
  appReleaseInput,
  appReleasePublishInput,
} from '@shortvideo/contracts';
import type { z } from 'zod';
import * as repo from '../repositories/app-releases';
import { audit } from '../repositories/auth';
import { idempotent } from './idempotency';
import { mediaOrigin } from './media';
import { appDownloadOrigin } from './app-download-origin';
import { inspectApk } from '../security/apk';
import { ApiError, requireRow } from '../errors';
import {
  enqueueReleaseNotification,
  latestReleaseNotification,
} from '../repositories/app-release-notifications';
import { dispatchReleaseNotifications } from './app-release-notifications';
export const RELEASE_CHUNK = 3 * 1024 * 1024;
const packageName = () => process.env.APP_ANDROID_PACKAGE_NAME ?? brand.scheme;
const configuredCertificate = () => {
  const cert = process.env.APP_ANDROID_CERT_SHA256 ?? '';
  if (!/^[a-f0-9]{64}$/.test(cert))
    throw new ApiError(503, 'UPDATE_NOT_CONFIGURED', '尚未配置应用更新签名');
  return cert;
};
export const requireReleaseAdmin = (actor: Actor) => {
  if (actor.role !== 'system_admin')
    throw new ApiError(
      403,
      'SYSTEM_ADMIN_REQUIRED',
      '仅系统管理员可发布应用版本',
    );
};
function publicRow(row: repo.ReleaseRow): AppRelease {
  const { bucket, objectKey, verificationToken, expiresAt, ...value } = row;
  void bucket;
  void objectKey;
  void verificationToken;
  void expiresAt;
  return value;
}
export async function createRelease(
  actor: Actor,
  requestId: string,
  key: string,
  input: z.infer<typeof appReleaseInput>,
) {
  requireReleaseAdmin(actor);
  configuredCertificate();
  return transaction((db) =>
    idempotent(db, actor.id, 'app-release.create', key, input, async () => {
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('app-release:create',0))",
      );
      const [count] = await query<{ count: number }>(
        "SELECT count(*)::int AS count FROM app_releases WHERE status IN ('uploading','verifying') AND expires_at>now()",
        [],
        db,
      );
      if ((count?.count ?? 0) >= 5)
        throw new ApiError(409, 'UPLOAD_LIMIT', '请先完成或取消已有安装包上传');
      const id = randomUUID();
      await db.query(
        'INSERT INTO app_releases(id,package_name,version_code,version_name,size_bytes,sha256,notes,bucket) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          id,
          packageName(),
          input.versionCode,
          input.versionName,
          input.sizeBytes,
          input.sha256,
          input.notes,
          env.S3_BUCKET_ORIGINALS,
        ],
      );
      await audit(
        db,
        actor,
        requestId,
        'app-release.create',
        'app-release',
        id,
        { versionCode: input.versionCode },
      );
      return {
        id,
        chunkBytes: RELEASE_CHUNK,
        partCount: Math.ceil(input.sizeBytes / RELEASE_CHUNK),
      };
    }),
  );
}
export async function releaseUploadTarget(
  actor: Actor,
  id: string,
  part: number | null,
) {
  requireReleaseAdmin(actor);
  const r = requireRow(await repo.findRelease(id));
  if (
    r.status !== 'uploading' ||
    r.expiresAt.getTime() <= Date.now() ||
    !part ||
    part < 1 ||
    part > Math.ceil(r.sizeBytes / RELEASE_CHUNK)
  )
    throw new ApiError(409, 'UPLOAD_UNAVAILABLE', '安装包上传已结束或分片无效');
  return {
    url: await storage.putUrl(
      r.bucket,
      `app-releases/${id}/parts/${part}`,
      'application/octet-stream',
      true,
    ),
    contentType: 'application/octet-stream',
    sizeBytes: Math.min(
      RELEASE_CHUNK,
      r.sizeBytes - (part - 1) * RELEASE_CHUNK,
    ),
  };
}
export async function completeRelease(
  actor: Actor,
  requestId: string,
  id: string,
) {
  requireReleaseAdmin(actor);
  return budget('app-release:verify', 1, async () => {
    const cert = configuredCertificate(),
      token = randomUUID();
    const current = requireRow(await repo.findRelease(id));
    if (['ready', 'published', 'revoked'].includes(current.status))
      return publicRow(current);
    const claimed = await transaction(async (db) => {
      const result = await query<{ id: string }>(
        `UPDATE app_releases SET status='verifying',verification_token=$2,verification_until=now()+interval '2 minutes',updated_at=now() WHERE id=$1 AND expires_at>now() AND (status='uploading' OR (status='verifying' AND verification_until<now())) RETURNING id`,
        [id, token],
        db,
      );
      if (result.length)
        await db.query(
          'INSERT INTO app_release_attempts(token,release_id,object_key) VALUES($1,$2,$3)',
          [token, id, `app-releases/${id}/${token}.apk`],
        );
      return result;
    });
    if (!claimed.length)
      throw new ApiError(
        409,
        'VERIFY_IN_PROGRESS',
        '安装包正在校验或上传已过期',
      );
    const finalKey = `app-releases/${id}/${token}.apk`;
    let saved = false;
    try {
      const parts: Buffer[] = [];
      const deadline = Date.now() + 40000;
      for (
        let part = 1;
        part <= Math.ceil(current.sizeBytes / RELEASE_CHUNK);
        part++
      ) {
        const key = `app-releases/${id}/parts/${part}`,
          expected = Math.min(
            RELEASE_CHUNK,
            current.sizeBytes - (part - 1) * RELEASE_CHUNK,
          );
        const head = await storage.head(current.bucket, key);
        if (head.ContentLength !== expected || !head.ETag)
          throw new ApiError(400, 'INCOMPLETE_UPLOAD', '安装包分片不完整');
        const data = await storage.get(
          current.bucket,
          key,
          head.ETag,
          AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        );
        if (data.ContentLength !== expected || !data.Body)
          throw new ApiError(400, 'INCOMPLETE_UPLOAD', '安装包分片大小不匹配');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const piece of data.Body as AsyncIterable<Uint8Array>) {
          size += piece.length;
          if (size > expected || Date.now() > deadline)
            throw new ApiError(400, 'INCOMPLETE_UPLOAD', '安装包分片超限');
          chunks.push(Buffer.from(piece));
        }
        if (size !== expected)
          throw new ApiError(400, 'INCOMPLETE_UPLOAD', '安装包分片不完整');
        parts.push(Buffer.concat(chunks));
      }
      const bytes = Buffer.concat(parts);
      const metadata = inspectApk(bytes);
      if (
        metadata.packageName !== current.packageName ||
        metadata.versionCode !== current.versionCode ||
        metadata.versionName !== current.versionName ||
        metadata.sha256 !== current.sha256 ||
        metadata.certificateSha256 !== cert
      )
        throw new ApiError(
          400,
          'APK_MISMATCH',
          '安装包包名、版本、摘要或签名不匹配',
        );
      await storage.put(
        current.bucket,
        finalKey,
        bytes,
        'application/vnd.android.package-archive',
      );
      const result = await transaction(async (db) => {
        const rows = await query<{ id: string }>(
          `UPDATE app_releases SET status='ready',object_key=$3,certificate_sha256=$4,min_sdk=$5,verification_token=NULL,verification_until=NULL,row_version=row_version+1,updated_at=now() WHERE id=$1 AND status='verifying' AND verification_token=$2 AND verification_until>now() RETURNING id`,
          [id, token, finalKey, cert, metadata.minSdk],
          db,
        );
        if (!rows.length)
          throw new ApiError(409, 'VERIFY_EXPIRED', '校验租约已过期，请重试');
        await audit(
          db,
          actor,
          requestId,
          'app-release.verified',
          'app-release',
          id,
          { sha256: metadata.sha256 },
        );
        return publicRow(requireRow(await repo.findRelease(id, db)));
      });
      saved = true;
      return result;
    } finally {
      if (!saved) {
        await query(
          "UPDATE app_releases SET status='uploading',verification_token=NULL,verification_until=NULL WHERE id=$1 AND verification_token=$2",
          [id, token],
        ).catch(() => {});
        await storage
          .remove(current.bucket, finalKey, AbortSignal.timeout(2000))
          .catch(() => {});
      }
    }
  });
}
export async function publishRelease(
  actor: Actor,
  requestId: string,
  id: string,
  input: z.infer<typeof appReleasePublishInput>,
) {
  requireReleaseAdmin(actor);
  const published = await transaction(async (db) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('app-release:direct-android',0))",
    );
    const r = requireRow(await repo.findRelease(id, db));
    if (r.rowVersion !== input.rowVersion)
      throw new ApiError(409, 'VERSION_CONFLICT', '版本记录已改变，请刷新');
    if (!['ready', 'published', 'revoked'].includes(r.status) || !r.objectKey)
      throw new ApiError(409, 'APK_NOT_READY', '请先完成安装包校验');
    if (input.minSupportedVersionCode > r.versionCode)
      throw new ApiError(
        400,
        'INVALID_MIN_VERSION',
        '最低版本不能高于本次发布版本',
      );
    if (input.status === 'published') {
      if (r.certificateSha256 !== configuredCertificate())
        throw new ApiError(
          409,
          'CERTIFICATE_CHANGED',
          '安装包签名与当前配置不匹配',
        );
      const [top] = await query<{ version: number | null }>(
        'SELECT max(version_code) AS version FROM app_releases WHERE package_name=$1 AND published_at IS NOT NULL',
        [r.packageName],
        db,
      );
      if ((top?.version ?? 0) > r.versionCode)
        throw new ApiError(
          409,
          'VERSION_DOWNGRADE',
          '不能发布比历史版本更低的安装包',
        );
      await db.query(
        "UPDATE app_releases SET status='revoked',row_version=row_version+1,updated_at=now() WHERE package_name=$1 AND status='published' AND id<>$2",
        [r.packageName, id],
      );
    }
    const { minSupportedVersionCode } = input;
    await db.query(
      "UPDATE app_releases SET status=$2,notes=$3,min_supported_version_code=$4,published_at=CASE WHEN $2='published' THEN COALESCE(published_at,now()) ELSE published_at END,row_version=row_version+1,updated_at=now() WHERE id=$1",
      [id, input.status, input.notes, minSupportedVersionCode],
    );
    await audit(
      db,
      actor,
      requestId,
      'app-release.' + input.status,
      'app-release',
      id,
      { minSupportedVersionCode },
    );
    const updated = publicRow(requireRow(await repo.findRelease(id, db)));
    if (
      input.status === 'published' &&
      (r.status !== 'published' ||
        input.minSupportedVersionCode > r.minSupportedVersionCode)
    ) {
      await enqueueReleaseNotification(db, id, updated.rowVersion);
    }
    return updated;
  });
  // Publication and its durable notification commit together; provider calls happen afterwards.
  if (input.status === 'published') {
    try {
      await dispatchReleaseNotifications(id);
    } catch {
      console.warn('应用更新通知等待重试');
    }
  }
  return { ...published, notification: await latestReleaseNotification(id) };
}
const signature = (id: string, expires: number) =>
  digest(`app-download:v1:${id}:${expires}`);
export async function checkUpdate(
  version: number,
  sdk: number,
): Promise<{ update: AppUpdate | null }> {
  const r = await repo.activeRelease(packageName());
  if (
    !r ||
    r.versionCode <= version ||
    !r.minSdk ||
    r.minSdk > sdk ||
    !r.certificateSha256 ||
    r.certificateSha256 !== configuredCertificate()
  )
    return { update: null };
  const expires = Math.floor(Date.now() / 1000) + 1800;
  return {
    update: {
      releaseId: r.id,
      packageName: r.packageName,
      versionCode: r.versionCode,
      versionName: r.versionName,
      sizeBytes: r.sizeBytes,
      sha256: r.sha256,
      certificateSha256: r.certificateSha256,
      minSdk: r.minSdk,
      notes: r.notes,
      required:
        process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST === 'true' ||
        version < r.minSupportedVersionCode,
      downloadUrl: `${appDownloadOrigin(mediaOrigin())}/app-downloads/${r.id}/${expires}/${signature(r.id, expires)}`,
    },
  };
}
export function checkStoreUpdate(
  channel: 'app_store' | 'google_play',
  versionCode: number,
) {
  const ios = channel === 'app_store';
  const latest = Number(
    ios
      ? process.env.UPDATE_APP_STORE_VERSION_CODE
      : process.env.UPDATE_GOOGLE_PLAY_VERSION_CODE,
  );
  const id = ios
    ? process.env.UPDATE_APP_STORE_ID
    : process.env.APP_ANDROID_PACKAGE_NAME;
  if (
    !Number.isSafeInteger(latest) ||
    latest < 1 ||
    latest > 2147483647 ||
    latest <= versionCode ||
    !id
  )
    return { update: null };
  const url =
    ios && /^\d{5,16}$/.test(id)
      ? 'https://apps.apple.com/app/id' + id
      : !ios && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(id)
        ? 'https://play.google.com/store/apps/details?id=' + id
        : null;
  return { update: url ? { versionCode: latest, required: true, url } : null };
}
export async function authorizeReleaseDownload(path: string) {
  const m = /^\/app-downloads\/([a-f0-9-]{36})\/(\d{10})\/([a-f0-9]{64})$/.exec(
      path,
    ),
    now = Math.floor(Date.now() / 1000),
    expires = Number(m?.[2]);
  if (
    !m ||
    expires <= now ||
    expires > now + 1800 ||
    !secretEqual(m[3] ?? '', signature(m[1] ?? '', expires))
  )
    throw new ApiError(
      403,
      'UPDATE_DOWNLOAD_DENIED',
      '安装包下载凭证无效或已过期',
    );
  const r = requireRow(await repo.findRelease(m[1] ?? ''));
  if (
    r.status !== 'published' ||
    !r.objectKey ||
    r.certificateSha256 !== configuredCertificate()
  )
    throw new ApiError(403, 'UPDATE_UNAVAILABLE', '此版本已停止分发');
  return {
    url: await storage.internalReadUrl(r.bucket, r.objectKey),
    mimeType: 'application/vnd.android.package-archive',
    resource: `apk:v1:${r.id}:${r.sha256}`,
  };
}

export async function cancelRelease(
  actor: Actor,
  requestId: string,
  id: string,
  rowVersion: string,
) {
  requireReleaseAdmin(actor);
  return transaction(async (db) => {
    const rows = await query<{ id: string }>(
      "UPDATE app_releases SET status='cancelled',verification_token=NULL,verification_until=NULL,expires_at=LEAST(expires_at,now()),row_version=row_version+1,updated_at=now() WHERE id=$1 AND row_version=$2 AND status IN ('uploading','verifying') RETURNING id",
      [id, rowVersion],
      db,
    );
    if (!rows.length)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        '上传已完成或记录已改变，请刷新',
      );
    await audit(
      db,
      actor,
      requestId,
      'app-release.cancelled',
      'app-release',
      id,
    );
    return { ok: true };
  });
}

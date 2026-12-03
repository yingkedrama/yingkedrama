import { query } from '@shortvideo/database';
import { digest, storage } from '@shortvideo/runtime';
import { secretEqual } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { mediaOrigin } from './media';
import { authorizeReleaseDownload } from './app-releases';
import { displayImageKey, displayImageMimeType } from './asset-images';

const lifetimeSeconds = 300;
const signature = (id: string, expires: number, display: boolean) =>
  digest(
    (display ? 'asset-display:v1:' : 'asset-delivery:v1:') + id + ':' + expires,
  );

export async function assetUrl(
  id: string,
  bucket: string,
  objectKey: string,
  display = false,
) {
  if (!process.env.MEDIA_PUBLIC_BASE_URL)
    return storage.readUrl(
      bucket,
      display ? displayImageKey(objectKey) : objectKey,
    );
  const expires = Math.floor(Date.now() / 1000) + lifetimeSeconds;
  return `${mediaOrigin()}/assets/${id}/${expires}/${signature(id, expires, display)}`;
}

// Only a server-issued asset ID can select a ready, validated operation image.
// The capability has the same short lifetime as the former signed S3 image URL.
export async function authorizeAsset(path: string) {
  if (path.startsWith('/app-downloads/')) return authorizeReleaseDownload(path);
  const match = /^\/assets\/([a-f0-9-]{36})\/(\d{10})\/([a-f0-9]{64})$/.exec(
    path,
  );
  const id = match?.[1] ?? '',
    expires = Number(match?.[2]);
  const capability = match?.[3] ?? '';
  const now = Math.floor(Date.now() / 1000);
  if (
    !match ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
    expires <= now ||
    expires > now + lifetimeSeconds
  )
    throw new ApiError(403, 'ASSET_UNAUTHORIZED', '图片凭证无效或已过期');
  const display = secretEqual(capability, signature(id, expires, true));
  if (!display && !secretEqual(capability, signature(id, expires, false)))
    throw new ApiError(403, 'ASSET_UNAUTHORIZED', '图片凭证无效或已过期');
  const [asset] = await query<{
    bucket: string;
    objectKey: string;
    mimeType: string;
    hasDisplayImage: boolean | null;
  }>(
    `SELECT bucket,object_key AS "objectKey",mime_type AS "mimeType",has_display_image AS "hasDisplayImage" FROM operation_assets
     WHERE id=$1 AND status='ready' AND mime_type IN ('image/jpeg','image/png','image/webp')`,
    [id],
  );
  if (!asset) throw new ApiError(403, 'ASSET_UNAVAILABLE', '图片不可用');
  const useDisplay = display && asset.hasDisplayImage === true;
  return {
    url: await storage.internalReadUrl(
      asset.bucket,
      useDisplay ? displayImageKey(asset.objectKey) : asset.objectKey,
    ),
    mimeType: useDisplay ? displayImageMimeType : asset.mimeType,
  };
}

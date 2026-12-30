import { query } from '@shortvideo/database';
import { digest, storage } from '@shortvideo/runtime';
import { secretEqual } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { mediaOrigin } from './media';
import { authorizeReleaseDownload } from './app-releases';
import {
  cardImageKey,
  displayImageKey,
  displayImageMimeType,
} from './asset-images';

const lifetimeSeconds = 300;
type Variant = boolean | 'card';
const variantKey = (objectKey: string, variant: Variant) =>
  variant === 'card'
    ? cardImageKey(objectKey)
    : variant
      ? displayImageKey(objectKey)
      : objectKey;
const signature = (id: string, expires: number, display: Variant) =>
  digest(
    (display === 'card'
      ? 'asset-card:v1:'
      : display
        ? 'asset-display:v1:'
        : 'asset-delivery:v1:') +
      id +
      ':' +
      expires,
  );

export async function episodeCovers(
  episodes: { coverAssetId?: string | null }[],
) {
  const ids = [
    ...new Set(
      episodes.flatMap((e) => (e.coverAssetId ? [e.coverAssetId] : [])),
    ),
  ];
  const urls = new Map<string, string>();
  if (!ids.length) return urls;
  const rows = await query<{
    id: string;
    bucket: string;
    key: string;
    card: boolean | null;
    display: boolean | null;
  }>(
    `
   SELECT id,bucket,object_key AS key,has_card_image AS card,has_display_image AS display
   FROM operation_assets WHERE id=ANY($1::uuid[]) AND status='ready' LIMIT $2`,
    [ids, ids.length],
  );
  await Promise.all(
    rows.map(async (row) =>
      urls.set(
        row.id,
        await assetUrl(
          row.id,
          row.bucket,
          row.key,
          row.card ? 'card' : !!row.display,
        ),
      ),
    ),
  );
  return urls;
}

export async function assetUrl(
  id: string,
  bucket: string,
  objectKey: string,
  display: Variant = false,
) {
  if (!process.env.MEDIA_PUBLIC_BASE_URL)
    return storage.readUrl(bucket, variantKey(objectKey, display));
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
  const card = secretEqual(capability, signature(id, expires, 'card'));
  if (
    !card &&
    !display &&
    !secretEqual(capability, signature(id, expires, false))
  )
    throw new ApiError(403, 'ASSET_UNAUTHORIZED', '图片凭证无效或已过期');
  const [asset] = await query<{
    bucket: string;
    objectKey: string;
    mimeType: string;
    hasDisplayImage: boolean | null;
    hasCardImage: boolean | null;
  }>(
    `SELECT bucket,object_key AS "objectKey",mime_type AS "mimeType",has_display_image AS "hasDisplayImage",has_card_image AS "hasCardImage" FROM operation_assets
     WHERE id=$1 AND status='ready' AND mime_type IN ('image/jpeg','image/png','image/webp')`,
    [id],
  );
  if (!asset) throw new ApiError(403, 'ASSET_UNAVAILABLE', '图片不可用');
  const rendition =
    card && asset.hasCardImage === true
      ? 'card'
      : (display || card) && asset.hasDisplayImage === true;
  return {
    url: await storage.internalReadUrl(
      asset.bucket,
      variantKey(asset.objectKey, rendition),
    ),
    mimeType: rendition ? displayImageMimeType : asset.mimeType,
  };
}

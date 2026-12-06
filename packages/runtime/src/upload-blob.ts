import {
  BlobNotFoundError,
  del,
  get,
  head,
  issueSignedToken,
  presignUrl,
} from '@vercel/blob';
import { Readable } from 'node:stream';

const bucketPattern = /^blob:(store_[a-zA-Z0-9]+)$/;
const contentType = 'application/octet-stream';

export function isBlobUpload(bucket: string) {
  return bucketPattern.test(bucket);
}

export function blobUploadBucket() {
  const storeId = process.env.UPLOAD_BLOB_STORE_ID;
  if (!storeId) return null;
  const bucket = 'blob:' + storeId;
  if (!isBlobUpload(bucket)) throw new Error('Invalid upload Blob store ID');
  return bucket;
}

function credentials(bucket: string) {
  const storeId = bucketPattern.exec(bucket)?.[1];
  if (!storeId) throw new Error('Invalid upload Blob bucket');
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) {
    // The token takes precedence in the SDK. Refuse to route old sessions to a different store.
    if (!token.startsWith('vercel_blob_rw_' + storeId.slice(6) + '_'))
      throw new Error('Upload Blob token does not match the store');
    return { token };
  }
  return { storeId };
}

export async function blobUploadUrl(
  bucket: string,
  pathname: string,
  maximumSizeInBytes: number,
  expiresAt: number,
) {
  return (
    await signBlobPut(
      bucket,
      pathname,
      maximumSizeInBytes,
      Math.min(Date.now() + 180000, expiresAt),
      true,
    )
  ).presignedUrl;
}

async function signBlobPut(
  bucket: string,
  pathname: string,
  maximumSizeInBytes: number,
  validUntil: number,
  allowOverwrite: boolean,
  mime = contentType,
) {
  const constraints = {
    allowedContentTypes: [mime],
    maximumSizeInBytes,
  };
  const signed = await issueSignedToken({
    ...credentials(bucket),
    ...constraints,
    pathname,
    operations: ['put'],
    validUntil,
    abortSignal: AbortSignal.timeout(5000),
  });
  return presignUrl(signed, {
    access: 'private',
    operation: 'put',
    pathname,
    allowOverwrite,
    ...constraints,
  });
}

export async function blobFileUploadUrl(
  bucket: string,
  pathname: string,
  bytes: number,
  expiresAt: number,
  mime: string,
) {
  const validUntil = Math.min(Date.now() + 15 * 60_000, expiresAt);
  return (await signBlobPut(bucket, pathname, bytes, validUntil, false, mime))
    .presignedUrl;
}

export async function blobMultipartGrant(
  bucket: string,
  pathname: string,
  bytes: number,
  expiresAt: number,
) {
  const validUntil = Math.min(Date.now() + 15 * 60_000, expiresAt);
  const { presignedUrl } = await signBlobPut(
    bucket,
    pathname,
    bytes,
    validUntil,
    false,
  );
  const url = new URL(presignedUrl);
  // The same PUT authorization covers create, upload and complete at Blob's /mpu route.
  url.pathname = url.pathname.replace(/\/$/, '') + '/mpu';
  return { url: url.href, expiresAt: validUntil, serverTime: Date.now() };
}

export async function headBlobUpload(bucket: string, pathname: string) {
  try {
    const result = await head(pathname, {
      ...credentials(bucket),
      abortSignal: AbortSignal.timeout(5000),
    });
    return { ContentLength: result.size, ETag: result.etag };
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  }
}

export async function readBlobPart(
  bucket: string,
  pathname: string,
  abortSignal: AbortSignal,
) {
  const result = await get(pathname, {
    ...credentials(bucket),
    access: 'private',
    useCache: false,
    abortSignal,
  });
  if (result?.statusCode !== 200) throw new BlobNotFoundError();
  return {
    Body: Readable.from(
      (async function* () {
        const reader = result.stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      })(),
    ),
    // A cache-bypassed Blob GET can stream with no Content-Length.
    ContentLength: result.blob.size || undefined,
    ETag: result.blob.etag,
  };
}

export async function deleteBlobPart(
  bucket: string,
  pathname: string,
  abortSignal: AbortSignal,
) {
  try {
    await del(pathname, { ...credentials(bucket), abortSignal });
  } catch (error) {
    if (!(error instanceof BlobNotFoundError)) throw error;
  }
}

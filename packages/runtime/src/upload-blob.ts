import {
  BlobNotFoundError,
  del,
  get,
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
  const validUntil = Math.min(Date.now() + 180000, expiresAt);
  const constraints = {
    allowedContentTypes: [contentType],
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
  const { presignedUrl } = await presignUrl(signed, {
    access: 'private',
    operation: 'put',
    pathname,
    allowOverwrite: true,
    ...constraints,
  });
  return presignedUrl;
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
    ETag: undefined,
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

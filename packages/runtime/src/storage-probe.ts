import {
  GetBucketCorsCommand,
  HeadBucketCommand,
  ListBucketsCommand,
} from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';

// Operational status only: never return provider messages, addresses or credentials.
export async function inspectBucket(
  client: S3Client,
  bucket: string,
  expectedOrigin?: string,
) {
  async function check(operation: () => Promise<unknown>) {
    try {
      await operation();
      return { ok: true, code: 'OK' };
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      return {
        ok: false,
        code: [
          'AccessDenied',
          'NoSuchBucket',
          'NoSuchCORSConfiguration',
          'SignatureDoesNotMatch',
          'InvalidAccessKeyId',
          'AbortError',
          'NotFound',
        ].includes(name)
          ? name
          : 'STORAGE_UNAVAILABLE',
      };
    }
  }
  const options = () => ({ abortSignal: AbortSignal.timeout(3000) });
  let listed = false;
  let corsConfigured = false;
  let corsExactOrigin = false;
  let corsExposesEtag = false;
  const list = await check(async () => {
    const result = await client.send(new ListBucketsCommand({}), options());
    listed = result.Buckets?.some((entry) => entry.Name === bucket) ?? false;
  });
  const head = await check(() =>
    client.send(new HeadBucketCommand({ Bucket: bucket }), options()),
  );
  const cors = await check(async () => {
    const result = await client.send(
      new GetBucketCorsCommand({ Bucket: bucket }),
      options(),
    );
    corsConfigured = !!result.CORSRules?.length;
    corsExactOrigin =
      corsConfigured &&
      !!expectedOrigin &&
      !!result.CORSRules?.every(
        (rule) =>
          rule.AllowedOrigins?.length === 1 &&
          rule.AllowedOrigins[0] === expectedOrigin,
      );
    corsExposesEtag = !!result.CORSRules?.some((rule) =>
      rule.ExposeHeaders?.some((header) =>
        ['etag', '*'].includes(header.toLowerCase()),
      ),
    );
  });
  return {
    list,
    listed,
    head,
    cors,
    corsConfigured,
    corsExactOrigin,
    corsExposesEtag,
  };
}

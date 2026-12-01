import { GetBucketCorsCommand, PutBucketCorsCommand } from '@aws-sdk/client-s3';
import type { S3Client, CORSRule } from '@aws-sdk/client-s3';

function canonicalRules(rules: CORSRule[] | undefined) {
  return JSON.stringify(
    (rules ?? [])
      .map((rule) => ({
        origins: [...(rule.AllowedOrigins ?? [])].sort(),
        methods: [...(rule.AllowedMethods ?? [])].sort(),
        headers: [...(rule.AllowedHeaders ?? [])].sort(),
        expose: [...(rule.ExposeHeaders ?? [])].sort(),
        maxAge: rule.MaxAgeSeconds,
        id: rule.ID,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

// Some S3-compatible routers interpret a trailing bucket slash as an empty
// object key, or discard an empty subresource value. Keep these alternatives
// limited to CORS commands and verify the stored rules after every write.
export async function configureBucketCors(
  client: S3Client,
  bucket: string,
  rules: CORSRule[],
  compatible: boolean,
) {
  const styles = compatible
    ? ['standard', 'bucket', 'subresource']
    : ['standard'];
  for (const style of styles) {
    const put = new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: rules },
    });
    const get = new GetBucketCorsCommand({ Bucket: bucket });
    if (style !== 'standard') {
      const modify = (value: unknown) => {
        const request = value as {
          path: string;
          query: Record<string, string>;
        };
        request.path = request.path.replace(/\/$/, '');
        if (style === 'subresource') request.query.cors = 'true';
      };
      put.middlewareStack.add(
        (next) => async (args) => {
          modify(args.request);
          return next(args);
        },
        { step: 'build', name: 'bucketCorsCompatibility' },
      );
      get.middlewareStack.add(
        (next) => async (args) => {
          modify(args.request);
          return next(args);
        },
        { step: 'build', name: 'bucketCorsCompatibility' },
      );
    }
    try {
      await client.send(put, { abortSignal: AbortSignal.timeout(3000) });
      const result = await client.send(get, {
        abortSignal: AbortSignal.timeout(3000),
      });
      if (canonicalRules(result.CORSRules) !== canonicalRules(rules))
        throw new Error('STORAGE_CORS_NOT_CONFIRMED');
      return;
    } catch (error) {
      if (
        style === styles.at(-1) ||
        !(error instanceof Error) ||
        !['NoSuchBucket', 'STORAGE_CORS_NOT_CONFIRMED'].includes(
          error.name === 'Error' ? error.message : error.name,
        )
      )
        throw error;
    }
  }
}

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

// Confirm the rules returned by the provider; an HTTP 200 alone is insufficient.
export async function configureBucketCors(
  client: S3Client,
  bucket: string,
  rules: CORSRule[],
) {
  await client.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: rules },
    }),
    { abortSignal: AbortSignal.timeout(3000) },
  );
  const result = await client.send(
    new GetBucketCorsCommand({ Bucket: bucket }),
    { abortSignal: AbortSignal.timeout(3000) },
  );
  if (canonicalRules(result.CORSRules) !== canonicalRules(rules))
    throw new Error('STORAGE_CORS_NOT_CONFIRMED');
}

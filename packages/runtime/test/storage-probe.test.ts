import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { inspectBucket } from '../src/storage-probe';

test('storage status distinguishes a missing bucket and hides provider error details', async () => {
  let corsOrigins: string[] | undefined;
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader('Content-Type', 'application/xml');
    if (req.url === '/?x-id=ListBuckets' || req.url === '/') {
      res.end(
        '<ListAllMyBucketsResult><Buckets><Bucket><Name>private</Name></Bucket></Buckets></ListAllMyBucketsResult>',
      );
    } else if (req.method === 'HEAD') {
      res.statusCode = 404;
      res.end();
    } else if (corsOrigins) {
      const origins = corsOrigins
        .map((origin) => `<AllowedOrigin>${origin}</AllowedOrigin>`)
        .join('');
      res.end(
        `<CORSConfiguration><CORSRule>${origins}<AllowedMethod>PUT</AllowedMethod><ExposeHeader>ETag</ExposeHeader></CORSRule></CORSConfiguration>`,
      );
    } else {
      res.statusCode = 404;
      res.end(
        '<Error><Code>NoSuchBucket</Code><Message>secret-provider-path</Message></Error>',
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new S3Client({
    region: 'us-east-1',
    endpoint: 'http://127.0.0.1:' + address.port,
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
  });
  try {
    const status = await inspectBucket(client, 'private');
    assert.equal(status.listed, true);
    assert.equal(status.head.ok, false);
    assert.equal(status.cors.code, 'NoSuchBucket');
    assert.doesNotMatch(
      JSON.stringify(status),
      /secret-provider-path|127\.0\.0\.1|fixture/,
    );
    const admin = 'https://admin.example.test';
    const creator = 'https://creator.example.test';
    corsOrigins = [creator, admin];
    const both = await inspectBucket(client, 'private', [admin, creator]);
    assert.equal(both.corsExactOrigin, true);
    assert.equal(both.corsExposesEtag, true);
    corsOrigins.push('*');
    assert.equal(
      (await inspectBucket(client, 'private', [admin, creator]))
        .corsExactOrigin,
      false,
    );
  } finally {
    client.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

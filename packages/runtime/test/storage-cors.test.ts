import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { configureBucketCors } from '../src/storage-cors';

test('bucket CORS maintenance confirms exact rules and rejects empty or denied responses', async () => {
  const requests: string[] = [];
  let mode = 'valid';
  const server = createServer((req, res) => {
    req.resume();
    requests.push(req.method ?? '');
    res.setHeader('Content-Type', 'application/xml');
    if (mode === 'denied') {
      res.writeHead(403);
      res.end('<Error><Code>AccessDenied</Code></Error>');
    } else if (req.method === 'PUT') res.end();
    else if (mode === 'empty') res.end('<ListBucketResult/>');
    else
      res.end(
        '<CORSConfiguration><CORSRule><AllowedMethod>PUT</AllowedMethod><AllowedOrigin>https://admin.example.test</AllowedOrigin><MaxAgeSeconds>300</MaxAgeSeconds></CORSRule></CORSConfiguration>',
      );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new S3Client({
    endpoint: 'http://127.0.0.1:' + address.port,
    region: 'us-east-1',
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
  });
  const rules = [
    {
      AllowedOrigins: ['https://admin.example.test'],
      AllowedMethods: ['PUT'],
      MaxAgeSeconds: 300,
    },
  ];
  try {
    await configureBucketCors(client, 'private', rules);
    assert.deepEqual(requests, ['PUT', 'GET']);
    mode = 'empty';
    await assert.rejects(
      configureBucketCors(client, 'private', rules),
      /STORAGE_CORS_NOT_CONFIRMED/,
    );
    requests.length = 0;
    mode = 'denied';
    await assert.rejects(configureBucketCors(client, 'private', rules), {
      name: 'AccessDenied',
    });
    assert.deepEqual(requests, ['PUT']);
  } finally {
    client.destroy();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

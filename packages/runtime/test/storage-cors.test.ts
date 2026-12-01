import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { S3Client } from '@aws-sdk/client-s3';
import { configureBucketCors } from '../src/storage-cors';

test('bucket CORS compatibility is signed before sending and requires confirmed exact rules', async () => {
  const requests: { method: string; path: string }[] = [];
  let deny = false;
  const server = createServer((req, res) => {
    req.resume();
    requests.push({ method: req.method ?? '', path: req.url ?? '' });
    res.setHeader('Content-Type', 'application/xml');
    if (deny) {
      res.writeHead(403);
      res.end('<Error><Code>AccessDenied</Code></Error>');
    } else if (req.url !== '/private?cors=true') {
      res.writeHead(404);
      res.end('<Error><Code>NoSuchBucket</Code></Error>');
    } else if (req.method === 'PUT') res.end();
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
    await configureBucketCors(client, 'private', rules, true);
    assert.deepEqual(requests, [
      { method: 'PUT', path: '/private/?cors=' },
      { method: 'PUT', path: '/private?cors=' },
      { method: 'PUT', path: '/private?cors=true' },
      { method: 'GET', path: '/private?cors=true' },
    ]);
    requests.length = 0;
    deny = true;
    await assert.rejects(configureBucketCors(client, 'private', rules, true), {
      name: 'AccessDenied',
    });
    assert.equal(requests.length, 1);
  } finally {
    client.destroy();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

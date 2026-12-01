import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { storage, closeRuntime } from '../src/index';

test('video reads and writes use a separate origin and identity without falling back to the upload writer', async () => {
  const keys = [
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_MEDIA_ENDPOINT',
    'S3_REGION',
    'S3_FORCE_PATH_STYLE',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_MEDIA_ACCESS_KEY_ID',
    'S3_MEDIA_SECRET_ACCESS_KEY',
    'S3_MEDIA_SECRET_KEY_FILE',
    'S3_BUCKET_MEDIA',
  ];
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  const requests: { origin: string; method: string; credential: string }[] = [];
  const servers = ['uploads', 'media'].map((origin) =>
    createServer((req, res) => {
      req.resume();
      const credential =
        /Credential=([^/]+)/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      requests.push({ origin, method: req.method ?? '', credential });
      if (
        origin === 'media' &&
        credential === 'media_reader' &&
        !['GET', 'HEAD'].includes(req.method ?? '')
      ) {
        res.writeHead(403, { 'Content-Type': 'application/xml' });
        res.end(
          '<Error><Code>AccessDenied</Code><Message>Read only</Message></Error>',
        );
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          ETag: '"fixture"',
        });
        res.end(req.method === 'GET' ? 'ciphertext' : '');
      }
    }),
  );
  try {
    const origins = [];
    for (const server of servers) {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      origins.push('http://127.0.0.1:' + address.port);
    }
    Object.assign(process.env, {
      S3_ENDPOINT: origins[0],
      S3_PUBLIC_ENDPOINT: origins[0],
      S3_MEDIA_ENDPOINT: origins[1],
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: 'true',
      S3_ACCESS_KEY_ID: 'upload_writer',
      S3_SECRET_ACCESS_KEY: 'fixture-secret',
      S3_MEDIA_ACCESS_KEY_ID: 'media_reader',
      S3_MEDIA_SECRET_ACCESS_KEY: 'fixture-media-secret',
      S3_BUCKET_MEDIA: 'media',
    });
    delete process.env.S3_MEDIA_SECRET_KEY_FILE;
    await storage.put(
      'media',
      'assets/poster',
      Buffer.from('image'),
      'image/png',
    );
    assert.deepEqual(requests.at(-1), {
      origin: 'uploads',
      method: 'PUT',
      credential: 'upload_writer',
    });
    const video = await storage.get('media', 'videos/test/segment.ts');
    assert.equal(await video.Body?.transformToString(), 'ciphertext');
    assert.deepEqual(requests.at(-1), {
      origin: 'media',
      method: 'GET',
      credential: 'media_reader',
    });
    await assert.rejects(
      storage.put(
        'media',
        'videos/test/overwrite.ts',
        Buffer.from('bad'),
        'video/mp2t',
      ),
      { name: 'AccessDenied' },
    );
    assert.deepEqual(requests.at(-1), {
      origin: 'media',
      method: 'PUT',
      credential: 'media_reader',
    });
    const readUrl = new URL(
      await storage.internalReadUrl('media', 'videos/test/segment.ts'),
    );
    assert.equal(readUrl.origin, origins[1]);
    process.env.S3_PUBLIC_ENDPOINT = 'https://browser.example.test';
    assert.equal(
      new URL(await storage.internalReadUrl('media', 'assets/poster')).origin,
      origins[0],
    );
    assert.equal(
      new URL(await storage.putUrl('media', 'assets/new/image', 'image/png'))
        .origin,
      'https://browser.example.test',
    );
    assert.equal(
      new URL(
        await storage.putUrl('media', 'assets/new/image', 'image/png', true),
      ).origin,
      origins[0],
    );
    assert.equal(
      new URL(
        await storage.partUrl(
          'originals',
          'originals/new/source',
          'fixture',
          1,
          true,
        ),
      ).origin,
      origins[0],
    );
    await closeRuntime();
    process.env.S3_MEDIA_ACCESS_KEY_ID = 'media_writer';
    await storage.putStream(
      'media',
      'videos/test/new.ts',
      Readable.from(Buffer.from('new')),
      3,
      'video/mp2t',
    );
    assert.deepEqual(requests.at(-1), {
      origin: 'media',
      method: 'PUT',
      credential: 'media_writer',
    });
  } finally {
    await closeRuntime();
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

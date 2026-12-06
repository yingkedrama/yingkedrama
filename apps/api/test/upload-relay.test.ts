import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import {
  redis,
  key,
  env,
  storage,
  connectRuntime,
  closeRuntime,
} from '@shortvideo/runtime';
import { initializeAuth, login, logout } from '../src/services/auth';
import {
  uploadRelayUrl,
  authorizeUploadRelay,
} from '../src/services/upload-relay';
import { createApp } from '../src/app';
import { relayTarget } from '../src/services/uploads';

test('upload relay binds capability to active administrator, upload owner, origin and exact part length', async () => {
  await connectRuntime();
  await initializeAuth();
  const id = randomUUID();
  const videoId = randomUUID();
  const fields = [
    'UPLOAD_RELAY_PUBLIC_BASE_URL',
    'UPLOAD_RELAY_CHUNK_BYTES',
    'DIRECT_VIDEO_UPLOAD',
    'GATEWAY_AUTH_SECRET',
    'GATEWAY_AUTH_SECRET_FILE',
  ];
  const previous = new Map(fields.map((field) => [field, process.env[field]]));
  let credential = '',
    capability = '';
  let videoCapabilities: string[] = [];
  const storedParts: string[] = [];
  try {
    delete process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
    assert.equal(await uploadRelayUrl('', id, null), null);
    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = 'https://gateway.example.test';
    process.env.GATEWAY_AUTH_SECRET = 'fixture-' + 'g'.repeat(64);
    delete process.env.GATEWAY_AUTH_SECRET_FILE;
    await query(
      "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,mime_type) VALUES($1,'image',$2,$3,4,'system_admin',now()+interval '1 hour','image/png')",
      [id, env.S3_BUCKET_MEDIA, 'assets/' + id + '/image'],
    );
    const signedIn = await login(
      env.ADMIN_USERNAME,
      env.ADMIN_PASSWORD,
      randomUUID(),
    );
    credential = signedIn.token;
    const url = await uploadRelayUrl(credential, id, null);
    assert.ok(url);
    assert.match(
      url,
      /^https:\/\/gateway\.example\.test\/uploads\/[a-f0-9]{64}$/,
    );
    capability = new URL(url).pathname.split('/')[2] ?? '';
    const stored = await redis.get(
      key(
        'upload-relay:' + createHash('sha256').update(capability).digest('hex'),
      ),
    );
    assert.ok(stored);
    assert.ok(!stored.includes(capability) && !stored.includes(credential));
    const app = createApp();
    const headers = {
      'x-gateway-secret': process.env.GATEWAY_AUTH_SECRET,
      'x-original-uri': new URL(url).pathname,
      'x-upload-origin': env.ADMIN_ORIGIN,
      'x-upload-length': '4',
    };
    const target = '/internal/uploads/authorize';
    assert.equal((await app.request(target)).status, 403);
    assert.equal(
      (
        await app.request(target, {
          headers: { ...headers, 'x-upload-length': '5' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await app.request(target, {
          headers: {
            ...headers,
            'x-upload-origin': 'https://attacker.invalid',
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await app.request(target, {
          headers: {
            ...headers,
            'x-original-uri':
              new URL(url).pathname + '?url=https://attacker.invalid',
          },
        })
      ).status,
      403,
    );
    const result = await app.request(target, { headers });
    assert.equal(result.status, 204);
    assert.equal(result.headers.get('x-upload-content-type'), 'image/png');
    assert.ok(
      new URL(result.headers.get('x-upload-upstream') ?? '').searchParams.has(
        'X-Amz-Signature',
      ),
    );
    const actor = (await import('@shortvideo/contracts')).permissions;
    const administrator = {
      id: 'system_admin',
      username: env.ADMIN_USERNAME,
      role: 'system_admin' as const,
      permissions: [...actor],
    };
    await query(
      "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,mime_type,multipart_upload_id,chunk_bytes) VALUES($1,'video',$2,$3,$4,'system_admin',now()+interval '1 hour','video/mp4','fixture',3145728)",
      [
        videoId,
        env.S3_BUCKET_ORIGINALS,
        'originals/' + videoId + '/source',
        7 * 1024 * 1024,
      ],
    );
    process.env.UPLOAD_RELAY_CHUNK_BYTES = '10485760';
    assert.equal(
      (await relayTarget(administrator, videoId, 1)).sizeBytes,
      3 * 1024 * 1024,
    );
    assert.equal(
      (await relayTarget(administrator, videoId, 3)).sizeBytes,
      1024 * 1024,
    );
    assert.equal(
      new URL((await relayTarget(administrator, videoId, 1)).url).origin,
      new URL(env.S3_ENDPOINT).origin,
    );
    await assert.rejects(relayTarget(administrator, videoId, 4));
    process.env.UPLOAD_RELAY_CHUNK_BYTES = '3145728';
    await assert.rejects(relayTarget(administrator, videoId, 1), {
      code: 'UPLOAD_RESTART_REQUIRED',
    });
    await query(
      "UPDATE upload_sessions SET transport='objects', multipart_upload_id=NULL WHERE id=$1",
      [videoId],
    );
    const batch = (partNumbers: number[], direct = false) =>
      app.request(
        `/admin/api/v1/uploads/${videoId}/parts${direct ? '?direct=1' : ''}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `yk_admin=${credential}`,
            Origin: env.ADMIN_ORIGIN,
            'x-csrf-token': signedIn.session.csrfToken,
          },
          body: JSON.stringify({ partNumbers }),
        },
      );
    assert.equal((await batch([1, 1])).status, 400);
    assert.equal((await batch([4])).status, 400);
    const issued = await batch([1, 3]);
    assert.equal(issued.status, 200);
    const { parts } = (await issued.json()) as {
      parts: { partNumber: number; url: string }[];
    };
    assert.deepEqual(
      parts.map(({ partNumber }) => partNumber),
      [1, 3],
    );
    videoCapabilities = parts.map(
      ({ url }) => new URL(url).pathname.split('/')[2] ?? '',
    );
    const [first, last] = videoCapabilities;
    assert.ok(first && last && first !== last);
    await assert.rejects(
      authorizeUploadRelay(last, '3145728', env.ADMIN_ORIGIN),
      { code: 'UPLOAD_LENGTH' },
    );
    await Promise.all(
      (
        [
          [first, 1, 3145728],
          [last, 3, 1048576],
        ] as const
      ).map(async ([token, number, size]) => {
        const part = await authorizeUploadRelay(
          token,
          String(size),
          env.ADMIN_ORIGIN,
        );
        const objectKey = `originals/${videoId}/source/parts/${number}`;
        assert.ok(new URL(part.url).pathname.endsWith('/' + objectKey));
        storedParts.push(objectKey);
        const put = await fetch(part.url, {
          method: 'PUT',
          headers: { 'Content-Type': part.contentType },
          body: new Uint8Array(size),
        });
        assert.equal(put.status, 200);
        const head = await storage.head(env.S3_BUCKET_ORIGINALS, objectKey);
        assert.equal(head.ContentLength, size);
        assert.equal(head.ETag, put.headers.get('etag'));
      }),
    );
    process.env.DIRECT_VIDEO_UPLOAD = 'admin';
    const directResponse = await batch([3], true);
    assert.equal(directResponse.status, 200);
    const { parts: directParts } = (await directResponse.json()) as {
      parts: { url: string }[];
    };
    const directUrl = new URL(directParts[0]?.url ?? '');
    assert.equal(directUrl.origin, new URL(env.S3_PUBLIC_ENDPOINT).origin);
    assert.equal(directUrl.searchParams.get('X-Amz-Expires'), '180');
    assert.match(
      directUrl.searchParams.get('X-Amz-SignedHeaders') ?? '',
      /(?:^|;)content-length(?:;|$)/,
    );
    assert.equal((await fetch(directUrl)).status, 403);
    assert.equal(
      (await fetch(new URL(directUrl.pathname, directUrl.origin))).status,
      403,
    );
    const bucketPath = directUrl.pathname.split('/')[1];
    assert.ok(bucketPath);
    assert.equal(
      (await fetch(new URL(`/${bucketPath}?list-type=2`, directUrl.origin)))
        .status,
      403,
    );
    assert.equal(
      (await fetch(directUrl, { method: 'PUT', body: new Uint8Array(1) }))
        .status,
      403,
    );
    const valid = await fetch(directUrl, {
      method: 'PUT',
      body: new Uint8Array(1024 * 1024),
    });
    assert.equal(valid.status, 200);
    assert.ok(valid.headers.get('etag'));
    await query(
      "UPDATE upload_sessions SET created_by_actor='other-operator' WHERE id=$1",
      [id],
    );
    await assert.rejects(
      relayTarget(
        {
          id: randomUUID(),
          username: 'other',
          role: 'operator',
          permissions: ['asset:write'],
        },
        id,
        null,
      ),
      { status: 403 },
    );
    // An invalid capability never chooses a target.
    await assert.rejects(
      authorizeUploadRelay('f'.repeat(64), '4', env.ADMIN_ORIGIN),
    );
    await query("UPDATE upload_sessions SET status='expired' WHERE id=$1", [
      id,
    ]);
    assert.equal((await app.request(target, { headers })).status, 403);
    await logout(credential);
    assert.equal((await app.request(target, { headers })).status, 401);
    await assert.rejects(
      authorizeUploadRelay(first, '3145728', env.ADMIN_ORIGIN),
      { status: 401 },
    );
  } finally {
    if (credential) await logout(credential);
    if (capability)
      await redis.del(
        key(
          'upload-relay:' +
            createHash('sha256').update(capability).digest('hex'),
        ),
      );
    for (const token of videoCapabilities)
      await redis.del(
        key('upload-relay:' + createHash('sha256').update(token).digest('hex')),
      );
    for (const objectKey of storedParts)
      await storage.remove(env.S3_BUCKET_ORIGINALS, objectKey);
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      [id, videoId],
    ]);
    for (const [field, value] of previous) {
      if (value === undefined) delete process.env[field];
      else process.env[field] = value;
    }
    await closeRuntime();
    await pool.end();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import { digest, env, closeRuntime } from '@shortvideo/runtime';
import { assetUrl, authorizeAsset } from '../src/services/asset-delivery';
import { createApp } from '../src/app';

test('image capabilities bind asset ID and expiry, hide storage and recheck readiness', async () => {
  const id = randomUUID(),
    other = randomUUID();
  const fields = [
    'MEDIA_PUBLIC_BASE_URL',
    'GATEWAY_AUTH_SECRET',
    'GATEWAY_AUTH_SECRET_FILE',
  ];
  const previous = new Map(fields.map((field) => [field, process.env[field]]));
  try {
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://gateway.example.test';
    process.env.GATEWAY_AUTH_SECRET = 'a'.repeat(64);
    delete process.env.GATEWAY_AUTH_SECRET_FILE;
    await query(
      `INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name)
      VALUES($1,'generated',$2,$3,'image/png',4,1,1,'test','test')`,
      [id, env.S3_BUCKET_MEDIA, 'assets/' + id + '/image'],
    );
    const url = await assetUrl(
      id,
      env.S3_BUCKET_MEDIA,
      'assets/' + id + '/image',
    );
    const path = new URL(url).pathname;
    assert.equal(new URL(url).origin, process.env.MEDIA_PUBLIC_BASE_URL);
    assert.doesNotMatch(url, /X-Amz|\/image|bucket/);
    const target = await authorizeAsset(path);
    assert.ok(new URL(target.url).searchParams.has('X-Amz-Signature'));
    assert.equal(target.mimeType, 'image/png');
    for (const invalid of [
      path.replace(id, other),
      path + '?url=https://attacker.invalid',
      path.slice(0, -1) + (path.endsWith('a') ? 'b' : 'a'),
    ])
      await assert.rejects(authorizeAsset(invalid), { status: 403 });
    const expires = Math.floor(Date.now() / 1000) - 1;
    await assert.rejects(
      authorizeAsset(
        `/assets/${id}/${expires}/${digest('asset-delivery:v1:' + id + ':' + expires)}`,
      ),
      { status: 403 },
    );
    const app = createApp();
    assert.equal(
      (
        await app.request('/internal/assets/authorize', {
          headers: { 'x-original-uri': path },
        })
      ).status,
      403,
    );
    const response = await app.request('/internal/assets/authorize', {
      headers: {
        'x-original-uri': path,
        'x-gateway-secret': process.env.GATEWAY_AUTH_SECRET,
      },
    });
    assert.equal(response.status, 204);
    await query("UPDATE operation_assets SET status='archived' WHERE id=$1", [
      id,
    ]);
    await assert.rejects(authorizeAsset(path), { status: 403 });
  } finally {
    await query('DELETE FROM operation_assets WHERE id=$1', [id]);
    for (const [field, value] of previous) {
      if (value === undefined) delete process.env[field];
      else process.env[field] = value;
    }
    await closeRuntime();
    await pool.end();
  }
});

import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { query, pool } from '@shortvideo/database';
import {
  digest,
  env,
  connectRuntime,
  closeRuntime,
  storage,
} from '@shortvideo/runtime';
import type { Banner, Drama, Page } from '@shortvideo/contracts';
import { assetUrl, authorizeAsset } from '../src/services/asset-delivery';
import { cardImageKey, displayImageKey } from '../src/services/asset-images';
import { createApp } from '../src/app';

before(() => connectRuntime());
after(async () => {
  await closeRuntime();
  await pool.end();
});

test('image capabilities bind asset ID and expiry, hide storage and recheck readiness', async () => {
  const id = randomUUID(),
    other = randomUUID(),
    dramaId = randomUUID(),
    bannerId = randomUUID();
  const objectKey = 'assets/' + id + '/image';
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
      [id, env.S3_BUCKET_MEDIA, objectKey],
    );
    const url = await assetUrl(id, env.S3_BUCKET_MEDIA, objectKey);
    const path = new URL(url).pathname;
    const displayPath = new URL(
      await assetUrl(id, env.S3_BUCKET_MEDIA, objectKey, true),
    ).pathname;
    assert.notEqual(displayPath, path);
    assert.equal(new URL(url).origin, process.env.MEDIA_PUBLIC_BASE_URL);
    assert.doesNotMatch(url, /X-Amz|\/image|bucket/);
    const target = await authorizeAsset(path);
    assert.ok(new URL(target.url).searchParams.has('X-Amz-Signature'));
    assert.equal(target.mimeType, 'image/png');
    assert.equal((await authorizeAsset(displayPath)).mimeType, 'image/png');
    await query(
      'UPDATE operation_assets SET has_display_image=true WHERE id=$1',
      [id],
    );
    const display = await authorizeAsset(displayPath);
    assert.equal(display.mimeType, 'image/webp');
    assert.ok(
      new URL(display.url).pathname.endsWith('/' + displayImageKey(objectKey)),
    );
    assert.equal((await authorizeAsset(path)).mimeType, 'image/png');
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
    await query(
      `INSERT INTO dramas(id,title,cover_asset_id,status,published_at)
       VALUES($1,$2,$3,'published',now())`,
      [dramaId, dramaId, id],
    );
    await query(
      `INSERT INTO banners(id,placement,title,image_asset_id,target_type,target_drama_id,status)
       VALUES($1,'home',$2::uuid::text,$3,'drama',$2::uuid,'enabled')`,
      [bannerId, dramaId, id],
    );
    await query('UPDATE operation_assets SET has_card_image=true WHERE id=$1', [
      id,
    ]);
    const list = await app.request('/api/v1/dramas?q=' + dramaId);
    assert.equal(list.status, 200);
    const { items } = (await list.json()) as Page<Drama>;
    const coverUrl = items.find((item) => item.id === dramaId)?.coverUrl;
    assert.ok(coverUrl);
    const card = await authorizeAsset(new URL(coverUrl).pathname);
    assert.ok(
      new URL(card.url).pathname.endsWith('/' + cardImageKey(objectKey)),
    );
    const home = await app.request('/api/v1/home');
    assert.equal(home.status, 200);
    assert.match(
      home.headers.get('vercel-cdn-cache-control') ?? '',
      /^public, s-maxage=(?:[1-9]|1[0-5])$/,
    );
    const accountHome = await app.request('/api/v1/home', {
      headers: { Authorization: 'Bearer fixture' },
    });
    assert.equal(accountHome.headers.get('vercel-cdn-cache-control'), null);
    const categories = await app.request('/api/v1/categories');
    assert.equal(
      categories.headers.get('vercel-cdn-cache-control'),
      'public, s-maxage=30',
    );
    const cookieCategories = await app.request('/api/v1/categories', {
      headers: { Cookie: 'fixture=1' },
    });
    assert.equal(
      cookieCategories.headers.get('vercel-cdn-cache-control'),
      null,
    );
    const { banners } = (await home.json()) as { banners: Banner[] };
    const bannerUrl = banners.find((item) => item.id === bannerId)?.imageUrl;
    assert.ok(bannerUrl);
    for (const source of [coverUrl, bannerUrl]) {
      assert.equal(
        (await authorizeAsset(new URL(source).pathname)).mimeType,
        'image/webp',
      );
    }
    await query("UPDATE operation_assets SET status='archived' WHERE id=$1", [
      id,
    ]);
    await assert.rejects(authorizeAsset(path), { status: 403 });
    await assert.rejects(authorizeAsset(displayPath), { status: 403 });
  } finally {
    await query('DELETE FROM banners WHERE id=$1', [bannerId]);
    await query('DELETE FROM dramas WHERE id=$1', [dramaId]);
    await query('DELETE FROM operation_assets WHERE id=$1', [id]);
    for (const [field, value] of previous) {
      if (value === undefined) delete process.env[field];
      else process.env[field] = value;
    }
  }
});

test('cloud cover maintenance previews and backfills only with its maintenance credentials', async () => {
  const id = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
  const after = 'ffffffff-ffff-4fff-bfff-fffffffffffe';
  const objectKey = 'assets/' + randomUUID() + '/image';
  const bucket = env.S3_BUCKET_MEDIA;
  const source = await readFile(
    new URL('../../../docs/design/assets/night.jpg', import.meta.url),
  );
  const previous = process.env.CRON_SECRET;
  const secret = randomUUID() + randomUUID();
  process.env.CRON_SECRET = secret;
  const url = '/internal/maintenance/cover-images?after=' + after;
  const headers = { authorization: 'Bearer ' + secret };
  try {
    await storage.put(bucket, objectKey, source, 'image/jpeg');
    await query(
      `INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name)
       VALUES($1,'generated',$2,$3,'image/jpeg',$4,1,1,'test','test')`,
      [id, bucket, objectKey, source.length],
    );
    const app = createApp();
    assert.equal((await app.request(url, { method: 'POST' })).status, 403);
    const preview = await app.request(url, { headers });
    assert.equal(preview.status, 200);
    assert.deepEqual(await preview.json(), {
      selected: 1,
      optimized: 0,
      cardsOptimized: 0,
      keptOriginal: 0,
      failed: [],
      nextCursor: id,
    });
    const apply = await app.request(url, { method: 'POST', headers });
    assert.equal(apply.status, 200);
    assert.deepEqual(await apply.json(), {
      selected: 1,
      optimized: 1,
      cardsOptimized: 1,
      keptOriginal: 0,
      failed: [],
      nextCursor: id,
    });
    const display = await storage.head(bucket, displayImageKey(objectKey));
    assert.equal(display.ContentType, 'image/webp');
    const again = await app.request(url, { method: 'POST', headers });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), {
      selected: 0,
      optimized: 0,
      cardsOptimized: 0,
      keptOriginal: 0,
      failed: [],
      nextCursor: null,
    });
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
    await query('DELETE FROM operation_assets WHERE id=$1 AND object_key=$2', [
      id,
      objectKey,
    ]);
    await storage.remove(bucket, displayImageKey(objectKey));
    await storage.remove(bucket, cardImageKey(objectKey));
    await storage.remove(bucket, objectKey);
  }
});

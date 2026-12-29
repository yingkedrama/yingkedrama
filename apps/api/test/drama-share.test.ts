import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { pool, query } from '@shortvideo/database';
import {
  closeRuntime,
  connectRuntime,
  env,
  storage,
} from '@shortvideo/runtime';
import { createApp } from '../src/app';
import { brand } from '../src/brand';
import { cardImageKey } from '../src/services/asset-images';

before(() => connectRuntime());
after(async () => {
  await closeRuntime();
  await pool.end();
});

test('sharing exposes a public preview and a same-brand detail link only while published', async () => {
  const app = createApp();
  const id = randomUUID();
  const assetId = randomUUID();
  const objectKey = 'assets/' + assetId + '/share-test';
  const bucket = env.S3_BUCKET_MEDIA;
  const path = '/api/v1/share/' + id;
  const url = brand.web + '/s/' + id;
  const image = await sharp({
    create: { width: 30, height: 40, channels: 3, background: '#bb5533' },
  })
    .webp()
    .toBuffer();
  try {
    await storage.put(bucket, cardImageKey(objectKey), image, 'image/webp');
    await query(
      `INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name,has_card_image)
       VALUES($1,'generated',$2,$3,'image/webp',$4,30,40,'test','share-test',true)`,
      [assetId, bucket, objectKey, image.length],
    );
    await query(
      `INSERT INTO dramas(id,title,summary,cover_asset_id,status,published_at)
       VALUES($1,$2,$3,$4,'published',now())`,
      [id, '分享测试 <script>', '简介 "引号"\n第二行', assetId],
    );

    const response = await app.request(
      'https://api.example.test' + path + '?redirect=https://attacker.invalid',
      { headers: { 'X-Forwarded-Host': 'attacker.invalid' } },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const page = await response.text();
    assert.ok(
      page.includes('property="og:title" content="分享测试 &lt;script&gt;"'),
    );
    assert.ok(
      page.includes(
        'property="og:description" content="简介 &quot;引号&quot; 第二行"',
      ),
    );
    assert.ok(page.includes('property="og:url" content="' + url + '"'));
    assert.ok(page.includes('property="og:image" content="' + url + '/cover"'));
    assert.ok(
      page.includes(
        `id="watch" href="${brand.web}/#/pages/detail/index?id=${id}"`,
      ),
    );
    assert.doesNotMatch(page, /attacker\.invalid|X-Amz|share-test|\.m3u8/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(
      response.headers.get('Content-Security-Policy') ?? '',
    )?.[1];
    assert.ok(nonce && page.includes(`<script nonce="${nonce}">`));

    const cover = await app.request(path + '/cover');
    assert.equal(cover.status, 200);
    assert.equal(cover.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(cover.headers.get('Cache-Control'), 'no-store');
    const decoded = await sharp(
      Buffer.from(await cover.arrayBuffer()),
    ).metadata();
    assert.deepEqual(
      [decoded.format, decoded.width, decoded.height],
      ['jpeg', 30, 40],
    );

    await query("UPDATE operation_assets SET status='archived' WHERE id=$1", [
      assetId,
    ]);
    const fallback = await app.request(path + '/cover');
    assert.equal(fallback.status, 302);
    assert.equal(
      fallback.headers.get('Location'),
      brand.web + '/static/brand/icon-192.png',
    );
    assert.ok(
      (await (await app.request(path)).text()).includes(
        `property="og:image" content="${brand.web}/static/brand/icon-192.png"`,
      ),
    );

    for (const status of ['offline', 'draft']) {
      await query('UPDATE dramas SET status=$2 WHERE id=$1', [id, status]);
      const unavailable = await app.request(path);
      assert.equal(unavailable.status, 404);
      assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
      const page = await unavailable.text();
      assert.match(page, /剧目暂不可用/);
      assert.doesNotMatch(page, /分享测试|og:title|id="watch"/);
      assert.equal((await app.request(path + '/cover')).status, 404);
    }
  } finally {
    await query('DELETE FROM dramas WHERE id=$1', [id]);
    await query('DELETE FROM operation_assets WHERE id=$1', [assetId]);
    await storage.remove(bucket, cardImageKey(objectKey));
  }
});

test('unknown or malformed share IDs show the same unavailable page', async () => {
  const app = createApp();
  for (const id of [randomUUID(), 'invalid']) {
    const path = '/api/v1/share/' + id;
    const response = await app.request(path);
    assert.equal(response.status, 404);
    assert.match(await response.text(), /剧目暂不可用/);
    assert.equal((await app.request(path + '/cover')).status, 404);
  }
});

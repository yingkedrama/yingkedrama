import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrapMediaKey } from '@shortvideo/runtime/media-crypto';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createApp } from '../src/app';
import { initializeAuth } from '../src/services/auth';
import { publishDueEpisodes } from '../src/services/content';
import { authorizeMedia } from '../src/services/media';
import { displayImageKey } from '../src/services/asset-images';
import {
  connectRuntime,
  closeRuntime,
  env,
  storage,
} from '@shortvideo/runtime';
import { changed, query, pool, transaction } from '@shortvideo/database';
import type {
  AdminCategory,
  Category,
  CreatedEpisode,
  DeletedEpisodeBatch,
  Session,
  Drama,
  Episode,
  EpisodeUploadBatch,
  EpisodeReviewPage,
  Overview,
  Page,
  UploadTicket,
  Playback,
  Analytics,
  DailyPlaybackPerformance,
  Product,
} from '@shortvideo/contracts';
const app = createApp(),
  prefix = 'test-' + randomUUID(),
  ids = {
    drama: '',
    category: '',
    categorizedDrama: '',
    episode: '',
    operator: '',
    asset: '',
    uploads: [] as string[],
    user: '',
  };
let cookie = '',
  csrf = '',
  previewPath = '';
async function call(
  path: string,
  method = 'GET',
  body?: unknown,
  options: {
    cookie?: string;
    csrf?: string;
    origin?: string;
    idempotency?: string;
    token?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    origin: options.origin ?? env.ADMIN_ORIGIN,
    'x-csrf-token': options.csrf ?? csrf,
    cookie: options.cookie ?? cookie,
    'idempotency-key': options.idempotency ?? randomUUID(),
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers['authorization'] = 'Bearer ' + options.token;
  return app.fetch(
    new Request('http://api.local' + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    { remoteAddress: prefix },
  );
}
async function login(username: string, password: string) {
  const first = await call('/admin/api/v1/auth/csrf');
  const c = first.headers.get('set-cookie')?.split(';')[0] ?? '';
  const v = (await first.json()) as { csrfToken: string };
  const response = await call(
    '/admin/api/v1/auth/login',
    'POST',
    { username, password },
    { cookie: c, csrf: v.csrfToken },
  );
  assert.equal(response.status, 200);
  const session = (await response.json()) as Session;
  return {
    cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
    csrf: session.csrfToken,
  };
}
async function ok<T>(response: Response, status = 200): Promise<T> {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data as T;
}
test('application authorization, transactions, upload verification and publication playback', async (t) => {
  await connectRuntime();
  await initializeAuth();
  const dir = await mkdtemp(join(tmpdir(), 'yingke-api-test-'));
  try {
    await t.test(
      'write endpoints reject invalid origin and login CSRF; private endpoints need a session',
      async () => {
        assert.equal((await call('/admin/api/v1/dramas')).status, 401);
        assert.equal(
          (
            await call(
              '/admin/api/v1/auth/login',
              'POST',
              { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD },
              { origin: 'https://untrusted.example' },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await call('/admin/api/v1/auth/login', 'POST', {
              username: env.ADMIN_USERNAME,
              password: env.ADMIN_PASSWORD,
            })
          ).status,
          403,
        );
        const session = await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);
        cookie = session.cookie;
        csrf = session.csrf;
      },
    );
    await t.test(
      'concurrent create is idempotent, mismatched key conflicts and optimistic update is enforced',
      async () => {
        const idempotency = randomUUID(),
          body = {
            title: prefix,
            summary: 'Integration fixture',
            categoryId: null,
            coverAssetId: null,
          };
        const requests = await Promise.all([
          call('/admin/api/v1/dramas', 'POST', body, { idempotency }),
          call('/admin/api/v1/dramas', 'POST', body, { idempotency }),
        ]);
        const a = await ok<{ id: string }>(requests[0] as Response, 201),
          b = await ok<{ id: string }>(requests[1] as Response, 201);
        assert.equal(a.id, b.id);
        ids.drama = a.id;
        assert.equal(
          (
            await call(
              '/admin/api/v1/dramas',
              'POST',
              { ...body, title: 'changed' },
              { idempotency },
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await call('/admin/api/v1/dramas/' + a.id, 'PATCH', {
              ...body,
              rowVersion: '99',
            })
          ).status,
          409,
        );
        ids.episode = (
          await ok<{ id: string }>(
            await call('/admin/api/v1/dramas/' + a.id + '/episodes', 'POST', {
              episodeNo: 1,
              title: 'Fixture',
            }),
            201,
          )
        ).id;
      },
    );
    await t.test(
      'pricing operators can open a drama and read only its products and episodes',
      async () => {
        const endpoint = '/admin/api/v1';
        const username = 'pricing_' + randomUUID().slice(0, 16);
        const password = randomUUID();
        const operator = await ok<{ id: string }>(
          await call(endpoint + '/operators', 'POST', {
            username,
            password,
            permissions: ['commerce:write'],
          }),
          201,
        );
        let productId: string | undefined;
        try {
          const pricing = await login(username, password);
          const get = (path: string) =>
            call(endpoint + path, 'GET', undefined, pricing);
          const write = (path: string, body: unknown) =>
            call(endpoint + path, 'POST', body, pricing);
          const dramas = await ok<Page<Drama>>(
            await get('/dramas?q=' + prefix),
          );
          assert.ok(dramas.items.some((item) => item.id === ids.drama));
          const drama = await ok<Drama>(await get('/dramas/' + ids.drama));
          assert.equal(drama.id, ids.drama);
          assert.equal(
            (
              await call(
                endpoint + '/dramas/' + drama.id + '/series-status',
                'PATCH',
                {
                  rowVersion: drama.rowVersion,
                  seriesStatus: 'completed',
                },
                pricing,
              )
            ).status,
            403,
          );
          const episodes = await ok<Episode[]>(
            await get('/episodes?dramaId=' + ids.drama),
          );
          assert.deepEqual(
            episodes.map((episode) => episode.id),
            [ids.episode],
          );
          assert.equal((await get('/episodes')).status, 403);
          assert.equal(
            (
              await write('/dramas/' + ids.drama + '/episodes/batch', {
                titles: ['Forbidden'],
              })
            ).status,
            403,
          );
          assert.equal(
            (
              await call(
                endpoint + '/dramas/' + ids.drama + '/episodes',
                'PATCH',
                {},
                pricing,
              )
            ).status,
            403,
          );
          assert.equal((await write('/dramas', {})).status, 403);
          assert.equal(
            (await write('/episodes/' + ids.episode + '/publish', {})).status,
            403,
          );
          assert.equal(
            (await get('/commerce/products?dramaId=invalid')).status,
            400,
          );
          const saved = await ok<{ id: string }>(
            await write('/commerce/products', {
              kind: 'episode',
              dramaId: ids.drama,
              episodeId: ids.episode,
              amountMinor: 299,
              currency: 'CNY',
              status: 'disabled',
            }),
          );
          productId = saved.id;
          const products = await ok<Product[]>(
            await get('/commerce/products?dramaId=' + ids.drama),
          );
          assert.deepEqual(
            products.map((product) => product.id),
            [productId],
          );
          assert.deepEqual(
            await ok<Product[]>(
              await get('/commerce/products?dramaId=' + randomUUID()),
            ),
            [],
          );
          await call(endpoint + '/auth/logout', 'POST', undefined, pricing);
        } finally {
          if (productId) {
            await transaction(async (db) => {
              await db.query('DELETE FROM product_prices WHERE product_id=$1', [
                productId,
              ]);
              await db.query('DELETE FROM commerce_products WHERE id=$1', [
                productId,
              ]);
            });
          }
          await query(
            'DELETE FROM admin_audit_logs WHERE admin_user_id=$1 OR resource_id=$1::text',
            [operator.id],
          );
          await query('DELETE FROM admin_users WHERE id=$1', [operator.id]);
        }
      },
    );
    await t.test(
      'managing categories updates cached options and preserves existing drama assignments',
      async () => {
        const adminPath = '/admin/api/v1/categories';
        const publicPath = '/api/v1/categories';
        await ok<Category[]>(await call(publicPath));
        const input = { name: prefix, sortOrder: 0, enabled: true };
        const idempotency = randomUUID();
        const created = await call(adminPath, 'POST', input, { idempotency });
        const category = await ok<AdminCategory>(created, 201);
        ids.category = category.id;
        const replay = await ok<AdminCategory>(
          await call(adminPath, 'POST', input, { idempotency }),
          201,
        );
        assert.equal(replay.id, category.id);
        assert.ok(
          (await ok<Category[]>(await call(publicPath))).some(
            ({ id }) => id === category.id,
          ),
        );
        const dramaInput = {
          title: prefix + '-categorized',
          categoryId: category.id,
        };
        ids.categorizedDrama = (
          await ok<{ id: string }>(
            await call('/admin/api/v1/dramas', 'POST', dramaInput),
            201,
          )
        ).id;
        const categoryPath = adminPath + '/' + category.id;
        const update = {
          name: prefix + '-renamed',
          sortOrder: 1,
          enabled: false,
          rowVersion: category.rowVersion,
        };
        const edits = await Promise.all([
          call(categoryPath, 'PATCH', update),
          call(categoryPath, 'PATCH', update),
        ]);
        assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
        const managed = await ok<Page<AdminCategory>>(
          await call(adminPath + '/manage?limit=100'),
        );
        const disabled = managed.items.find(({ id }) => id === category.id);
        assert.equal(disabled?.name, update.name);
        assert.equal(disabled.sortOrder, 1);
        assert.equal(disabled.enabled, false);
        for (const path of [adminPath, publicPath]) {
          assert.ok(
            !(await ok<Category[]>(await call(path))).some(
              ({ id }) => id === category.id,
            ),
          );
        }
        const rejected = await call('/admin/api/v1/dramas', 'POST', dramaInput);
        assert.equal(rejected.status, 409);
        assert.equal(
          (await rejected.json()).error.code,
          'CATEGORY_UNAVAILABLE',
        );
        const dramaPath = '/admin/api/v1/dramas/' + ids.categorizedDrama;
        const drama = await ok<Drama>(await call(dramaPath));
        await ok(
          await call(dramaPath, 'PATCH', {
            ...dramaInput,
            rowVersion: drama.rowVersion,
          }),
        );
        assert.equal(
          (await ok<Drama>(await call(dramaPath))).categoryId,
          category.id,
        );
        await ok(
          await call(categoryPath, 'PATCH', {
            ...input,
            rowVersion: disabled.rowVersion,
          }),
        );
        assert.ok(
          (await ok<Category[]>(await call(publicPath))).some(
            ({ id }) => id === category.id,
          ),
        );
      },
    );
    let operatorSession: { cookie: string; csrf: string };
    const operatorName =
        'test_' + randomUUID().replaceAll('-', '').slice(0, 20),
      password = randomUUID();
    await t.test(
      'upload-only operators cannot publish, edit content or manage accounts; revocation is immediate',
      async () => {
        ids.operator = (
          await ok<{ id: string }>(
            await call('/admin/api/v1/operators', 'POST', {
              username: operatorName,
              password,
              permissions: ['media:upload'],
            }),
            201,
          )
        ).id;
        operatorSession = await login(operatorName, password);
        for (const path of [
          '/categories/manage',
          '/commerce/products',
          '/commerce/orders',
          '/commerce/users',
        ])
          assert.equal(
            (
              await call(
                '/admin/api/v1' + path,
                'GET',
                undefined,
                operatorSession,
              )
            ).status,
            403,
          );
        assert.equal(
          (
            await call(
              '/admin/api/v1/commerce/orders/' + randomUUID() + '/refund',
              'POST',
              { reason: 'denied' },
              operatorSession,
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await call(
              '/admin/api/v1/episodes/' + ids.episode + '/publish',
              'POST',
              {},
              operatorSession,
            )
          ).status,
          403,
        );
        for (const path of [
          '/episodes/' + ids.episode + '/return',
          '/dramas/' + ids.drama + '/offline',
          '/dramas/' + ids.drama + '/restore',
        ])
          assert.equal(
            (await call('/admin/api/v1' + path, 'POST', {}, operatorSession))
              .status,
            403,
          );
        assert.equal(
          (
            await call(
              '/admin/api/v1/operators',
              'GET',
              undefined,
              operatorSession,
            )
          ).status,
          403,
        );
        assert.equal(
          (await call('/admin/api/v1/dramas', 'POST', {}, operatorSession))
            .status,
          403,
        );
        assert.equal(
          (await call('/admin/api/v1/categories', 'POST', {}, operatorSession))
            .status,
          403,
        );
        assert.equal(
          (
            await call(
              '/admin/api/v1/categories/' + randomUUID(),
              'PATCH',
              {},
              operatorSession,
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await call(
              '/admin/api/v1/uploads',
              'POST',
              {
                kind: 'image',
                name: 'x.jpg',
                mimeType: 'image/jpeg',
                sizeBytes: 10,
              },
              operatorSession,
            )
          ).status,
          403,
        );
        await ok(
          await call('/admin/api/v1/operators/' + ids.operator, 'PATCH', {
            rowVersion: '1',
            status: 'disabled',
            permissions: ['media:upload'],
          }),
        );
        assert.equal(
          (
            await call(
              '/admin/api/v1/session',
              'GET',
              undefined,
              operatorSession,
            )
          ).status,
          401,
        );
      },
    );
    await t.test(
      'image bytes are verified, completion is repeatable and audit commits once',
      async () => {
        const bytes = await sharp(
          await readFile(
            new URL('../../../docs/design/assets/night.jpg', import.meta.url),
          ),
        )
          .resize(720, 960)
          .png()
          .toBuffer();
        const ticket = await ok<UploadTicket>(
          await call('/admin/api/v1/uploads', 'POST', {
            kind: 'image',
            name: prefix + '.png',
            mimeType: 'image/png',
            sizeBytes: bytes.length,
          }),
          201,
        );
        ids.uploads.push(ticket.id);
        assert.ok(ticket.url);
        const put = await fetch(ticket.url, {
          method: 'PUT',
          body: bytes,
          headers: { 'Content-Type': 'image/png' },
        });
        assert.equal(put.status, 200);
        const [a, b] = await Promise.all([
          call('/admin/api/v1/uploads/' + ticket.id + '/complete', 'POST', {
            parts: [],
          }),
          call('/admin/api/v1/uploads/' + ticket.id + '/complete', 'POST', {
            parts: [],
          }),
        ]);
        ids.asset = (await ok<{ assetId: string }>(a)).assetId;
        assert.equal((await ok<{ assetId: string }>(b)).assetId, ids.asset);
        const [count] = await query<{ n: number }>(
          `SELECT count(*)::int AS n FROM admin_audit_logs WHERE action='upload.complete' AND resource_id=$1`,
          [ticket.id],
        );
        assert.equal(count?.n, 1);
        const [asset] = await query<{
          bucket: string;
          objectKey: string;
          hasDisplayImage: boolean;
        }>(
          'SELECT bucket,object_key AS "objectKey",has_display_image AS "hasDisplayImage" FROM operation_assets WHERE id=$1',
          [ids.asset],
        );
        assert.ok(asset?.hasDisplayImage);
        const original = await storage.head(asset.bucket, asset.objectKey);
        const display = await storage.get(
          asset.bucket,
          displayImageKey(asset.objectKey),
        );
        assert.ok(display.Body);
        const displayBytes = await display.Body.transformToByteArray();
        assert.equal(original.ContentLength, bytes.length);
        assert.equal(display.ContentType, 'image/webp');
        assert.ok(displayBytes.byteLength < bytes.length * 0.9);
        const dimensions = await sharp(displayBytes).metadata();
        assert.ok(dimensions.width <= 960 && dimensions.height <= 1280);
        const broken = await ok<UploadTicket>(
          await call('/admin/api/v1/uploads', 'POST', {
            kind: 'image',
            name: 'invalid.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: bytes.length,
          }),
          201,
        );
        ids.uploads.push(broken.id);
        assert.ok(broken.url);
        await fetch(broken.url, {
          method: 'PUT',
          body: bytes,
          headers: { 'Content-Type': 'image/jpeg' },
        });
        assert.equal(
          (
            await call(
              '/admin/api/v1/uploads/' + broken.id + '/complete',
              'POST',
              { parts: [] },
            )
          ).status,
          400,
        );
        const d = await ok<Drama>(
          await call('/admin/api/v1/dramas/' + ids.drama),
        );
        await ok(
          await call('/admin/api/v1/dramas/' + ids.drama, 'PATCH', {
            title: prefix,
            summary: 'Integration fixture',
            categoryId: null,
            coverAssetId: ids.asset,
            rowVersion: d.rowVersion,
          }),
        );
      },
    );
    // Generate a real output fixture; full source-to-output processing is tested in the Worker workspace.
    await t.test(
      'publishing requires review checks and an actual S3 output; duplicate publish is idempotent',
      async () => {
        const file = join(dir, 'fixture.mp4');
        await promisify(execFile)(env.FFMPEG_PATH, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=blue:s=240x426:r=24:d=1',
          '-c:v',
          'libx264',
          '-threads',
          '2',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          file,
        ]);
        const outputBytes = await readFile(file);
        const source = {
          size_bytes: outputBytes.length,
          duration_ms: 1000,
          width: 240,
          height: 426,
          video_codec: 'h264',
          audio_codec: null,
        };
        const [upload] = await query<{ id: string }>(
          `INSERT INTO upload_sessions(kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at) VALUES('video',$1,$2,1,1,'verified',$3,now()+interval '1 hour') RETURNING id`,
          [env.S3_BUCKET_ORIGINALS, 'test/' + prefix, prefix],
        );
        assert.ok(upload);
        ids.uploads.push(upload.id);
        const [asset] = await query<{ id: string }>(
          'INSERT INTO media_assets(upload_session_id) VALUES($1) RETURNING id',
          [upload.id],
        );
        assert.ok(asset);
        const [version] = await query<{ id: string }>(
          `INSERT INTO media_versions(media_asset_id,version_no,template_version,status) VALUES($1,1,'test','ready') RETURNING id`,
          [asset.id],
        );
        assert.ok(version);
        // Copy output to a test-scoped key to preserve uniqueness and clean up safely.
        const key = randomBytes(16),
          keyFile = join(dir, 'key'),
          keyInfo = join(dir, 'keyinfo');
        await writeFile(keyFile, key, { mode: 0o600 });
        await writeFile(keyInfo, 'key\n' + keyFile + '\n', { mode: 0o600 });
        await promisify(execFile)('ffmpeg', [
          '-y',
          '-i',
          file,
          '-c',
          'copy',
          '-hls_time',
          '4',
          '-hls_playlist_type',
          'vod',
          '-hls_key_info_file',
          keyInfo,
          '-hls_segment_filename',
          join(dir, 'seg%05d.ts'),
          join(dir, 'index.m3u8'),
        ]);
        const playlist = await readFile(join(dir, 'index.m3u8'), 'utf8');
        const objectKey = 'test/' + prefix + '/index.m3u8';
        await query(
          'INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,$3,1)',
          [version.id, JSON.stringify(wrapMediaKey(key, version.id)), playlist],
        );
        await storage.put(
          env.S3_BUCKET_MEDIA,
          'test/' + prefix + '/seg00000.ts',
          await readFile(join(dir, 'seg00000.ts')),
          'video/mp2t',
        );
        await storage.put(
          env.S3_BUCKET_MEDIA,
          objectKey,
          Buffer.from(playlist),
          'application/vnd.apple.mpegurl',
        );
        await query(
          `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec,audio_codec) VALUES($1,'720p-hls','hls',$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            version.id,
            env.S3_BUCKET_MEDIA,
            objectKey,
            source.size_bytes,
            source.duration_ms,
            source.width,
            source.height,
            source.video_codec,
            source.audio_codec,
          ],
        );
        await query(
          'UPDATE episodes SET pending_media_asset_id=$2 WHERE id=$1',
          [ids.episode, asset.id],
        );
        const e = (
          await ok<Episode[]>(
            await call('/admin/api/v1/episodes?dramaId=' + ids.drama),
          )
        )[0];
        assert.ok(e);
        const body = {
          rowVersion: e.rowVersion,
          versionId: version.id,
          checks: [true, true, true, true],
          note: 'integration verification',
        };
        assert.equal(
          (
            await call(
              '/admin/api/v1/episodes/' + ids.episode + '/publish',
              'POST',
              { ...body, checks: [true, false, true, true] },
            )
          ).status,
          400,
        );
        const idempotency = randomUUID();
        await ok(
          await call(
            '/admin/api/v1/episodes/' + ids.episode + '/publish',
            'POST',
            body,
            { idempotency },
          ),
        );
        const preview = await ok<{ url: string; protocol: string }>(
          await call('/admin/api/v1/versions/' + version.id + '/preview'),
        );
        assert.equal(preview.protocol, 'hls');
        previewPath = new URL(preview.url).pathname;
        assert.equal(previewPath.split('/').at(-1), 'index.m3u8');
        const previewResponse = await call(previewPath);
        assert.equal(previewResponse.status, 200);
        assert.match(await previewResponse.text(), /seg00000\.ts/);
        await ok(
          await call(
            '/admin/api/v1/episodes/' + ids.episode + '/publish',
            'POST',
            body,
            { idempotency },
          ),
        );
      },
    );
    await t.test(
      'review totals match the paged queue and only approved due versions go live once',
      async () => {
        const current = (
          await ok<Episode[]>(
            await call('/admin/api/v1/episodes?dramaId=' + ids.drama),
          )
        )[0];
        assert.ok(current?.activeMediaVersionId && current.mediaAssetId);
        const queue = async () =>
          await ok<EpisodeReviewPage>(await call('/admin/api/v1/reviews'));
        const prior = await queue(),
          id = randomUUID();
        try {
          await query(
            `INSERT INTO episodes(id,drama_id,episode_no,title,pending_media_asset_id,scheduled_at) VALUES($1,$2,2,'定时验收',$3,now()+interval '1 hour')`,
            [id, ids.drama, current.mediaAssetId],
          );
          const before = await queue();
          assert.equal(before.total, prior.total + 1);
          assert.equal(
            (await ok<Overview>(await call('/admin/api/v1/overview'))).review,
            before.total,
          );
          // Force the first page to overflow. Historical versions, existing
          // tasks and the pinned deep link must not skew the reported total.
          const extra = Array.from({ length: 51 }, () => randomUUID());
          try {
            await query(
              `INSERT INTO episodes(id,drama_id,episode_no,title,pending_media_asset_id)
              SELECT id,$2,n+2,'分页验收',$3 FROM unnest($1::uuid[]) WITH ORDINALITY AS batch(id,n)`,
              [extra, ids.drama, current.mediaAssetId],
            );
            const url = '/admin/api/v1/reviews?focus=' + id;
            const first = await ok<EpisodeReviewPage>(await call(url));
            assert.equal(first.total, before.total + 51);
            assert.equal(first.items[0]?.id, id);
            assert.equal(first.items.length, 50);
            assert.ok(first.nextCursor);
            const second = await ok<EpisodeReviewPage>(
              await call(url + '&after=' + first.nextCursor),
            );
            assert.equal(second.total, first.total);
            assert.ok(second.items.length > 0);
            assert.ok(
              !second.items.some((item) =>
                first.items.some((entry) => entry.id === item.id),
              ),
            );
          } finally {
            await query('DELETE FROM episodes WHERE id=ANY($1::uuid[])', [
              extra,
            ]);
          }
          const request = {
            versionId: current.activeMediaVersionId,
            rowVersion: '1',
            checks: [true, true, true, true],
            note: 'schedule',
          };
          const path = '/admin/api/v1/episodes/' + id + '/publish',
            idempotency = randomUUID();
          await ok(await call(path, 'POST', request, { idempotency }));
          await ok(await call(path, 'POST', request, { idempotency }));
          assert.equal((await queue()).total, prior.total);
          assert.equal((await publishDueEpisodes(id)).claimed, 0);
          await query(
            "UPDATE episodes SET scheduled_at=now()-interval '1 second' WHERE id=$1",
            [id],
          );
          const results = await Promise.all([
            publishDueEpisodes(id),
            publishDueEpisodes(id),
          ]);
          assert.equal(
            results.reduce((sum, r) => sum + r.published, 0),
            1,
          );
          const [row] = await query<{
            status: string;
            approved_version_id: string | null;
          }>('SELECT status,approved_version_id FROM episodes WHERE id=$1', [
            id,
          ]);
          assert.deepEqual(row, {
            status: 'published',
            approved_version_id: null,
          });
        } finally {
          await query('DELETE FROM episodes WHERE id=$1', [id]);
          await query('DELETE FROM admin_audit_logs WHERE resource_id=$1', [
            id,
          ]);
          await query('DELETE FROM idempotency_records WHERE scope=$1', [
            'episode.publish:' + id,
          ]);
        }
      },
    );
    await t.test(
      'series status can change independently of publication and refreshes the public detail',
      async () => {
        const adminPath = '/admin/api/v1/dramas/' + ids.drama;
        const getDetail = async () =>
          (
            await ok<{ drama: Drama }>(
              await call('/api/v1/dramas/' + ids.drama),
            )
          ).drama;
        const save = (rowVersion: string, seriesStatus: string) =>
          call(adminPath + '/series-status', 'PATCH', {
            rowVersion,
            seriesStatus,
          });

        const detail = await getDetail();
        assert.equal(detail.episodeCount, 1);
        assert.equal(detail.publishedCount, 1);
        assert.equal(detail.seriesStatus, 'ongoing');
        assert.equal((await save(detail.rowVersion, 'published')).status, 400);
        await assert.rejects(
          query('UPDATE dramas SET series_status=$2 WHERE id=$1', [
            ids.drama,
            'published',
          ]),
          { code: '23514' },
        );

        const completed = await ok<Pick<Drama, 'rowVersion' | 'seriesStatus'>>(
          await save(detail.rowVersion, 'completed'),
        );
        assert.equal(completed.seriesStatus, 'completed');
        assert.equal((await getDetail()).seriesStatus, 'completed');
        const search = await ok<Page<Drama>>(
          await call('/api/v1/dramas?q=' + prefix),
        );
        assert.equal(
          search.items.find((item) => item.id === ids.drama)?.seriesStatus,
          'completed',
        );
        assert.equal((await save(detail.rowVersion, 'ongoing')).status, 409);

        await ok(await save(completed.rowVersion, 'ongoing'));
        assert.equal(
          (await ok<Drama>(await call(adminPath))).seriesStatus,
          'ongoing',
        );
        const current = await getDetail();
        assert.equal(current.seriesStatus, 'ongoing');
        assert.equal(current.status, 'published');
      },
    );
    await t.test(
      'episode batches append atomically and editing moves published episodes without changing their identities',
      async () => {
        const endpoint = '/admin/api/v1/dramas/' + ids.drama + '/episodes';
        const list = () =>
          call('/admin/api/v1/episodes?dramaId=' + ids.drama).then((r) =>
            ok<Episode[]>(r),
          );
        const details = () =>
          call('/api/v1/dramas/' + ids.drama).then((r) =>
            ok<{ episodes: Pick<Episode, 'id' | 'title' | 'episodeNo'>[] }>(r),
          );
        assert.equal((await details()).episodes[0]?.title, 'Fixture');
        const batch = (titles: string[], idempotency?: string) =>
          call(
            endpoint + '/batch',
            'POST',
            { titles },
            idempotency ? { idempotency } : {},
          );
        assert.equal((await batch(['Valid', '  '])).status, 400);
        assert.equal((await list()).length, 1);
        const key = randomUUID();
        const [first, retry, parallel] = await Promise.all([
          batch(['Second video', 'Third video'], key),
          batch(['Second video', 'Third video'], key),
          batch(['Another video']),
        ]);
        const created = await ok<{ episodes: CreatedEpisode[] }>(first, 201);
        assert.deepEqual(await ok(retry, 201), created);
        await ok(parallel, 201);
        assert.equal((await batch(['Different'], key)).status, 409);
        const before = await list();
        assert.deepEqual(
          before.map((e) => e.episodeNo),
          [1, 2, 3, 4],
        );
        assert.deepEqual(
          before
            .filter((e) => created.episodes.some((entry) => entry.id === e.id))
            .map((e) => e.title),
          ['Second video', 'Third video'],
        );

        const [published, ...drafts] = before;
        assert.ok(published);
        assert.equal(published.id, ids.episode);
        const matching = {
          episodeNo: published.episodeNo,
          title: 'Ignore attempted rename',
          target: { id: published.id, rowVersion: published.rowVersion },
        };
        const match = (replaceMedia: boolean) =>
          call(endpoint + '/batch', 'POST', {
            entries: [
              {
                ...matching,
                target: {
                  ...matching.target,
                  ...(replaceMedia ? { replaceMedia: true } : {}),
                },
              },
            ],
          });
        assert.equal((await match(false)).status, 409);
        assert.deepEqual(await ok<EpisodeUploadBatch>(await match(true), 201), {
          episodes: [
            {
              id: published.id,
              episodeNo: 1,
              rowVersion: published.rowVersion,
            },
          ],
        });
        assert.deepEqual(await list(), before);
        const reordered = [...drafts, published].map((e) => ({
          id: e.id,
          rowVersion: e.rowVersion,
          title: e.id === published.id ? 'Renamed episode' : e.title,
        }));
        const stale = reordered.map((e) => ({ ...e, rowVersion: '999' }));
        assert.equal(
          (await call(endpoint, 'PATCH', { episodes: stale })).status,
          409,
        );
        assert.equal(
          (await call(endpoint, 'PATCH', { episodes: reordered.slice(1) }))
            .status,
          409,
        );
        assert.deepEqual(await list(), before);
        await ok(await call(endpoint, 'PATCH', { episodes: reordered }));
        const after = await list();
        assert.deepEqual(
          after.map((e) => e.id),
          reordered.map((e) => e.id),
        );
        assert.equal(
          after.at(-1)?.activeMediaVersionId,
          published.activeMediaVersionId,
        );
        assert.equal(after.at(-1)?.title, 'Renamed episode');
        assert.equal(
          (await call(endpoint, 'PATCH', { episodes: reordered })).status,
          409,
        );
        assert.deepEqual(
          (await details()).episodes.map(({ id, title, episodeNo }) => ({
            id,
            title,
            episodeNo,
          })),
          [{ id: ids.episode, title: 'Renamed episode', episodeNo: 4 }],
        );
      },
    );
    await t.test(
      'batch deletion is atomic, preserves identities and compacts remaining episode numbers',
      async () => {
        const dramaPath = '/admin/api/v1/dramas/' + ids.drama;
        const list = () =>
          call('/admin/api/v1/episodes?dramaId=' + ids.drama).then(
            ok<Episode[]>,
          );
        const [first, second, third, published] = await list();
        assert.ok(first && second && third && published);
        await ok(
          await call(dramaPath + '/episodes', 'POST', {
            episodeNo: 9,
            title: 'After gap',
          }),
          201,
        );
        const before = await list();
        const revisions = (...episodes: Episode[]) =>
          episodes.map(({ id, rowVersion }) => ({ id, rowVersion }));
        const remove = (episodes: ReturnType<typeof revisions>, options = {}) =>
          call(dramaPath + '/episodes/batch', 'DELETE', { episodes }, options);
        assert.equal((await remove(revisions(first, first))).status, 400);
        assert.equal(
          (
            await remove([
              ...revisions(first),
              { id: randomUUID(), rowVersion: '1' },
            ])
          ).status,
          409,
        );
        assert.equal(
          (
            await remove([
              ...revisions(first),
              { id: third.id, rowVersion: '999' },
            ])
          ).status,
          409,
        );
        assert.deepEqual(await list(), before);

        const idempotency = randomUUID();
        const selected = revisions(first, third);
        const [deleted, appended] = await Promise.all([
          remove(selected, { idempotency }),
          call(dramaPath + '/episodes/batch', 'POST', {
            titles: ['Concurrent append'],
          }),
        ]);
        assert.deepEqual(await ok<DeletedEpisodeBatch>(deleted), {
          deletedCount: 2,
          dramaOffline: false,
        });
        await ok(appended, 201);
        assert.deepEqual(await ok(await remove(selected, { idempotency })), {
          deletedCount: 2,
          dramaOffline: false,
        });
        assert.equal(
          (await remove(revisions(second), { idempotency })).status,
          409,
        );
        const remaining = await list();
        assert.deepEqual(
          remaining.map((e) => [e.title, e.episodeNo]),
          [
            [second.title, 1],
            [published.title, 2],
            ['After gap', 3],
            ['Concurrent append', 4],
          ],
        );
        assert.equal(remaining[0]?.id, second.id);
        assert.notEqual(remaining[0]?.rowVersion, second.rowVersion);
        assert.equal(remaining[1]?.id, published.id);
        assert.equal(
          remaining[1]?.activeMediaVersionId,
          published.activeMediaVersionId,
        );
        const publicDetail = await ok<{ drama: Drama; episodes: Episode[] }>(
          await call('/api/v1/dramas/' + ids.drama),
        );
        assert.equal(publicDetail.drama.episodeCount, remaining.length);
        assert.deepEqual(
          publicDetail.episodes.map(({ id, episodeNo }) => [id, episodeNo]),
          [[published.id, 2]],
        );
      },
    );
    await t.test(
      'progress ignores old sequence and older sessions; offline state blocks new authorization',
      async (t) => {
        const device = await ok<{ token: string; userId: string }>(
          await call('/api/v1/devices', 'POST', {}),
          201,
        );
        ids.user = device.userId;
        const auth = { token: device.token };
        const a = await ok<Playback & { playbackSessionId: string }>(
          await call('/api/v1/me/playback/' + ids.episode, 'POST', {}, auth),
        );
        assert.deepEqual([a.videoWidth, a.videoHeight], [240, 426]);
        const url = new URL(a.url);
        const lowPath = url.pathname.replace(/index\.m3u8$/, '480p.m3u8');
        assert.equal((await call(lowPath)).status, 404);
        const lowPlaylist =
          '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10000\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg10000.ts\n#EXT-X-ENDLIST';
        await query(
          'UPDATE media_hls SET low_playlist=$2,low_segment_count=1 WHERE media_version_id=$1',
          [a.versionId, lowPlaylist],
        );
        const response = await call(lowPath);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), lowPlaylist);
        const ticket = url.pathname.split('/')[2] ?? '';
        const lowSegment = await authorizeMedia(ticket, 'seg10000.ts');
        assert.equal(lowSegment.versionId, a.versionId);
        await assert.rejects(authorizeMedia(ticket, 'seg10001.ts'), {
          status: 404,
        });

        assert.equal(
          (
            await ok<{ accepted: boolean }>(
              await call(
                '/api/v1/me/progress',
                'PUT',
                {
                  playbackSessionId: a.playbackSessionId,
                  eventSequence: 2,
                  positionMs: 2000,
                },
                auth,
              ),
            )
          ).accepted,
          true,
        );
        assert.equal(
          (
            await ok<{ accepted: boolean }>(
              await call(
                '/api/v1/me/progress',
                'PUT',
                {
                  playbackSessionId: a.playbackSessionId,
                  eventSequence: 1,
                  positionMs: 1000,
                },
                auth,
              ),
            )
          ).accepted,
          false,
        );
        const startedAt = new Date().toISOString();
        const b = await ok<Playback & { playbackSessionId: string }>(
          await call('/api/v1/me/playback/' + ids.episode, 'POST', {}, auth),
        );
        assert.deepEqual(b.qualities, ['720p', '480p']);
        assert.equal((await call(lowPath)).status, 401);

        await t.test(
          'playback events survive a rapid switch and feed the admin report once',
          async () => {
            const start = {
              id: randomUUID(),
              playbackSessionId: a.playbackSessionId,
              eventType: 'start',
              occurredAt: startedAt,
            };
            const end = { ...start, id: randomUUID(), eventType: 'end' };
            const frame = {
              ...start,
              id: randomUUID(),
              eventType: 'first_frame',
              performance: {
                startupMs: 900,
                authorizationMs: 220,
                sourceToFrameMs: 680,
                network: 'cellular',
                quality: '480p',
              },
            };
            const buffered = {
              ...start,
              id: randomUUID(),
              eventType: 'buffer',
              performance: {
                bufferMs: 470,
                network: 'cellular',
                quality: '480p',
              },
            };
            const late = {
              ...start,
              id: randomUUID(),
              occurredAt: new Date(Date.now() + 30000).toISOString(),
            };
            const foreign = { ...start, id: randomUUID() };
            const other = await ok<{ token: string; userId: string }>(
              await call('/api/v1/devices', 'POST', {}),
              201,
            );
            try {
              await ok(
                await call('/api/v1/me/events', 'POST', [foreign], {
                  token: other.token,
                }),
              );
              await ok(
                await call(
                  '/api/v1/me/events',
                  'POST',
                  [start, end, late, frame, buffered],
                  auth,
                ),
              );
              await ok(
                await call(
                  '/api/v1/me/events',
                  'POST',
                  [start, { ...start, id: randomUUID() }],
                  auth,
                ),
              );
              const records = await query<{ id: string; event_type: string }>(
                'SELECT id,event_type FROM playback_events WHERE drama_id=$1',
                [ids.drama],
              );
              assert.deepEqual(
                records.map((event) => event.event_type).sort(),
                ['buffer', 'end', 'first_frame', 'start', 'start'],
              );
              assert.equal(
                records.some(
                  (event) => event.id === late.id || event.id === foreign.id,
                ),
                false,
              );
              const report = await ok<Analytics>(
                await call('/admin/api/v1/analytics?days=7'),
              );
              assert.equal(report.trend.length, 7);
              assert.equal(
                report.trend.reduce((sum, day) => sum + day.plays, 0),
                report.plays,
              );
              assert.ok(report.completions >= 1);
              const mobile = report.playbackPerformance?.find(
                (row) => row.network === 'cellular' && row.quality === '480p',
              );
              assert.ok(
                mobile &&
                  mobile.started >= 1 &&
                  mobile.bufferMs >= 470 &&
                  mobile.startupP95Ms !== null &&
                  mobile.sourceToFrameP95Ms !== null,
              );
              assert.deepEqual(
                report.ranking.find((drama) => drama.id === ids.drama),
                {
                  id: ids.drama,
                  title: prefix,
                  plays: 1,
                  viewers: 1,
                },
              );
            } finally {
              await query('DELETE FROM users WHERE id=$1', [other.userId]);
            }
          },
        );
        await t.test(
          'daily playback performance isolates Beijing days by event time',
          async () => {
            const endpoint = '/admin/api/v1/analytics/playback-performance';
            assert.equal(
              (await call(endpoint, 'GET', undefined, { cookie: '' })).status,
              401,
            );
            assert.equal(
              (await call(endpoint + '?date=2020-02-30')).status,
              400,
            );
            assert.equal(
              (await call(endpoint + '?date=0000-01-01')).status,
              400,
            );
            const [beijing] = await query<{ date: string }>(
              "SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date",
            );
            assert.equal(
              (await ok<DailyPlaybackPerformance>(await call(endpoint))).date,
              beijing?.date,
            );

            const group = { network: 'cellular', quality: '480p' };
            const events = [
              {
                kind: 'first_frame',
                at: '2020-05-19T15:59:59.999Z',
                performance: { ...group, startupMs: 8000 },
              },
              {
                kind: 'first_frame',
                at: '2020-05-19T16:00:00Z',
                performance: {
                  ...group,
                  startupMs: 900,
                  authorizationMs: 220,
                  sourceToFrameMs: 680,
                },
              },
              {
                kind: 'buffer',
                at: '2020-05-20T15:59:59.999Z',
                performance: { ...group, bufferMs: 470 },
              },
              { kind: 'error', at: '2020-05-20T16:00:00Z', performance: group },
            ].map((event) => ({ ...event, id: randomUUID() }));
            try {
              await query(
                `INSERT INTO playback_events(id,playback_session_id,drama_id,episode_id,event_type,occurred_at,received_at,performance)
               SELECT event.id,$2,$3,$4,event.kind,event.at,'2020-05-21T01:00:00Z',event.performance
               FROM jsonb_to_recordset($1::jsonb) AS event(id uuid,kind text,at timestamptz,performance jsonb)`,
                [
                  JSON.stringify(events),
                  b.playbackSessionId,
                  ids.drama,
                  ids.episode,
                ],
              );
              const selectDay = async (date: string) =>
                ok<DailyPlaybackPerformance>(
                  await call(endpoint + '?date=' + date),
                );
              assert.deepEqual(await selectDay('2020-05-20'), {
                date: '2020-05-20',
                rows: [
                  {
                    ...group,
                    started: 1,
                    failed: 0,
                    startupP50Ms: 900,
                    startupP95Ms: 900,
                    authorizationP95Ms: 220,
                    sourceToFrameP95Ms: 680,
                    bufferEvents: 1,
                    bufferMs: 470,
                  },
                ],
              });
              assert.equal(
                (await selectDay('2020-05-19')).rows[0]?.startupP95Ms,
                8000,
              );
              const next = await selectDay('2020-05-21');
              assert.equal(next.rows[0]?.failed, 1);
              assert.equal(next.rows[0]?.started, 0);
              assert.deepEqual(await selectDay('2020-05-22'), {
                date: '2020-05-22',
                rows: [],
              });
            } finally {
              await query(
                'DELETE FROM playback_events WHERE id=ANY($1::uuid[])',
                [events.map((event) => event.id)],
              );
            }
          },
        );
        await ok(
          await call(
            '/api/v1/me/progress',
            'PUT',
            {
              playbackSessionId: b.playbackSessionId,
              eventSequence: 1,
              positionMs: 3000,
            },
            auth,
          ),
        );
        assert.equal(
          (
            await ok<{ accepted: boolean }>(
              await call(
                '/api/v1/me/progress',
                'PUT',
                {
                  playbackSessionId: a.playbackSessionId,
                  eventSequence: 3,
                  positionMs: 4000,
                },
                auth,
              ),
            )
          ).accepted,
          false,
        );
        assert.equal(a.protocol, 'hls');
        assert.equal(new URL(b.url).pathname.split('/').at(-1), 'index.m3u8');
        assert.ok(!b.url.includes('media/') || !b.url.includes('X-Amz'));
        assert.equal((await call(new URL(a.url).pathname)).status, 401);
        const manifest = await call(new URL(b.url).pathname);
        assert.equal(manifest.status, 200);
        assert.match(await manifest.text(), /^#EXTM3U/);
        const sub = await call(new URL('master.m3u8', b.url).pathname);
        assert.match(await sub.text(), /index\.m3u8/);
        const text = await (await call(new URL(b.url).pathname)).text();
        assert.ok(!text.includes('test/' + prefix));
        assert.ok(!text.includes('http'));
        const keyResponse = await call(new URL('key', b.url).pathname);
        assert.equal(keyResponse.status, 200);
        assert.equal((await keyResponse.arrayBuffer()).byteLength, 16);
        const d = await ok<Drama>(
          await call('/admin/api/v1/dramas/' + ids.drama),
        );
        await ok(
          await call('/admin/api/v1/dramas/' + ids.drama + '/offline', 'POST', {
            rowVersion: d.rowVersion,
          }),
        );
        assert.equal(
          (await call('/api/v1/me/playback/' + ids.episode, 'POST', {}, auth))
            .status,
          404,
        );
        assert.equal((await call(new URL(b.url).pathname)).status, 401);
        assert.equal((await call('/api/v1/dramas/' + ids.drama)).status, 404);
        const offline = await ok<Drama>(
          await call('/admin/api/v1/dramas/' + ids.drama),
        );
        assert.equal(offline.status, 'offline');
        assert.equal(
          (
            await call(
              '/admin/api/v1/dramas/' + ids.drama + '/restore',
              'POST',
              {
                rowVersion: d.rowVersion,
              },
            )
          ).status,
          409,
        );
        await ok(
          await call('/admin/api/v1/dramas/' + ids.drama + '/restore', 'POST', {
            rowVersion: offline.rowVersion,
          }),
        );
        assert.equal((await call(new URL(b.url).pathname)).status, 401);
        const restored = await ok<Playback>(
          await call('/api/v1/me/playback/' + ids.episode, 'POST', {}, auth),
        );
        assert.equal((await call(new URL(restored.url).pathname)).status, 200);
      },
    );
    await t.test(
      'deleting the last published episode requires publish permission and takes the drama offline',
      async () => {
        const dramaId = randomUUID();
        const episodeId = randomUUID();
        const adminPath = '/admin/api/v1/dramas/' + dramaId;
        const publicPath = '/api/v1/dramas/' + dramaId;
        const username = 'editor_' + randomUUID().slice(0, 16);
        const password = randomUUID();
        const editor = await ok<{ id: string }>(
          await call('/admin/api/v1/operators', 'POST', {
            username,
            password,
            permissions: ['content:write'],
          }),
          201,
        );
        try {
          await query(
            `INSERT INTO dramas(id,title,status,published_at,cover_asset_id)
          SELECT $1,'Delete fixture','published',now(),cover_asset_id FROM dramas WHERE id=$2`,
            [dramaId, ids.drama],
          );
          await query(
            `INSERT INTO episodes(id,drama_id,episode_no,title,status,published_at,media_asset_id,active_media_version_id)
          SELECT $1,$2,3,'Final episode','published',now(),media_asset_id,active_media_version_id FROM episodes WHERE id=$3`,
            [episodeId, dramaId, ids.episode],
          );
          const body = { episodes: [{ id: episodeId, rowVersion: '1' }] };
          const editorSession = await login(username, password);
          await ok(await call(publicPath));
          assert.equal(
            (
              await call(
                adminPath + '/episodes/batch',
                'DELETE',
                body,
                editorSession,
              )
            ).status,
            403,
          );
          const guest = await ok<{ token: string; userId: string }>(
            await call('/api/v1/devices', 'POST', {}),
            201,
          );
          try {
            const auth = { token: guest.token };
            const playback = await ok<Playback>(
              await call('/api/v1/me/playback/' + episodeId, 'POST', {}, auth),
            );
            assert.deepEqual(
              await ok(
                await call(adminPath + '/episodes/batch', 'DELETE', body),
              ),
              { deletedCount: 1, dramaOffline: true },
            );
            assert.deepEqual(
              await ok(await call('/admin/api/v1/episodes?dramaId=' + dramaId)),
              [],
            );
            assert.equal((await call(publicPath)).status, 404);
            assert.equal(
              (await call('/api/v1/me/playback/' + episodeId, 'POST', {}, auth))
                .status,
              404,
            );
            assert.equal(
              (await call(new URL(playback.url).pathname)).status,
              401,
            );
            const [archived] = await query<{
              status: string;
              version: string | null;
            }>(
              'SELECT status,active_media_version_id AS version FROM episodes WHERE id=$1 AND deleted_at IS NOT NULL',
              [episodeId],
            );
            assert.equal(archived?.status, 'offline');
            assert.ok(archived.version);
            await ok(
              await call(adminPath + '/episodes/batch', 'POST', {
                titles: ['New draft'],
              }),
              201,
            );
            const [draft] = await ok<Episode[]>(
              await call('/admin/api/v1/episodes?dramaId=' + dramaId),
            );
            assert.equal(draft?.episodeNo, 1);
          } finally {
            await query('DELETE FROM users WHERE id=$1', [guest.userId]);
          }
        } finally {
          await query(
            'DELETE FROM admin_audit_logs WHERE admin_user_id=$1 OR resource_id=ANY($2::text[])',
            [editor.id, [editor.id, dramaId]],
          );
          await query('DELETE FROM admin_users WHERE id=$1', [editor.id]);
          await query('DELETE FROM episodes WHERE drama_id=$1', [dramaId]);
          await query('DELETE FROM dramas WHERE id=$1', [dramaId]);
        }
      },
    );
    await t.test(
      'returns only the exact candidate or active version and automatically hides an empty drama',
      async () => {
        const episodes = () =>
          call('/admin/api/v1/episodes?dramaId=' + ids.drama).then(
            ok<Episode[]>,
          );
        const active = (await episodes()).find(({ id }) => id === ids.episode);
        assert.ok(active?.activeMediaVersionId && active.mediaAssetId);
        const activeId = active.activeMediaVersionId;
        const path = '/admin/api/v1/episodes/' + active.id;
        const guest = await ok<{ token: string; userId: string }>(
          await call('/api/v1/devices', 'POST', {}),
          201,
        );
        const auth = { token: guest.token };
        async function readyVersion(assetId: string, versionNo: number) {
          const id = randomUUID();
          const objectKey = 'test/' + prefix + '/' + id + '/index.m3u8';
          const [manifest] = await query<{ playlist: string }>(
            'SELECT playlist FROM media_hls WHERE media_version_id=$1',
            [activeId],
          );
          assert.ok(manifest);
          await query(
            `INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status)
             VALUES($1,$2,$3,'test','ready')`,
            [id, assetId, versionNo],
          );
          await query(
            'INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,$3,1)',
            [
              id,
              JSON.stringify(wrapMediaKey(randomBytes(16), id)),
              manifest.playlist,
            ],
          );
          await query(
            `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec)
             SELECT $1,profile,format,bucket,$3,size_bytes,duration_ms,width,height,video_codec
             FROM media_outputs WHERE media_version_id=$2 AND format='hls'`,
            [id, activeId, objectKey],
          );
          await storage.put(
            env.S3_BUCKET_MEDIA,
            objectKey,
            Buffer.from(manifest.playlist),
            'application/vnd.apple.mpegurl',
          );
          return id;
        }
        try {
          const playback = await ok<Playback>(
            await call('/api/v1/me/playback/' + active.id, 'POST', {}, auth),
          );
          const versionId = await readyVersion(active.mediaAssetId, 2);
          const candidatePreview = await ok<{ url: string }>(
            await call('/admin/api/v1/versions/' + versionId + '/preview'),
          );
          assert.equal(
            (await call(new URL(candidatePreview.url).pathname)).status,
            200,
          );
          const body = {
            rowVersion: active.rowVersion,
            versionId,
            reason: '字幕需要重做',
          };
          assert.equal(
            (await call(path + '/return', 'POST', { ...body, reason: ' ' }))
              .status,
            400,
          );
          assert.equal(
            (
              await call(path + '/return', 'POST', {
                ...body,
                versionId: randomUUID(),
              })
            ).status,
            409,
          );
          const idempotency = randomUUID();
          const result = { id: active.id, dramaOffline: false };
          assert.deepEqual(
            await ok(
              await call(path + '/return', 'POST', body, { idempotency }),
            ),
            result,
          );
          assert.deepEqual(
            await ok(
              await call(path + '/return', 'POST', body, { idempotency }),
            ),
            result,
          );
          assert.equal(
            (await call(new URL(playback.url).pathname)).status,
            200,
          );
          assert.equal(
            (await call(new URL(candidatePreview.url).pathname)).status,
            401,
          );
          const returned = (await episodes()).find(
            ({ id }) => id === active.id,
          );
          assert.equal(returned?.versionStatus, 'revoked');
          assert.equal(returned.rejectionReason, body.reason);
          assert.equal(returned.activeMediaVersionId, activeId);
          assert.equal(returned.status, 'published');
          const publishRejected = await call(path + '/publish', 'POST', {
            rowVersion: returned.rowVersion,
            versionId,
            checks: [true, true, true, true],
            note: '',
          });
          assert.equal(publishRejected.status, 409);
          assert.equal(
            (await publishRejected.json()).error.code,
            'MEDIA_NOT_READY',
          );

          assert.equal(
            (
              await call(path + '/return', 'POST', {
                ...body,
                versionId: activeId,
              })
            ).status,
            409,
          );
          assert.deepEqual(
            await ok(
              await call(path + '/return', 'POST', {
                rowVersion: returned.rowVersion,
                versionId: activeId,
                reason: '画面需要重做',
              }),
            ),
            { id: active.id, dramaOffline: true },
          );
          assert.equal(
            (await call(new URL(playback.url).pathname)).status,
            401,
          );
          assert.equal((await call('/api/v1/dramas/' + ids.drama)).status, 404);
          const drama = await ok<Drama>(
            await call('/admin/api/v1/dramas/' + ids.drama),
          );
          assert.equal(drama.status, 'offline');
          assert.equal(
            (
              await call(
                '/admin/api/v1/dramas/' + ids.drama + '/restore',
                'POST',
                {
                  rowVersion: drama.rowVersion,
                },
              )
            ).status,
            409,
          );
          const audit = await query<{ reason: string }>(
            `SELECT changes->>'reason' AS reason FROM admin_audit_logs
           WHERE resource_id=$1 AND action='episode.return' ORDER BY created_at`,
            [active.id],
          );
          assert.deepEqual(
            audit.map(({ reason }) => reason),
            [body.reason, '画面需要重做'],
          );

          const [replacementUpload] = await query<{ id: string }>(
            `INSERT INTO upload_sessions(kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at)
             VALUES('video',$1,$2,1,1,'verified',$3,now()+interval '1 hour') RETURNING id`,
            [
              env.S3_BUCKET_ORIGINALS,
              'test/' + prefix + '/replacement-original',
              prefix,
            ],
          );
          assert.ok(replacementUpload);
          ids.uploads.push(replacementUpload.id);
          const [replacementAsset] = await query<{ id: string }>(
            'INSERT INTO media_assets(upload_session_id) VALUES($1) RETURNING id',
            [replacementUpload.id],
          );
          assert.ok(replacementAsset);
          const replacementId = await readyVersion(replacementAsset.id, 1);
          await query(
            'UPDATE episodes SET pending_media_asset_id=$2,row_version=row_version+1 WHERE id=$1',
            [active.id, replacementAsset.id],
          );
          const replacement = (await episodes()).find(
            ({ id }) => id === active.id,
          );
          assert.ok(replacement);
          await ok(
            await call(path + '/publish', 'POST', {
              rowVersion: replacement.rowVersion,
              versionId: replacementId,
              checks: [true, true, true, true],
              note: '',
            }),
          );
          const stillOffline = await ok<Drama>(
            await call('/admin/api/v1/dramas/' + ids.drama),
          );
          assert.equal(stillOffline.status, 'offline');
          assert.equal(
            (await call('/api/v1/me/playback/' + active.id, 'POST', {}, auth))
              .status,
            404,
          );
          await ok(
            await call(
              '/admin/api/v1/dramas/' + ids.drama + '/restore',
              'POST',
              {
                rowVersion: stillOffline.rowVersion,
              },
            ),
          );
          const replay = await ok<Playback>(
            await call('/api/v1/me/playback/' + active.id, 'POST', {}, auth),
          );
          assert.equal(replay.versionId, replacementId);
          assert.equal(
            (await call(new URL(playback.url).pathname)).status,
            401,
          );
        } finally {
          await query('DELETE FROM users WHERE id=$1', [guest.userId]);
        }
      },
    );
    await t.test('logout removes the server session', async () => {
      await ok(await call('/admin/api/v1/auth/logout', 'POST'));
      assert.ok(previewPath);
      assert.equal((await call(previewPath)).status, 401);
      assert.equal((await call('/admin/api/v1/session')).status, 401);
    });
  } finally {
    // Delete only fixture records created by this test run, respecting foreign keys.
    const objects = await query<{ bucket: string; object_key: string }>(
      `SELECT bucket,object_key FROM upload_sessions WHERE id=ANY($1::uuid[]) UNION SELECT bucket,object_key FROM operation_assets WHERE upload_session_id=ANY($1::uuid[]) UNION SELECT bucket,object_key || $2 FROM operation_assets WHERE upload_session_id=ANY($1::uuid[]) UNION SELECT o.bucket,o.object_key FROM media_outputs o JOIN media_versions v ON v.id=o.media_version_id JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[])`,
      [ids.uploads, displayImageKey('')],
    );
    for (const o of objects) await storage.remove(o.bucket, o.object_key);

    if (ids.user) await query('DELETE FROM users WHERE id=$1', [ids.user]);
    if (ids.drama) {
      await query('DELETE FROM playback_events WHERE drama_id=$1', [ids.drama]);
      await query('DELETE FROM episodes WHERE drama_id=$1', [ids.drama]);
      await query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
    }
    if (ids.category)
      await transaction(async (db) => {
        if (ids.categorizedDrama)
          await db.query('DELETE FROM dramas WHERE id=$1', [
            ids.categorizedDrama,
          ]);
        await db.query('DELETE FROM categories WHERE id=$1', [ids.category]);
        await changed(db, 'categories', 'default');
      });
    await storage.remove(
      env.S3_BUCKET_MEDIA,
      'test/' + prefix + '/seg00000.ts',
    );
    await query(
      `DELETE FROM media_preview_sessions WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[]))`,
      [ids.uploads],
    );
    await query(
      `DELETE FROM media_hls WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[]))`,
      [ids.uploads],
    );
    await query(
      `DELETE FROM media_outputs WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[]))`,
      [ids.uploads],
    );
    await query(
      `DELETE FROM media_versions WHERE media_asset_id IN(SELECT id FROM media_assets WHERE upload_session_id=ANY($1::uuid[]))`,
      [ids.uploads],
    );
    await query(
      'DELETE FROM media_assets WHERE upload_session_id=ANY($1::uuid[])',
      [ids.uploads],
    );
    await query(
      'DELETE FROM operation_assets WHERE upload_session_id=ANY($1::uuid[])',
      [ids.uploads],
    );
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      ids.uploads,
    ]);
    if (ids.operator) {
      await query(
        'DELETE FROM admin_audit_logs WHERE admin_user_id=$1 OR resource_id=$1::text',
        [ids.operator],
      );
      await query('DELETE FROM admin_users WHERE id=$1', [ids.operator]);
    }
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=ANY($1::text[])',
      [
        [
          ids.drama,
          ids.episode,
          ids.category,
          ids.categorizedDrama,
          ...ids.uploads,
        ],
      ],
    );
    await rm(dir, { recursive: true, force: true });
    await closeRuntime();
    await pool.end();
  }
});

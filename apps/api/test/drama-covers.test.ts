import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { query, pool } from '@shortvideo/database';
import {
  connectRuntime,
  closeRuntime,
  digest,
  env,
  redis,
  key as cacheKey,
} from '@shortvideo/runtime';
import type { DramaCoverUpdate } from '@shortvideo/contracts';
import type { DramaCoverSet } from '@shortvideo/contracts/cover-profiles';
import { saveDramaCovers } from '../src/services/drama-covers';
import { createApp } from '../src/app';
import * as content from '../src/repositories/content';
import * as ranks from '../src/repositories/hulahoop';
import {
  signBanner,
  signDrama,
  signDramaEditor,
} from '../src/services/content';
import { requireRow } from '../src/errors';

test('cover sets are atomic, versioned, idempotent and scoped to the active creator and drama', async (t) => {
  await connectRuntime();
  const app = createApp();
  const owner = randomUUID(),
    other = randomUUID(),
    drama = randomUUID(),
    sibling = randomUUID();
  const token = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const actor = { id: owner, role: 'creator' } as const;
  const assetIds: string[] = [],
    uploadIds: string[] = [];
  const keys: string[] = [];
  const banner = randomUUID(),
    operator = randomUUID(),
    adminToken = randomUUID().replaceAll('-', '').repeat(2),
    csrf = randomUUID();
  const oldGateway = process.env.MEDIA_PUBLIC_BASE_URL,
    oldSecret = process.env.GATEWAY_AUTH_SECRET;
  async function asset(
    width: number,
    height: number,
    creator = owner,
    dramaId = drama,
  ) {
    const id = randomUUID(),
      upload = randomUUID();
    await query(
      `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at,creator_drama_id)
      VALUES($1,'image',$2,$3,10,10,'verified',$4,now()+interval '1 hour',$5)`,
      [
        upload,
        env.S3_BUCKET_MEDIA,
        'covers-test/' + id,
        'creator:' + creator,
        dramaId,
      ],
    );
    uploadIds.push(upload);
    await query(
      `INSERT INTO operation_assets(id,upload_session_id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name)
      VALUES($1,$2,'upload',$3,$4,'image/jpeg',10,$5,$6,$7,'cover-test')`,
      [
        id,
        upload,
        env.S3_BUCKET_MEDIA,
        'covers-test/' + id,
        width,
        height,
        'creator:' + creator,
      ],
    );
    assetIds.push(id);
    return id;
  }
  async function body(rowVersion = '1'): Promise<DramaCoverSet> {
    const posterAssetId = await asset(1080, 1440);
    return {
      rowVersion,
      sourceAssetId: await asset(2400, 2400),
      posterAssetId,
      rankingAssetId: posterAssetId,
      featuredAssetId: await asset(1440, 1080),
    };
  }
  function call(input: DramaCoverUpdate, key = randomUUID()) {
    keys.push(key);
    return app.request('/api/v1/creator/studio/dramas/' + drama + '/covers', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(input),
    });
  }
  function preview(slot: string) {
    return app.request(
      '/api/v1/creator/studio/dramas/' + drama + '/covers/' + slot,
      {
        headers: { authorization: 'Bearer ' + token },
      },
    );
  }
  async function snapshot() {
    return requireRow(
      (
        await query(
          `SELECT cover_asset_id,cover_source_asset_id,ranking_cover_asset_id,featured_cover_asset_id,row_version::text FROM dramas WHERE id=$1`,
          [drama],
        )
      )[0],
    );
  }
  try {
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://gateway.example.test';
    process.env.GATEWAY_AUTH_SECRET = 'c'.repeat(64);
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true),($2,'registered',true)",
      [owner, other],
    );
    await query(
      `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
      VALUES($1,$2,$3,'covers-test',now()+interval '1 hour',now()+interval '1 hour')`,
      [owner, digest(token), digest(randomUUID())],
    );
    await query(
      "INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES($1,'cover-test',$3,now()),($2,'cover-sibling',$3,now())",
      [drama, sibling, owner],
    );
    await query(
      "INSERT INTO admin_users(id,username,password_hash) VALUES($1,$2,'$argon2id$test-session-only')",
      [operator, 'covers-' + operator],
    );
    await redis.set(
      cacheKey('session:' + digest(adminToken)),
      JSON.stringify({
        actorId: operator,
        role: 'operator',
        version: '1',
        csrfToken: csrf,
        expiresAt: Date.now() + 60_000,
      }),
      'EX',
      60,
    );
    const input = await body();
    const adminCall = (path: string, data: object, method = 'POST') =>
      app.request('/admin/api/v1' + path, {
        method,
        headers: {
          cookie: 'yk_admin=' + adminToken,
          origin: env.ADMIN_ORIGIN,
          'x-csrf-token': csrf,
          'idempotency-key': randomUUID(),
          'content-type': 'application/json',
        },
        body: JSON.stringify(data),
      });
    for (const permission of ['content:write', 'asset:write']) {
      await query('DELETE FROM admin_user_permissions WHERE admin_user_id=$1', [
        operator,
      ]);
      await query(
        'INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,$2)',
        [operator, permission],
      );
      assert.equal(
        (await adminCall('/dramas/' + drama + '/covers', input)).status,
        403,
      );
    }
    await query(
      "INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,'content:write')",
      [operator],
    );
    const initial = await snapshot();
    const foreign = await asset(1080, 1440, other);
    assert.equal(
      (await call({ ...input, rankingAssetId: foreign })).status,
      400,
    );
    const wrongDrama = await asset(1440, 1080, owner, sibling);
    assert.equal(
      (await call({ ...input, featuredAssetId: wrongDrama })).status,
      400,
    );
    for (const invalid of [
      { posterAssetId: await asset(1080, 1620) },
      { rankingAssetId: await asset(1080, 1350) },
      { featuredAssetId: await asset(1440, 1200) },
      { featuredAssetId: await asset(800, 600) },
    ]) {
      const rejected = await call({ ...input, ...invalid });
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).error.code, 'INVALID_COVER_SIZE');
    }
    await query("UPDATE operation_assets SET status='archived' WHERE id=$1", [
      input.featuredAssetId,
    ]);
    assert.equal((await call(input)).status, 400);
    await query("UPDATE operation_assets SET status='ready' WHERE id=$1", [
      input.featuredAssetId,
    ]);
    assert.equal(
      (await call({ ...input, rankingAssetId: input.sourceAssetId })).status,
      400,
    );
    assert.deepEqual(await snapshot(), initial);
    const key = randomUUID();
    const [first, replay] = await Promise.all([
      call(input, key),
      call(input, key),
    ]);
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal(replay.status, 200);
    assert.deepEqual(await first.json(), await replay.json());
    const committed = await snapshot();
    assert.equal(committed.row_version, '2');
    for (const [slot, asset] of [
      ['poster', input.posterAssetId],
      ['ranking', input.rankingAssetId],
      ['featured', input.featuredAssetId],
      ['source', input.sourceAssetId],
    ] as const) {
      const response = await preview(slot);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const data = (await response.json()) as { url: string };
      assert.deepEqual(Object.keys(data), ['url']);
      assert.ok(
        data.url.startsWith(
          'https://gateway.example.test/assets/' + asset + '/',
        ),
      );
    }
    assert.equal((await preview('cp')).status, 404);
    assert.equal((await preview('arbitrary')).status, 400);
    assert.equal(committed.cover_asset_id, input.posterAssetId);
    assert.equal(committed.ranking_cover_asset_id, input.posterAssetId);
    assert.equal((await call(input)).status, 409);
    assert.equal(
      (await call({ ...input, sourceAssetId: foreign }, key)).status,
      409,
    );
    await query('UPDATE dramas SET creator_user_id=$2 WHERE id=$1', [
      drama,
      other,
    ]);
    assert.equal((await preview('poster')).status, 404);
    assert.equal((await call(input, key)).status, 404);
    await query('UPDATE dramas SET creator_user_id=$2 WHERE id=$1', [
      drama,
      owner,
    ]);
    await query('UPDATE users SET creator_enabled=false WHERE id=$1', [owner]);
    assert.equal((await preview('poster')).status, 403);
    assert.equal((await call(input, key)).status, 403);
    await query('UPDATE users SET creator_enabled=true WHERE id=$1', [owner]);
    const next = {
      ...(await body('2')),
      rankingAssetId: await asset(1080, 1440),
    };
    keys.push(randomUUID());
    // An exception after all references are written must roll back the set and idempotency record.
    const invalidActor = { id: randomUUID(), role: 'creator' } as const;
    await assert.rejects(
      saveDramaCovers(invalidActor, randomUUID(), drama, randomUUID(), next),
      { status: 403 },
    );
    await assert.rejects(
      saveDramaCovers(
        {
          id: randomUUID(),
          username: 'missing',
          role: 'operator',
          permissions: ['content:write', 'asset:write'],
        },
        randomUUID(),
        drama,
        randomUUID(),
        next,
      ),
      { code: '23503' },
    );
    assert.deepEqual(await snapshot(), committed);
    const saved = await saveDramaCovers(
      {
        id: 'system',
        username: 'system',
        role: 'system_admin',
        permissions: ['content:write', 'asset:write'],
      },
      randomUUID(),
      drama,
      keys.at(-1) ?? randomUUID(),
      next,
    );
    assert.equal(saved.rowVersion, '3');
    const row = requireRow(await content.adminDramaById(drama));
    const editor = await signDramaEditor(row);
    for (const [field, id] of [
      ['coverUrl', next.posterAssetId],
      ['rankingCoverUrl', next.rankingAssetId],
      ['featuredCoverUrl', next.featuredAssetId],
      ['coverSourceUrl', next.sourceAssetId],
    ] as const)
      assert.ok(editor[field]?.includes(id));
    assert.doesNotMatch(
      JSON.stringify(editor),
      /covers-test|Bucket|objectKey|featuredCover":/,
    );
    for (const id of [
      next.sourceAssetId,
      next.posterAssetId,
      next.rankingAssetId,
      next.featuredAssetId,
    ]) {
      assert.equal(
        (await adminCall('/assets/' + id + '/archive', { rowVersion: '1' }))
          .status,
        409,
      );
    }
    await query(
      "UPDATE dramas SET status='published' ,published_at=now(),cp_name='cover-cp' WHERE id=$1",
      [drama],
    );
    await query(
      "INSERT INTO banners(id,placement,title,image_asset_id,target_type,target_drama_id) VALUES($1,'home','cover-banner',$2,'drama',$3)",
      [banner, input.posterAssetId, drama],
    );
    const b = requireRow(
      (await content.banners()).find((item) => item.id === banner),
    );
    assert.ok(
      (await signBanner(b, true)).imageUrl?.includes(next.featuredAssetId),
    );
    assert.ok((await signBanner(b)).imageUrl?.includes(input.posterAssetId));
    for (const kind of ['new', 'popular', 'cp'] as const)
      assert.equal(
        requireRow((await ranks.ranking(kind)).find((r) => r.id === drama))
          .assetId,
        next.rankingAssetId,
      );
    await query('UPDATE dramas SET cp_cover_asset_id=$2 WHERE id=$1', [
      drama,
      input.rankingAssetId,
    ]);
    assert.equal(
      requireRow((await ranks.ranking('cp')).find((r) => r.id === drama))
        .assetId,
      input.rankingAssetId,
    );
    await query(
      'UPDATE dramas SET ranking_cover_asset_id=NULL,featured_cover_asset_id=NULL,cp_cover_asset_id=NULL WHERE id=$1',
      [drama],
    );
    assert.equal(
      requireRow((await ranks.ranking('new')).find((r) => r.id === drama))
        .assetId,
      next.posterAssetId,
    );
    const legacy = requireRow(await content.adminDramaById(drama));
    assert.equal((await signDrama(legacy, true)).featuredCoverUrl, null);
    assert.ok(
      (
        await signBanner(
          requireRow(
            (await content.banners()).find((item) => item.id === banner),
          ),
          true,
        )
      ).imageUrl?.includes(input.posterAssetId),
    );
    // FK protection covers retained originals as well as the derived images.
    await assert.rejects(
      query('DELETE FROM operation_assets WHERE id=$1', [next.sourceAssetId]),
      { code: '23503' },
    );
    // Metadata updates must not be a way around either portrait check.
    const edit = (coverAssetId: string, cpCoverAssetId: string | null = null) =>
      app.request('/api/v1/creator/studio/dramas/' + drama, {
        method: 'PATCH',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: 'cover-test',
          categoryId: null,
          summary: '',
          rowVersion: '3',
          coverAssetId,
          cpName: 'cover-cp',
          cpCoverAssetId,
        }),
      });
    assert.equal((await edit(next.featuredAssetId)).status, 400);
    assert.equal(
      (await edit(next.posterAssetId, next.featuredAssetId)).status,
      400,
    );
    await query('UPDATE dramas SET ranking_cover_asset_id=$2 WHERE id=$1', [
      drama,
      next.rankingAssetId,
    ]);
    const replacement = await asset(600, 800);
    assert.equal((await edit(replacement)).status, 200);
    assert.equal(
      requireRow((await ranks.ranking('new')).find((r) => r.id === drama))
        .assetId,
      replacement,
    );

    const onlyPoster = {
      rowVersion: '4',
      sourceAssetId: await asset(1440, 1080),
      posterAssetId: input.posterAssetId,
      rankingAssetId: input.posterAssetId,
    };
    const landscape = await asset(1440, 1080, other);
    await t.test(
      'portrait works without a featured cover; invalid or foreign landscape requests cannot change it',
      async () => {
        assert.equal((await snapshot()).cover_source_asset_id, null);
        assert.equal((await call(onlyPoster)).status, 200);
        const after = await snapshot();
        assert.deepEqual(after, {
          cover_asset_id: onlyPoster.posterAssetId,
          cover_source_asset_id: onlyPoster.sourceAssetId,
          ranking_cover_asset_id: onlyPoster.posterAssetId,
          featured_cover_asset_id: null,
          row_version: '5',
        });
        for (const featuredAssetId of [
          landscape,
          wrongDrama,
          onlyPoster.posterAssetId,
          onlyPoster.sourceAssetId,
        ]) {
          assert.equal(
            (await call({ rowVersion: '5', featuredAssetId })).status,
            400,
          );
        }
        assert.deepEqual(await snapshot(), after);
      },
    );
    await t.test(
      'only new enabled carousel placements require effective 4:3 art, not drafts or existing live placements',
      async () => {
        await query(
          "INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,'banner:write')",
          [operator],
        );
        const save = (
          rowVersion: string,
          imageAssetId: string,
          status = 'enabled',
        ) =>
          adminCall(
            '/banners/' + banner,
            {
              rowVersion,
              title: 'test',
              imageAssetId,
              targetDramaId: drama,
              placement: 'home',
              sortOrder: 0,
              startsAt: null,
              endsAt: null,
              status,
            },
            'PATCH',
          );
        const portrait = input.posterAssetId;
        assert.equal((await save('1', portrait, 'draft')).status, 200);
        const missing = await save('2', portrait);
        assert.equal(missing.status, 400);
        assert.equal(
          (await missing.json()).error.code,
          'FEATURED_COVER_REQUIRED',
        );
        await query("UPDATE banners SET status='enabled' WHERE id=$1", [
          banner,
        ]);
        assert.equal((await save('2', portrait)).status, 200);
        assert.equal((await save('3', next.posterAssetId)).status, 400);
        assert.equal((await save('3', landscape)).status, 200);
      },
    );
    await t.test(
      'operator landscape and creator portrait replacements keep each other and reject stale saves',
      async () => {
        const before = await snapshot();
        const setFeatured = { rowVersion: '5', featuredAssetId: landscape };
        assert.equal(
          (await adminCall('/dramas/' + drama + '/covers', setFeatured)).status,
          200,
        );
        assert.deepEqual(await snapshot(), {
          ...before,
          featured_cover_asset_id: landscape,
          row_version: '6',
        });
        assert.equal(
          (await call({ ...onlyPoster, rowVersion: '5' })).status,
          409,
        );
        const portrait = {
          rowVersion: '6',
          sourceAssetId: next.sourceAssetId,
          posterAssetId: next.posterAssetId,
          rankingAssetId: next.posterAssetId,
        };
        const replayKey = randomUUID();
        assert.equal((await call(portrait, replayKey)).status, 200);
        assert.equal((await call(portrait, replayKey)).status, 200);
        const current = await snapshot();
        assert.deepEqual(current, {
          cover_asset_id: next.posterAssetId,
          cover_source_asset_id: next.sourceAssetId,
          ranking_cover_asset_id: next.posterAssetId,
          featured_cover_asset_id: landscape,
          row_version: '7',
        });
        const update = {
          rowVersion: '7',
          featuredAssetId: input.featuredAssetId,
        };
        assert.equal((await call(update, replayKey)).status, 409);
        assert.equal((await call(update)).status, 200);
        assert.deepEqual(await snapshot(), {
          ...current,
          featured_cover_asset_id: input.featuredAssetId,
          row_version: '8',
        });
        const selected = requireRow(
          (await content.banners()).find((item) => item.id === banner),
        );
        assert.equal(
          (await signBanner(selected, true)).imageAssetId,
          input.featuredAssetId,
        );
      },
    );
  } catch (error) {
    console.error(error);
    throw error;
  } finally {
    if (oldGateway === undefined) delete process.env.MEDIA_PUBLIC_BASE_URL;
    else process.env.MEDIA_PUBLIC_BASE_URL = oldGateway;
    if (oldSecret === undefined) delete process.env.GATEWAY_AUTH_SECRET;
    else process.env.GATEWAY_AUTH_SECRET = oldSecret;
    await query('DELETE FROM banners WHERE id=$1', [banner]);
    await query(
      "UPDATE dramas SET cover_asset_id=NULL,cover_source_asset_id=NULL,ranking_cover_asset_id=NULL,featured_cover_asset_id=NULL,cp_cover_asset_id=NULL,status='draft' WHERE id=ANY($1::uuid[])",
      [[drama, sibling]],
    );
    await query('DELETE FROM operation_assets WHERE id=ANY($1::uuid[])', [
      assetIds,
    ]);
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      uploadIds,
    ]);
    await query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [
      [drama, sibling],
    ]);
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=$1 OR resource_id=$2',
      [drama, banner],
    );
    await query('DELETE FROM idempotency_records WHERE scope=$1', [
      'drama.covers:' + drama,
    ]);
    await query('DELETE FROM user_sessions WHERE user_id=ANY($1::uuid[])', [
      [owner, other],
    ]);
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[owner, other]]);
    await query('DELETE FROM admin_user_permissions WHERE admin_user_id=$1', [
      operator,
    ]);
    await query('DELETE FROM admin_users WHERE id=$1', [operator]);
    await redis.del(cacheKey('session:' + digest(adminToken)));
    await closeRuntime();
    await pool.end();
  }
});

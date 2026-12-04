import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import {
  closeRuntime,
  connectRuntime,
  digest,
  env,
  storage,
} from '@shortvideo/runtime';
import type {
  CreatorDramaDetail,
  CreatedEpisodeBatch,
  Drama,
  Page,
  UploadTicket,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { authorizeUploadRelay } from '../src/services/upload-relay';

const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWOUAAAAASUVORK5CYII=',
  'base64',
);

test('creator studio scopes drafts, covers and upload capabilities to the signed-in owner', async () => {
  await connectRuntime();
  const app = createApp();
  const owner = randomUUID();
  const other = randomUUID();
  const category = randomUUID();
  const ownerToken = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const otherToken = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const appToken = randomUUID().replaceAll('-', '').repeat(2);
  const studio = '/api/v1/creator/studio';
  const relay = process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
  const creatorOrigin =
    process.env.CREATOR_WEB_ORIGIN ?? 'http://localhost:3001';
  const assets: string[] = [];
  const sessions: string[] = [];

  function call(
    path: string,
    method = 'GET',
    body?: object,
    token = ownerToken,
    key = randomUUID(),
  ) {
    return app.request(studio + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function json<T>(
    response: Response | Promise<Response>,
    status = 200,
  ): Promise<T> {
    const result = await response;
    const data = await result.json();
    assert.equal(result.status, status, JSON.stringify(data));
    return data as T;
  }
  const upload = {
    kind: 'image',
    name: 'cover.png',
    mimeType: 'image/png',
    sizeBytes: image.length,
  };
  const input = {
    title: '测试剧目',
    categoryId: category,
    summary: '测试简介',
  };

  try {
    delete process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true),($2,'registered',true)",
        [owner, other],
      );
      for (const [user, token] of [
        [owner, ownerToken],
        [other, otherToken],
        [owner, appToken],
      ] as const) {
        await db.query(
          `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
           VALUES($1,$2,$3,'studio test',now()+interval '1 hour',now()+interval '1 hour')`,
          [user, digest(token), digest(randomUUID())],
        );
      }
      await db.query('INSERT INTO categories(id,slug,name) VALUES($1,$2,$3)', [
        category,
        category,
        '测试题材',
      ]);
    });

    assert.equal(
      (await call('/dramas', 'GET', undefined, appToken)).status,
      401,
    );
    assert.equal(
      (await call('/dramas', 'POST', { ...input, creatorUserId: other }))
        .status,
      400,
    );
    const key = randomUUID();
    const { id } = await json<{ id: string }>(
      call('/dramas', 'POST', input, ownerToken, key),
      201,
    );
    assert.deepEqual(
      await json(call('/dramas', 'POST', input, ownerToken, key), 201),
      { id },
    );
    const otherDrama = await json<{ id: string }>(
      call(
        '/dramas',
        'POST',
        { ...input, seriesStatus: 'completed' },
        otherToken,
      ),
      201,
    );
    const path = '/dramas/' + id;
    const otherDetail = await json<CreatorDramaDetail>(
      call('/dramas/' + otherDrama.id, 'GET', undefined, otherToken),
    );
    assert.equal(otherDetail.drama.seriesStatus, 'completed');

    const categoryPath = '/categories';
    const categories = await json<{ id: string }[]>(call(categoryPath));
    assert.ok(categories.some((item) => item.id === category));
    const page = await json<Page<Drama>>(call('/dramas'));
    assert.deepEqual(
      page.items.map((item) => item.id),
      [id],
    );
    assert.equal(page.items[0]?.status, 'draft');
    assert.equal(page.items[0]?.seriesStatus, 'ongoing');
    assert.equal((await call(path, 'GET', undefined, otherToken)).status, 404);
    assert.equal(
      (await call(path + '/episodes', 'POST', { title: '第一集' }, otherToken))
        .status,
      404,
    );
    const episode = await json<{ id: string; episodeNo: number }>(
      call(path + '/episodes', 'POST', { title: '第一集' }),
      201,
    );
    assert.equal(episode.episodeNo, 1);
    const batchPath = path + '/episodes/batch';
    const titles = { titles: ['第二集', '第三集'] };
    const batchKey = randomUUID();
    assert.equal(
      (await call(batchPath, 'POST', titles, otherToken, batchKey)).status,
      404,
    );
    assert.equal((await call(batchPath, 'POST', titles, appToken)).status, 401);
    assert.equal(
      (await call(batchPath, 'POST', { titles: Array(51).fill('超限') }))
        .status,
      400,
    );
    const [batch, replay] = await Promise.all([
      json<CreatedEpisodeBatch>(
        call(batchPath, 'POST', titles, ownerToken, batchKey),
        201,
      ),
      json<CreatedEpisodeBatch>(
        call(batchPath, 'POST', titles, ownerToken, batchKey),
        201,
      ),
    ]);
    assert.deepEqual(batch, replay);
    assert.deepEqual(
      batch.episodes.map(({ episodeNo }) => episodeNo),
      [2, 3],
    );
    assert.equal(
      (
        await call(
          batchPath,
          'POST',
          { titles: ['另一批'] },
          ownerToken,
          batchKey,
        )
      ).status,
      409,
    );

    assert.equal(
      (
        await call(
          '/dramas/' + otherDrama.id + '/uploads',
          'POST',
          {
            kind: 'video',
            name: 'fixture.mp4',
            mimeType: 'video/mp4',
            sizeBytes: 4,
            episodeId: episode.id,
          },
          otherToken,
        )
      ).status,
      404,
    );

    const ticket = await json<UploadTicket>(
      call(path + '/uploads', 'POST', upload),
      201,
    );
    sessions.push(ticket.id);
    assert.ok(ticket.url);
    const put = await fetch(ticket.url, {
      method: 'PUT',
      body: image,
      headers: { 'content-type': upload.mimeType },
    });
    assert.equal(put.status, 200);
    const finalize = path + '/uploads/' + ticket.id + '/complete';
    assert.equal(
      (await call(finalize, 'POST', { parts: [] }, otherToken)).status,
      404,
    );
    const { assetId } = await json<{ assetId: string }>(
      call(finalize, 'POST', { parts: [] }),
    );
    assets.push(assetId);
    assert.deepEqual(await json(call(finalize, 'POST', { parts: [] })), {
      assetId,
    });
    assert.equal(
      (
        await call(
          '/dramas/' + otherDrama.id,
          'PATCH',
          {
            ...input,
            rowVersion: '1',
            coverAssetId: assetId,
          },
          otherToken,
        )
      ).status,
      400,
    );
    const change = {
      ...input,
      title: '更新后剧目',
      rowVersion: '1',
      coverAssetId: assetId,
    };
    await json(call(path, 'PATCH', change));
    assert.equal((await call(path, 'PATCH', change)).status, 409);
    const { drama, episodes } = await json<CreatorDramaDetail>(call(path));
    assert.equal(drama.title, change.title);
    assert.equal(drama.categoryId, category);
    assert.ok(drama.coverUrl);
    assert.equal(episodes[0]?.id, episode.id);
    assert.deepEqual(
      episodes.map(({ title }) => title),
      ['第一集', ...titles.titles],
    );

    const editSeries = {
      ...change,
      rowVersion: drama.rowVersion,
      seriesStatus: 'completed',
    };
    assert.equal(
      (await call(path, 'PATCH', editSeries, otherToken)).status,
      404,
    );
    assert.equal(
      (await call(path, 'PATCH', { ...editSeries, seriesStatus: 'published' }))
        .status,
      400,
    );
    await json(call(path, 'PATCH', editSeries));
    assert.equal((await call(path, 'PATCH', editSeries)).status, 409);
    const draft = (await json<CreatorDramaDetail>(call(path))).drama;
    assert.equal(draft.status, 'draft');
    assert.equal(draft.seriesStatus, 'completed');

    // Seed a published fixture and warm public detail before changing the label.
    await query(
      "UPDATE dramas SET status='published',published_at=now() WHERE id=$1",
      [id],
    );
    const publicDetail = () =>
      json<CreatorDramaDetail>(app.request('/api/v1/dramas/' + id));
    const published = (await publicDetail()).drama;
    assert.equal(published.seriesStatus, 'completed');
    const { seriesStatus: _status, ...legacyEdit } = editSeries;
    await json(
      call(path, 'PATCH', { ...legacyEdit, rowVersion: published.rowVersion }),
    );
    const afterLegacyEdit = (await publicDetail()).drama;
    assert.equal(afterLegacyEdit.seriesStatus, 'completed');
    await json(
      call(path, 'PATCH', {
        ...editSeries,
        rowVersion: afterLegacyEdit.rowVersion,
        seriesStatus: 'ongoing',
      }),
    );
    const updated = (await publicDetail()).drama;
    assert.equal(updated.seriesStatus, 'ongoing');
    assert.equal(updated.status, 'published');
    assert.equal(
      (await json<Page<Drama>>(call('/dramas'))).items[0]?.seriesStatus,
      'ongoing',
    );

    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = 'https://uploads.example.test';
    const relayTicket = await json<UploadTicket>(
      call(path + '/uploads', 'POST', upload),
      201,
    );
    sessions.push(relayTicket.id);
    assert.ok(relayTicket.url);
    const capability =
      new URL(relayTicket.url).pathname.split('/').at(-1) ?? '';
    await assert.rejects(
      authorizeUploadRelay(capability, String(image.length), env.ADMIN_ORIGIN),
      { code: 'UPLOAD_UNAUTHORIZED' },
    );
    await assert.rejects(
      authorizeUploadRelay(capability, String(image.length + 1), creatorOrigin),
      { code: 'UPLOAD_LENGTH' },
    );
    assert.equal(
      (
        await authorizeUploadRelay(
          capability,
          String(image.length),
          creatorOrigin,
        )
      ).sizeBytes,
      image.length,
    );
    await query('UPDATE users SET creator_enabled=false WHERE id=$1', [owner]);
    assert.equal((await call(path)).status, 403);
    await assert.rejects(
      authorizeUploadRelay(capability, String(image.length), creatorOrigin),
      { code: 'CREATOR_REQUIRED' },
    );
    await query('UPDATE users SET creator_enabled=true WHERE id=$1', [owner]);
    assert.equal(
      (
        await app.request('/api/v1/creator/web/logout', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + ownerToken },
        })
      ).status,
      200,
    );
    await assert.rejects(
      authorizeUploadRelay(capability, String(image.length), creatorOrigin),
      { code: 'SESSION_EXPIRED' },
    );
  } finally {
    if (relay === undefined) delete process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
    else process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = relay;
    const stored = await query<{ object_key: string }>(
      'SELECT object_key FROM operation_assets WHERE id=ANY($1::uuid[])',
      [assets],
    );
    await Promise.allSettled([
      ...stored.map(({ object_key }) =>
        storage.remove(env.S3_BUCKET_MEDIA, object_key),
      ),
      ...sessions.map((id) =>
        storage.remove(env.S3_BUCKET_MEDIA, 'assets/' + id + '/image'),
      ),
    ]);
    await transaction(async (db) => {
      const users = [owner, other];
      await db.query(
        "UPDATE dramas SET status='draft',cover_asset_id=NULL WHERE creator_user_id=ANY($1::uuid[])",
        [users],
      );
      await db.query('DELETE FROM operation_assets WHERE id=ANY($1::uuid[])', [
        assets,
      ]);
      await db.query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
        sessions,
      ]);
      await db.query(
        'DELETE FROM episodes WHERE drama_id IN (SELECT id FROM dramas WHERE creator_user_id=ANY($1::uuid[]))',
        [users],
      );
      await db.query(
        'DELETE FROM dramas WHERE creator_user_id=ANY($1::uuid[])',
        [users],
      );
      await db.query('DELETE FROM categories WHERE id=$1', [category]);
      await db.query(
        'DELETE FROM idempotency_records WHERE actor=ANY($1::text[])',
        [users.map((user) => 'creator:' + user)],
      );
      await db.query(
        'DELETE FROM admin_audit_logs WHERE creator_user_id=ANY($1::uuid[])',
        [users],
      );
      await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    });
    await closeRuntime();
    await pool.end();
  }
});

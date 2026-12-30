import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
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
  EpisodeUploadBatch,
  Drama,
  Page,
  RankingItem,
  UploadTicket,
} from '@shortvideo/contracts';
import {
  episodeUploadEntries,
  maxCreatorVideoBytes,
  planEpisodeUploads,
  videoFilename,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { authorizeUploadRelay } from '../src/services/upload-relay';

test('batch file matching reserves named episodes and supports manual upload order', () => {
  const drama = '后会吾妻';
  const first = {
    episodeNo: 1,
    id: randomUUID(),
    title: '第一集',
    rowVersion: '3',
    hasMedia: true,
  };
  const files = [
    '原片.mov',
    '后会吾妻 - E03.mp4',
    'E01.mp4',
    '后会吾妻-02-mp4',
  ];
  const matched = planEpisodeUploads(files, drama, [first], 'filename');
  assert.deepEqual(
    matched.matches.map((match) => match.episodeNo),
    [4, 3, 1, 2],
  );
  assert.equal(matched.needsConfirmation, true);
  assert.throws(
    () => episodeUploadEntries(matched.matches, files, false),
    /确认/,
  );
  assert.deepEqual(episodeUploadEntries(matched.matches, files, true)[2], {
    episodeNo: 1,
    title: '第一集',
    target: { id: first.id, rowVersion: '3', replaceMedia: true },
  });
  const conflicting = planEpisodeUploads(
    ['E01.mp4', '后会吾妻-01.mov', '其他剧-02-mp4', 'E00.mp4'],
    drama,
    [first],
    'filename',
  );
  assert.deepEqual(
    conflicting.matches.map(({ issue }) => issue),
    [
      '多个文件匹配第 1 集',
      '多个文件匹配第 1 集',
      '文件中的剧名与当前剧目不一致',
      '集号必须大于 0',
    ],
  );
  const reordered = [
    files[3] ?? '',
    files[0] ?? '',
    files[2] ?? '',
    files[1] ?? '',
  ];
  const fallback = planEpisodeUploads(reordered, drama, [first], 'order');
  assert.deepEqual(
    episodeUploadEntries(fallback.matches, reordered, false),
    reordered.map((title, index) => ({
      episodeNo: index + 2,
      title,
      target: null,
    })),
  );
  assert.deepEqual(videoFilename('后会吾妻-02-MP4'), {
    stem: '后会吾妻-02',
    mimeType: 'video/mp4',
  });
});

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
  const relayChunk = process.env.UPLOAD_RELAY_CHUNK_BYTES;
  const directVideo = process.env.DIRECT_VIDEO_UPLOAD;
  const creatorOrigin =
    process.env.CREATOR_WEB_ORIGIN ?? 'http://localhost:3001';
  const assets: string[] = [];
  const sessions: string[] = [];
  const originalParts: string[] = [];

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
  const image = await sharp({
    create: { width: 30, height: 40, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer();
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
    const first = episodes[0];
    assert.ok(first);
    const entries = episodeUploadEntries(
      planEpisodeUploads(
        ['更新后剧目-05-mp4', 'E01.mp4', '更新后剧目 - E04.mov'],
        drama.title,
        episodes,
        'filename',
      ).matches,
      ['第五集', 'ignored existing title', '第四集'],
      false,
    );
    assert.equal(
      (await call(batchPath, 'POST', { entries }, otherToken)).status,
      404,
    );
    assert.equal(
      (await call(batchPath, 'POST', { entries: [entries[0], entries[0]] }))
        .status,
      400,
    );
    const staleEntries = entries.map((entry) =>
      entry.target
        ? { ...entry, target: { ...entry.target, rowVersion: '999' } }
        : entry,
    );
    assert.equal(
      (await call(batchPath, 'POST', { entries: staleEntries })).status,
      409,
    );
    assert.equal(
      (await json<CreatorDramaDetail>(call(path))).episodes.length,
      3,
    );
    const matchKey = randomUUID();
    const matched = await json<EpisodeUploadBatch>(
      call(batchPath, 'POST', { entries }, ownerToken, matchKey),
      201,
    );
    assert.deepEqual(
      matched.episodes.map(({ episodeNo }) => episodeNo),
      [5, 1, 4],
    );
    assert.deepEqual(matched.episodes[1], {
      id: first.id,
      episodeNo: 1,
      rowVersion: first.rowVersion,
    });
    assert.deepEqual(
      await json(
        call(batchPath, 'POST', { entries }, ownerToken, matchKey),
        201,
      ),
      matched,
    );
    assert.equal((await call(batchPath, 'POST', { entries })).status, 409);
    assert.deepEqual(
      (await json<CreatorDramaDetail>(call(path))).episodes.map(
        ({ title }) => title,
      ),
      ['第一集', ...titles.titles, '第四集', '第五集'],
    );
    const cpTicket = await json<UploadTicket>(
      call(path + '/uploads', 'POST', { ...upload, name: 'cp.png' }),
      201,
    );
    sessions.push(cpTicket.id);
    assert.ok(cpTicket.url);
    assert.equal(
      (
        await fetch(cpTicket.url, {
          method: 'PUT',
          body: image,
          headers: { 'content-type': upload.mimeType },
        })
      ).status,
      200,
    );
    const { assetId: cpAssetId } = await json<{ assetId: string }>(
      call(path + '/uploads/' + cpTicket.id + '/complete', 'POST', {
        parts: [],
      }),
    );
    assets.push(cpAssetId);
    assert.equal(
      (
        await call(
          '/dramas/' + otherDrama.id,
          'PATCH',
          {
            ...input,
            rowVersion: otherDetail.drama.rowVersion,
            coverAssetId: null,
            cpName: '测试 CP',
            cpCoverAssetId: cpAssetId,
          },
          otherToken,
        )
      ).status,
      400,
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
    const episodePath = path + '/episodes/' + episode.id;
    const scheduledAt = new Date(Date.now() + 3600000).toISOString();
    const settings = {
      title: '一封来信',
      rowVersion: first.rowVersion,
      scheduledAt,
      coverAssetId: assetId,
      trialSeconds: 5,
    };
    assert.equal(
      (await call(episodePath, 'PATCH', settings, otherToken)).status,
      404,
    );
    assert.equal(
      (await call(episodePath, 'PATCH', settings, appToken)).status,
      401,
    );
    for (const invalid of [
      { trialSeconds: -1 },
      { trialSeconds: 301 },
      { trialSeconds: 1.5 },
      { title: ' ' },
      { scheduledAt: new Date(0).toISOString() },
      { coverAssetId: randomUUID() },
    ]) {
      assert.equal(
        (await call(episodePath, 'PATCH', { ...settings, ...invalid })).status,
        400,
      );
    }
    await json(call(episodePath, 'PATCH', settings));
    assert.equal((await call(episodePath, 'PATCH', settings)).status, 409);
    const saved = (await json<CreatorDramaDetail>(call(path))).episodes[0];
    assert.ok(saved?.coverUrl);
    assert.equal(saved.scheduledAt, scheduledAt);
    assert.equal(saved.title, settings.title);
    assert.equal(saved.trialSeconds, 5);
    await json(
      call(episodePath, 'PATCH', {
        ...settings,
        scheduledAt: saved.scheduledAt,
        coverAssetId: null,
        rowVersion: saved.rowVersion,
      }),
    );
    const cpRank = async () =>
      (
        await json<RankingItem[]>(app.request('/api/v1/community/rankings/cp'))
      ).find((row) => row.id === id);
    assert.equal(await cpRank(), undefined);
    const editCp = {
      ...legacyEdit,
      rowVersion: updated.rowVersion,
      cpName: '  测试搭档  ',
      cpCoverAssetId: cpAssetId,
    };
    assert.equal((await call(path, 'PATCH', editCp, otherToken)).status, 404);
    await json(call(path, 'PATCH', editCp));
    assert.equal((await call(path, 'PATCH', editCp)).status, 409);
    const savedCp = (await json<CreatorDramaDetail>(call(path))).drama;
    assert.equal(savedCp.cpName, '测试搭档');
    assert.equal(savedCp.cpCoverAssetId, cpAssetId);
    assert.ok(savedCp.cpCoverUrl);
    assert.notEqual(
      new URL(savedCp.cpCoverUrl).pathname,
      new URL(savedCp.coverUrl ?? '').pathname,
    );
    const listedCp = await cpRank();
    assert.equal(listedCp?.title, '测试搭档');
    assert.equal(
      new URL(listedCp?.coverUrl ?? '').pathname,
      new URL(savedCp.cpCoverUrl).pathname,
    );
    await json(
      call(path, 'PATCH', { ...legacyEdit, rowVersion: savedCp.rowVersion }),
    );
    const unchanged = (await json<CreatorDramaDetail>(call(path))).drama;
    assert.equal(unchanged.cpName, savedCp.cpName);
    assert.equal(unchanged.cpCoverAssetId, savedCp.cpCoverAssetId);
    await json(
      call(path, 'PATCH', {
        ...legacyEdit,
        rowVersion: unchanged.rowVersion,
        cpCoverAssetId: null,
      }),
    );
    const cpFallback = (await json<CreatorDramaDetail>(call(path))).drama;
    assert.equal(cpFallback.cpCoverUrl, null);
    assert.equal(
      new URL((await cpRank())?.coverUrl ?? '').pathname,
      new URL(cpFallback.coverUrl ?? '').pathname,
    );
    await json(
      call(path, 'PATCH', {
        ...legacyEdit,
        rowVersion: cpFallback.rowVersion,
        cpName: null,
      }),
    );
    assert.equal(await cpRank(), undefined);

    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = 'https://uploads.example.test';
    process.env.UPLOAD_RELAY_CHUNK_BYTES = '3145728';
    process.env.DIRECT_VIDEO_UPLOAD = 'both';
    const videoUpload = {
      kind: 'video',
      name: 'limit-test.mp4',
      mimeType: 'video/mp4',
      episodeId: episode.id,
    };
    const boundaryTicket = await json<UploadTicket>(
      call(path + '/uploads', 'POST', {
        ...videoUpload,
        sizeBytes: maxCreatorVideoBytes,
      }),
      201,
    );
    sessions.push(boundaryTicket.id);
    const tooLarge = await json<{ error: { code: string } }>(
      call(path + '/uploads', 'POST', {
        ...videoUpload,
        sizeBytes: maxCreatorVideoBytes + 1,
      }),
      413,
    );
    assert.equal(tooLarge.error.code, 'VIDEO_TOO_LARGE');
    const videoTicket = await json<UploadTicket>(
      call(path + '/uploads?direct=1', 'POST', {
        kind: 'video',
        name: 'fixture.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 3145728 + 4,
        episodeId: episode.id,
      }),
      201,
    );
    sessions.push(videoTicket.id);
    assert.equal(videoTicket.chunkBytes, 3145728);
    assert.equal(videoTicket.directParts, true);
    const partPath = `${path}/uploads/${videoTicket.id}/parts/2`;
    assert.equal(
      (await call(partPath + '?direct=1', 'GET', undefined, otherToken)).status,
      404,
    );
    const { url: partUrl } = await json<{ url: string }>(
      call(partPath + '?direct=1'),
    );
    const signed = new URL(partUrl);
    assert.equal(signed.origin, new URL(env.S3_PUBLIC_ENDPOINT).origin);
    assert.equal(signed.searchParams.get('X-Amz-Expires'), '180');
    const partKey = `originals/${videoTicket.id}/source/parts/2`;
    assert.ok(signed.pathname.endsWith('/' + partKey));
    originalParts.push(partKey);
    const directPut = await fetch(signed, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(4),
    });
    assert.equal(directPut.status, 200);
    const secondEtag = directPut.headers.get('etag');
    assert.ok(secondEtag);
    const { url: firstPartUrl } = await json<{ url: string }>(
      call(`${path}/uploads/${videoTicket.id}/parts/1?direct=1`),
    );
    originalParts.push(`originals/${videoTicket.id}/source/parts/1`);
    const firstPut = await fetch(firstPartUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(videoTicket.chunkBytes),
    });
    assert.equal(firstPut.status, 200);
    const firstEtag = firstPut.headers.get('etag');
    assert.ok(firstEtag);
    const staleCompletion = await json<{ error: { code: string } }>(
      call(`${path}/uploads/${videoTicket.id}/complete`, 'POST', {
        episodeRowVersion: '999',
        parts: [
          { partNumber: 1, etag: firstEtag },
          { partNumber: 2, etag: secondEtag },
        ],
      }),
      409,
    );
    assert.equal(staleCompletion.error.code, 'VERSION_CONFLICT');
    const [unchangedVideo] = await query<{
      status: string;
      asset: string | null;
    }>(
      'SELECT u.status,e.pending_media_asset_id AS asset FROM upload_sessions u JOIN episodes e ON e.id=u.episode_id WHERE u.id=$1',
      [videoTicket.id],
    );
    assert.deepEqual(unchangedVideo, { status: 'uploading', asset: null });
    const fallback = await json<{ url: string }>(call(partPath));
    assert.equal(new URL(fallback.url).origin, 'https://uploads.example.test');
    const fallbackToken =
      new URL(fallback.url).pathname.split('/').at(-1) ?? '';
    assert.equal(
      (await authorizeUploadRelay(fallbackToken, '4', creatorOrigin)).sizeBytes,
      4,
    );
    delete process.env.DIRECT_VIDEO_UPLOAD;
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
    if (relayChunk === undefined) delete process.env.UPLOAD_RELAY_CHUNK_BYTES;
    else process.env.UPLOAD_RELAY_CHUNK_BYTES = relayChunk;
    if (directVideo === undefined) delete process.env.DIRECT_VIDEO_UPLOAD;
    else process.env.DIRECT_VIDEO_UPLOAD = directVideo;
    const stored = await query<{ object_key: string }>(
      'SELECT object_key FROM operation_assets WHERE id=ANY($1::uuid[])',
      [assets],
    );
    await Promise.allSettled([
      ...originalParts.map((key) =>
        storage.remove(env.S3_BUCKET_ORIGINALS, key),
      ),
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
      await db.query(
        'UPDATE episodes SET cover_asset_id=NULL WHERE cover_asset_id=ANY($1::uuid[])',
        [assets],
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

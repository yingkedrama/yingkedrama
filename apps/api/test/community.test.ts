import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest, env } from '@shortvideo/runtime';
import { createApp } from '../src/app';
import { ranking as readRankRows } from '../src/repositories/hulahoop';
import { closeCommunityStreams } from '../src/services/community';
import { initializeAuth, login, logout } from '../src/services/auth';
import { hash } from '@node-rs/argon2';
import type {
  CheckinState,
  CircleLedger,
  CircleReceipt,
  Guardian,
  CreatorUpdate,
  ReviewPage,
  CatalogPage,
  CommentPage,
  CommentReceipt,
  RankingItem,
  DiscussionPost,
  FanSubject,
  InboxItem,
  LikeState,
  PublicCreator,
} from '@shortvideo/contracts';

const app = createApp({ gateways: {} });
const p = '/api/v1/community';
const a = '/admin/api/v1/community';

async function json<T>(response: Response, status = 200) {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data as T;
}

test('HulaHoop feed, discussion, purchase grants and operator workflows', async () => {
  await connectRuntime();
  await initializeAuth();
  const admin = await login(
    env.ADMIN_USERNAME,
    env.ADMIN_PASSWORD,
    'hulahoop-test',
  );
  const ids = Object.fromEntries(
    [
      'first',
      'second',
      'creator',
      'applicant',
      'drama',
      'otherDrama',
      'offlineDrama',
      'cover',
      'cpCover',
      'upload',
      'media',
      'version',
      'versionWithoutHls',
      'free',
      'paid',
      'product',
      'whole',
      'price',
      'wholePrice',
      'order',
      'wholeOrder',
      'payment',
      'wholePayment',
      'operator',
    ].map((name) => [name, randomUUID()]),
  ) as Record<string, string>;
  const prefix = randomUUID();
  const operatorName = 'support-' + prefix;
  const operatorPassword = randomBytes(24).toString('hex');
  let operatorSession = '';
  const bearer = randomBytes(32).toString('hex');
  const other = randomBytes(32).toString('hex');
  const applicant = randomBytes(32).toString('hex');
  const creatorToken = randomBytes(32).toString('hex');
  const fixtureUsers = [ids.first, ids.second, ids.creator, ids.applicant];
  const remote =
    '2001:db8:' + prefix.slice(0, 4) + ':' + prefix.slice(4, 8) + '::';
  const request = (
    path: string,
    method = 'GET',
    body?: unknown,
    token?: string,
    operator = false,
  ) => {
    const headers = new Headers({ origin: env.ADMIN_ORIGIN });
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (operator) {
      headers.set('cookie', 'yk_admin=' + admin.token);
      headers.set('x-csrf-token', admin.session.csrfToken);
    }
    if (body !== undefined) headers.set('content-type', 'application/json');
    return app.fetch(
      new Request('http://api.local' + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      {
        remoteAddress:
          remote +
          (/\/(gifts|rating|circles|reviews|updates|guardians)$/.test(path)
            ? '2'
            : '1'),
      },
    );
  };
  const room = p + '/groups/drama/' + ids.drama;
  const operations = (resource: string, method = 'GET', data?: unknown) =>
    request(a + resource, method, data, undefined, true);
  const post = (body: string) => ({ clientId: randomUUID(), body });
  try {
    await transaction(async (db) => {
      for (const [user, displayName, enabled, secret] of [
        [ids.first, '剧集观众甲', false, bearer],
        [ids.second, '剧集观众乙', false, other],
        [ids.creator, '测试放映室', true, creatorToken],
        [ids.applicant, null, false, applicant],
      ] as const) {
        await db.query(
          "INSERT INTO users(id,display_name,account_kind,creator_enabled) VALUES($1,$2,'registered',$3)",
          [user, displayName, enabled],
        );
        if (secret)
          await db.query(
            "INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,'test',now()+interval '5 minutes',now()+interval '10 minutes')",
            [user, digest(secret), digest(randomUUID())],
          );
      }
      await db.query(
        "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor) VALUES($1,'generated','fixture-covers',$2,'image/png',100,100,100,repeat('a',64),'test'),($3,'generated','fixture-covers',$4,'image/png',100,90,120,repeat('a',64),'test')",
        [ids.cover, prefix + '.png', ids.cpCover, prefix + '-cp.png'],
      );
      await db.query(
        "INSERT INTO dramas(id,title,summary,status,published_at,cover_asset_id,creator_user_id,creator_bound_at) VALUES($1,'测试剧集','剧情简介','published',now(),$2,$3,now())",
        [ids.drama, ids.cover, ids.creator],
      );
      await db.query(
        "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at) VALUES($1,'video','fixture-source',$2,100,100,'verified','test',now()+interval '1 hour')",
        [ids.upload, prefix + '.mp4'],
      );
      await db.query(
        "INSERT INTO media_assets(id,upload_session_id,status) VALUES($1,$2,'validated')",
        [ids.media, ids.upload],
      );
      await db.query(
        "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,1,'fixture','ready')",
        [ids.version, ids.media],
      );
      await db.query(
        "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'main','hls','fixture-output',$2,100,5000,100,160,'h264')",
        [ids.version, prefix + '/index.m3u8'],
      );
      await db.query(
        "INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,'{}','#EXTM3U',1)",
        [ids.version],
      );
      await db.query(
        "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$3,1,'付费',$4,$5,'published',now(),'paid'),($2,$3,2,'免费',$4,$5,'published',now(),'free')",
        [ids.paid, ids.free, ids.drama, ids.media, ids.version],
      );
      for (const [product, price, order, payment, kind, episode] of [
        [ids.product, ids.price, ids.order, ids.payment, 'episode', ids.paid],
        [
          ids.whole,
          ids.wholePrice,
          ids.wholeOrder,
          ids.wholePayment,
          'drama',
          null,
        ],
      ] as const) {
        await db.query(
          'INSERT INTO commerce_products(id,kind,drama_id,episode_id) VALUES($1,$2,$3,$4)',
          [product, kind, ids.drama, episode],
        );
        await db.query(
          "INSERT INTO product_prices(id,product_id,amount_minor,currency) VALUES($1,$2,100,'CNY')",
          [price, product],
        );
        await db.query(
          "INSERT INTO purchase_orders(id,user_id,product_id,price_id,method,amount_minor,currency,snapshot,status,idempotency_key,request_hash) VALUES($1,$2,$3,$4,'stripe',100,'CNY','{}','paid',$5,repeat('a',64))",
          [order, ids.first, product, price, randomUUID()],
        );
        await db.query(
          "INSERT INTO payment_transactions(id,order_id,provider,environment,transaction_id,amount_minor,currency) VALUES($1,$2,'stripe','test',$3,100,'CNY')",
          [payment, order, randomUUID()],
        );
        await db.query(
          'INSERT INTO entitlement_grants(user_id,product_id,transaction_id) VALUES($1,$2,$3)',
          [ids.first, product, payment],
        );
      }
    });
    await query(
      'INSERT INTO admin_users(id,username,password_hash) VALUES($1,$2,$3)',
      [
        ids.operator,
        operatorName,
        await hash(operatorPassword, { algorithm: 2 }),
      ],
    );
    await query(
      "INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,'support:write')",
      [ids.operator],
    );
    const operator = await login(
      operatorName,
      operatorPassword,
      'hulahoop-support-test',
    );
    operatorSession = operator.token;
    const operatorRequest = (path: string) =>
      app.fetch(
        new Request('http://api.local' + a + path, {
          headers: { cookie: 'yk_admin=' + operator.token },
        }),
        { remoteAddress: remote + '3' },
      );
    assert.equal((await operatorRequest('/support')).status, 200);
    assert.equal((await operatorRequest('/reports')).status, 403);
    assert.equal((await operatorRequest('/applications')).status, 403);
    assert.equal((await request(p + '/checkin')).status, 401);
    const firstCheckin = await json<CheckinState>(
      await request(p + '/checkin', 'GET', undefined, bearer),
    );
    assert.equal(firstCheckin.reward, 2);
    assert.equal(firstCheckin.claimedToday, false);
    const claimed = await Promise.all(
      Array.from({ length: 4 }, async () =>
        json<CheckinState>(
          await request(p + '/checkin', 'POST', undefined, bearer),
        ),
      ),
    );
    for (const state of claimed) {
      assert.equal(state.claimedToday, true);
      assert.equal(state.balance, 2);
    }
    assert.equal(
      (
        await json<CheckinState>(
          await request(p + '/checkin', 'GET', undefined, other),
        )
      ).balance,
      0,
    );
    await query(
      'UPDATE daily_checkins SET reward_date=reward_date-1 WHERE user_id=$1',
      [ids.first],
    );
    assert.equal(
      (
        await json<CheckinState>(
          await request(p + '/checkin', 'POST', undefined, bearer),
        )
      ).balance,
      5,
    );
    await query(
      'UPDATE daily_checkins SET reward_date=reward_date-8 WHERE user_id=$1',
      [ids.first],
    );
    const restarted = await json<CheckinState>(
      await request(p + '/checkin', 'POST', undefined, bearer),
    );
    assert.equal(restarted.cycleDay, 1);
    assert.equal(restarted.balance, 7);
    const sessionId = randomUUID();
    await query(
      "INSERT INTO playback_sessions(id,user_id,episode_id,expires_at) VALUES($1,$2,$3,now()+interval '1 minute')",
      [sessionId, ids.first, ids.free],
    );
    await query(
      `INSERT INTO playback_events(id,playback_session_id,drama_id,episode_id,event_type,occurred_at)
     SELECT gen_random_uuid(),$1,$2,$3,'start',now() FROM generate_series(1,2)`,
      [sessionId, ids.drama, ids.free],
    );
    await query('DELETE FROM playback_events WHERE playback_session_id=$1', [
      sessionId,
    ]);
    await query('DELETE FROM playback_sessions WHERE id=$1', [sessionId]);
    const overview = await json<{ totalPlays: number }>(
      await request(
        '/api/v1/creator/overview?days=30',
        'GET',
        undefined,
        creatorToken,
      ),
    );
    assert.equal(overview.totalPlays, 1);
    const support = p + '/creators/' + ids.creator;
    const gift = (token: string, clientId = randomUUID()) =>
      request(support + '/gifts', 'POST', { clientId }, token);
    assert.equal((await request(p + '/circles')).status, 401);
    assert.equal(
      (
        await request(
          support + '/gifts',
          'POST',
          { clientId: randomUUID(), amount: 100 },
          bearer,
        )
      ).status,
      400,
    );
    assert.equal((await gift(creatorToken)).status, 400);
    assert.equal((await gift(other)).status, 409);
    const key = randomUUID();
    const [one, two] = await Promise.all([
      gift(bearer, key),
      gift(bearer, key),
    ]);
    const receipt = await json<CircleReceipt>(one);
    assert.deepEqual(receipt, await json<CircleReceipt>(two));
    assert.equal(receipt.balance, 6);
    assert.equal(
      (
        await request(
          p + '/creators/' + ids.second + '/gifts',
          'POST',
          { clientId: key },
          bearer,
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await request(
          p + '/creators/' + ids.second + '/gifts',
          'POST',
          { clientId: randomUUID() },
          bearer,
        )
      ).status,
      404,
    );
    const readLedger = async (token: string) =>
      json<CircleLedger>(
        await request(p + '/circles', 'GET', undefined, token),
      );
    assert.equal((await readLedger(other)).items.length, 0);
    assert.equal((await readLedger(bearer)).items[0]?.delta, -1);
    for (let i = 0; i < 5; i++) assert.equal((await gift(bearer)).status, 200);
    assert.deepEqual(
      (await Promise.all([gift(bearer), gift(bearer)]))
        .map((r) => r.status)
        .sort(),
      [200, 409],
    );
    const ledger = await readLedger(bearer);
    assert.equal(ledger.balance, 0);
    assert.equal(
      ledger.items.reduce((sum, item) => sum + item.delta, 0),
      0,
    );
    assert.deepEqual(
      await json<Guardian[]>(await request(support + '/guardians')),
      [{ name: '剧集观众甲', count: 7 }],
    );
    const updates = await json<{ items: CreatorUpdate[] }>(
      await request(support + '/updates'),
    );
    assert.equal(updates.items[0]?.id, ids.drama);
    const target = p + '/dramas/' + ids.drama;
    const rate = (score: number, token: string) =>
      request(target + '/rating', 'PUT', { score }, token);
    assert.equal((await rate(0, bearer)).status, 400);
    assert.equal((await rate(10, creatorToken)).status, 403);
    assert.equal((await rate(5, bearer)).status, 200);
    assert.equal((await rate(8, bearer)).status, 200);
    assert.equal((await rate(9, other)).status, 200);
    const reviews = async (token?: string) =>
      json<ReviewPage>(
        await request(target + '/reviews', 'GET', undefined, token),
      );
    assert.equal((await reviews()).score, 8.5);
    assert.equal((await reviews()).myScore, null);
    assert.equal((await reviews(bearer)).myScore, 8);
    assert.equal((await reviews()).commentCount, 0);
    await query(
      "UPDATE dramas SET summary='现代都市里的久别重逢' WHERE id=$1",
      [ids.drama],
    );
    const filtered =
      '/api/v1/dramas?q=' +
      encodeURIComponent('测试剧集') +
      '&era=modern&plot=';
    assert.equal(
      (await json<CatalogPage>(await request(filtered + 'reunion'))).items[0]
        ?.id,
      ids.drama,
    );
    assert.equal(
      (await json<CatalogPage>(await request(filtered + 'duo'))).items.length,
      0,
    );
    assert.equal((await request(filtered + 'anything')).status, 400);
    await query("UPDATE dramas SET summary='剧情简介' WHERE id=$1", [
      ids.drama,
    ]);

    assert.equal((await request(p + '/rankings/unknown')).status, 400);
    const rankingEditor = await request(
      '/admin/api/v1/dramas/' + ids.drama,
      'GET',
      undefined,
      undefined,
      true,
    );
    const dramaRow = await json<{ rowVersion: string }>(rankingEditor);
    await json(
      await request(
        '/admin/api/v1/dramas/' + ids.drama,
        'PATCH',
        {
          title: '测试剧集',
          summary: '剧情简介',
          categoryId: null,
          coverAssetId: ids.cover,
          rowVersion: dramaRow.rowVersion,
          cpName: '测试 CP',
          cpCoverAssetId: ids.cpCover,
        },
        undefined,
        true,
      ),
    );
    const commentId = randomUUID();
    const playbackId = randomUUID();
    await query(
      "INSERT INTO discussion_posts(id,author_id,client_id,episode_id,body) VALUES($1,$2,$3,$4,'榜单评论')",
      [commentId, ids.first, randomUUID(), ids.free],
    );
    await query(
      "INSERT INTO playback_events(id,playback_session_id,user_id,drama_id,episode_id,event_type,occurred_at) VALUES($1,$2,$3,$4,$5,'start',now()),($6,$2,$3,$4,$5,'start',now())",
      [randomUUID(), playbackId, ids.first, ids.drama, ids.free, randomUUID()],
    );
    const cp = await json<RankingItem[]>(await request(p + '/rankings/cp'));
    const ownCp = cp.find((item) => item.id === ids.drama);
    assert.equal(ownCp?.title, '测试 CP');
    assert.equal(ownCp?.score, 0);
    assert.match(ownCp?.cpMonth ?? '', /^20\d{2}-\d{2}$/);
    assert.equal(
      (await readRankRows('cp')).find((item) => item.id === ids.drama)?.assetId,
      ids.cpCover,
    );
    const updatedRankingEditor = await json<{
      cpCoverUrl: string;
      cpCoverAssetId: string;
      coverAssetId: string;
    }>(
      await request(
        '/admin/api/v1/dramas/' + ids.drama,
        'GET',
        undefined,
        undefined,
        true,
      ),
    );
    assert.equal(updatedRankingEditor.cpCoverAssetId, ids.cpCover);
    assert.equal(updatedRankingEditor.coverAssetId, ids.cover);
    assert.equal(
      new URL(ownCp?.coverUrl ?? '').pathname,
      new URL(updatedRankingEditor.cpCoverUrl).pathname,
    );
    assert.equal(
      (await readRankRows('popular')).find((item) => item.id === ids.drama)
        ?.score,
      1,
    );
    await query('UPDATE discussion_posts SET hidden_at=now() WHERE id=$1', [
      commentId,
    ]);
    assert.equal(
      (await readRankRows('cp')).find((item) => item.id === ids.drama)?.score,
      0,
    );
    await query('DELETE FROM discussion_posts WHERE id=$1', [commentId]);
    await query('DELETE FROM playback_events WHERE playback_session_id=$1', [
      playbackId,
    ]);
    const ongoing = await json<{ items: { id: string }[] }>(
      await request(p + '/purchased?series=ongoing', 'GET', undefined, bearer),
    );
    assert.ok(ongoing.items.some((item) => item.id === ids.drama));
    const completed = await json<{ items: { id: string }[] }>(
      await request(
        p + '/purchased?series=completed',
        'GET',
        undefined,
        bearer,
      ),
    );
    assert.ok(!completed.items.some((item) => item.id === ids.drama));

    const paidList = () => request(p + '/purchased', 'GET', undefined, bearer);
    const owned = async () =>
      (
        await json<{
          items: {
            id: string;
            wholeDrama: boolean;
            episodeId: string | null;
          }[];
        }>(await paidList())
      ).items.find((item) => item.id === ids.drama);
    assert.equal((await request(p + '/purchased')).status, 401);
    assert.equal((await owned())?.wholeDrama, true);
    await transaction(async (db) => {
      await db.query(
        "UPDATE purchase_orders SET status='refunded' WHERE id=$1",
        [ids.wholeOrder],
      );
      await db.query(
        'UPDATE payment_transactions SET refunded=true WHERE id=$1',
        [ids.wholePayment],
      );
      await db.query(
        'UPDATE entitlement_grants SET revoked_at=now() WHERE transaction_id=$1',
        [ids.wholePayment],
      );
    });
    assert.equal((await owned())?.wholeDrama, false);
    assert.equal((await owned())?.episodeId, ids.paid);
    await query("UPDATE dramas SET status='offline' WHERE id=$1", [ids.drama]);
    assert.equal((await owned())?.episodeId, null);
    assert.equal((await request(target + '/reviews')).status, 404);
    await query("UPDATE dramas SET status='published' WHERE id=$1", [
      ids.drama,
    ]);
    await transaction(async (db) => {
      await db.query(
        "UPDATE purchase_orders SET status='refunded' WHERE id=$1",
        [ids.order],
      );
      await db.query(
        'UPDATE payment_transactions SET refunded=true WHERE id=$1',
        [ids.payment],
      );
      await db.query(
        'UPDATE entitlement_grants SET revoked_at=now() WHERE transaction_id=$1',
        [ids.payment],
      );
    });
    assert.equal(await owned(), undefined);

    const comment = p + '/comments/' + ids.free;
    const payload = post('分集评论测试');
    const empty = await json<CommentPage>(await request(comment));
    assert.equal(empty.commentCount, 0);
    assert.equal(empty.likeCount, 0);
    const dramaLike = p + '/likes/' + ids.drama;
    async function setLike(path: string, enabled: boolean, token: string) {
      return json<LikeState>(await request(path, 'PUT', { enabled }, token));
    }
    assert.deepEqual(await setLike(dramaLike, true, bearer), {
      liked: true,
      likeCount: 1,
    });
    assert.deepEqual(await setLike(dramaLike, true, bearer), {
      liked: true,
      likeCount: 1,
    });
    assert.deepEqual(await setLike(dramaLike, true, other), {
      liked: true,
      likeCount: 2,
    });
    const likedList = async (token: string, series = 'all') =>
      json<CatalogPage>(await requestLikes(token, series));
    async function requestLikes(token: string, series: string) {
      return request(p + '/likes?series=' + series, 'GET', undefined, token);
    }
    assert.equal((await request(p + '/likes')).status, 401);
    assert.equal((await requestLikes(bearer, 'invalid')).status, 400);
    assert.deepEqual(
      (await likedList(bearer, 'ongoing')).items.map((item) => item.id),
      [ids.drama],
    );
    assert.equal((await likedList(bearer, 'completed')).items.length, 0);
    const search = await json<CatalogPage>(
      await request('/api/v1/dramas?q=' + encodeURIComponent('测试放映室')),
    );
    assert.ok(
      search.creators?.some(
        (item) => item.id === ids.creator && item.workCount === 1,
      ),
    );
    const titleSearch = '/api/v1/dramas?q=' + encodeURIComponent('测试剧集');
    const titlePage = await json<CatalogPage>(await request(titleSearch));
    assert.ok(titlePage.creators?.some((item) => item.id === ids.creator));
    const filteredPage = await json<CatalogPage>(
      await request(titleSearch + '&series=completed'),
    );
    assert.equal(filteredPage.creators, undefined);
    assert.ok(!filteredPage.items.some((item) => item.id === ids.drama));
    const after = await json<CatalogPage>(
      await request(titleSearch + '&cursor=' + ids.drama),
    );
    assert.equal(after.creators, undefined);
    assert.ok(!after.items.some((item) => item.id === ids.drama));
    assert.equal((await request(titleSearch + '&series=unknown')).status, 400);
    const likedAfter = await json<CatalogPage>(
      await request(p + '/likes?cursor=' + ids.drama, 'GET', undefined, bearer),
    );
    assert.deepEqual(likedAfter.items, []);
    assert.equal(likedAfter.nextCursor, null);
    const creatorGroup = await json<FanSubject>(
      await request(p + '/groups/creator/' + ids.creator),
    );
    assert.equal(creatorGroup.title, '测试放映室');
    assert.equal(creatorGroup.avatarId, null);
    assert.equal(creatorGroup.representativeTitle, '测试剧集');
    const otherEpisode = await json<CommentPage>(
      await request(p + '/comments/' + ids.paid),
    );
    assert.equal(otherEpisode.likeCount, 2);
    assert.equal(otherEpisode.liked, false);
    assert.deepEqual(await setLike(dramaLike, false, other), {
      liked: false,
      likeCount: 1,
    });
    assert.equal((await likedList(other)).items.length, 0);
    assert.equal((await likedList(bearer)).items.length, 1);
    const result = await json<CommentReceipt>(
      await request(comment, 'POST', payload, bearer),
      201,
    );
    assert.equal(result.commentCount, 1);
    const retry = await json<CommentReceipt>(
      await request(comment, 'POST', payload, bearer),
      201,
    );
    assert.equal(retry.id, result.id);
    assert.equal(retry.commentCount, 1);
    assert.equal(
      (
        await request(
          comment,
          'POST',
          { ...payload, body: '不同的草稿' },
          bearer,
        )
      ).status,
      409,
    );
    const preview = await json<CommentPage>(await request(comment));
    assert.equal(preview.creatorId, ids.creator);
    assert.equal(preview.dramaId, ids.drama);
    assert.equal(preview.items[0]?.id, result.id);
    assert.equal(preview.commentCount, 1);
    assert.equal(preview.likeCount, 1);
    const nextPage = await json<CommentPage>(
      await request(comment + '?cursor=' + result.id),
    );
    assert.deepEqual(nextPage.items, []);
    assert.equal(nextPage.commentCount, 1);
    assert.equal(
      (await request(comment, 'POST', post('游客不可写'))).status,
      401,
    );
    assert.equal(
      (await request(room + '/messages', 'POST', post('尚未入群'), bearer))
        .status,
      403,
    );

    for (const token of [bearer, other])
      await json(
        await request(room + '/membership', 'PUT', { enabled: true }, token),
      );
    await json(
      await request(room + '/follow', 'PUT', { enabled: true }, bearer),
    );
    assert.equal(
      (await json<FanSubject>(await request(room, 'GET', undefined, bearer)))
        .following,
      true,
    );
    assert.equal(
      (
        await query('SELECT FROM favorites WHERE user_id=$1 AND drama_id=$2', [
          ids.first,
          ids.drama,
        ])
      ).length,
      1,
    );
    const inbox = (kind: string, token: string, cursor = '') =>
      request(
        p +
          '/inbox/' +
          kind +
          (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
        'GET',
        undefined,
        token,
      );
    const inboxItems = async (kind: string, token: string) =>
      (await json<{ items: InboxItem[] }>(await inbox(kind, token))).items;
    const postLike = p + '/posts/' + result.id + '/like';
    await json(await request(p + '/inbox'), 401);
    await json(
      await inbox('like', bearer, '2026-99-99T00:00:00.123456Z_' + ids.first),
      400,
    );
    assert.deepEqual(await setLike(postLike, true, other), {
      liked: true,
      likeCount: 1,
    });
    assert.deepEqual(await setLike(postLike, true, other), {
      liked: true,
      likeCount: 1,
    });
    const likedPost = (
      await json<CommentPage>(await request(comment, 'GET', undefined, other))
    ).items[0];
    assert.equal(likedPost?.liked, true);
    const aggregate = await reviews(other);
    assert.equal(aggregate.popular[0]?.id, result.id);
    assert.equal(aggregate.popular[0]?.episodeId, ids.free);
    assert.ok(aggregate.commentCount >= 1);
    assert.equal(likedPost?.likeCount, 1);
    assert.equal((await inboxItems('like', other)).length, 0);
    const [like] = await inboxItems('like', bearer);
    assert.equal(like?.unread, true);
    assert.equal(like?.episodeId, ids.free);
    assert.ok(like);
    await json(
      await request(
        p + '/inbox/like/read',
        'PUT',
        { through: like.createdAt },
        bearer,
      ),
    );
    assert.equal((await inboxItems('like', bearer))[0]?.unread, false);
    assert.deepEqual(await setLike(postLike, false, other), {
      liked: false,
      likeCount: 0,
    });
    assert.equal((await inboxItems('like', bearer)).length, 0);
    const reply = { ...post('回复评论测试'), replyTo: result.id };
    await json(
      await request(p + '/comments/' + ids.paid, 'POST', reply, other),
      404,
    );
    const response = await json<CommentReceipt>(
      await request(comment, 'POST', reply, other),
      201,
    );
    assert.equal(response.commentCount, 2);
    assert.equal(
      (
        await json<DiscussionPost>(
          await request(comment, 'POST', reply, other),
          201,
        )
      ).id,
      response.id,
    );
    const [commentInbox] = await inboxItems('comment', bearer);
    assert.equal(commentInbox?.id, response.id);
    assert.equal((await inboxItems('comment', other)).length, 0);

    const historyPath = '/api/v1/me/history/' + ids.drama;
    await query(
      'INSERT INTO watch_progress(user_id,drama_id,episode_id,position_ms,playback_session_id,event_sequence) VALUES($1,$2,$3,1200,gen_random_uuid(),1),($4,$2,$3,2400,gen_random_uuid(),1)',
      [ids.first, ids.drama, ids.free, ids.second],
    );
    await json(await request(historyPath, 'DELETE'), 401);
    await json(
      await request('/api/v1/me/history/invalid', 'DELETE', undefined, bearer),
      400,
    );
    await json(await request(historyPath, 'DELETE', undefined, bearer));
    await json(await request(historyPath, 'DELETE', undefined, bearer));
    const remaining = await query<{ user_id: string; position_ms: string }>(
      'SELECT user_id,position_ms::text FROM watch_progress WHERE drama_id=$1',
      [ids.drama],
    );
    assert.deepEqual(remaining, [{ user_id: ids.second, position_ms: '2400' }]);

    const publicPath = p + '/creators/' + ids.creator;
    const firstCreator = await json<PublicCreator>(await request(publicPath));
    assert.equal(firstCreator.works[0]?.id, ids.drama);
    assert.equal(firstCreator.works[0]?.publishedCount, 2);
    assert.equal(firstCreator.followers, 0);
    assert.equal(firstCreator.works[0]?.featuredCoverUrl, null);
    await query('UPDATE dramas SET featured_cover_asset_id=$2 WHERE id=$1', [
      ids.drama,
      ids.cpCover,
    ]);
    const featuredCreator = await json<PublicCreator>(
      await request(publicPath),
    );
    assert.ok(featuredCreator.works[0]?.featuredCoverUrl);
    assert.notEqual(
      featuredCreator.works[0]?.featuredCoverUrl,
      featuredCreator.works[0]?.coverUrl,
    );
    assert.equal(
      'featuredObjectKey' in (featuredCreator.works[0] ?? {}),
      false,
    );
    await query('UPDATE dramas SET featured_cover_asset_id=NULL WHERE id=$1', [
      ids.drama,
    ]);
    const followPath = p + '/groups/creator/' + ids.creator + '/follow';
    await json(await request(followPath, 'PUT', { enabled: true }, other));
    assert.equal(
      (
        await json<PublicCreator>(
          await request(publicPath, 'GET', undefined, other),
        )
      ).following,
      true,
    );
    assert.equal((await inboxItems('follow', creatorToken))[0]?.id, ids.second);
    await json(await request(followPath, 'PUT', { enabled: false }, other));
    assert.equal((await inboxItems('follow', creatorToken)).length, 0);
    await query('UPDATE episodes SET published_at=now() WHERE id=$1', [
      ids.free,
    ]);
    const [notice] = await inboxItems('notice', bearer);
    assert.equal(notice?.episodeId, ids.free);
    assert.equal(notice?.section, 'episode');
    assert.equal((await inboxItems('notice', other)).length, 0);
    const stream = await request(
      room + '/events?after=0',
      'GET',
      undefined,
      other,
    );
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    try {
      const ready = await reader.read();
      assert.match(new TextDecoder().decode(ready.value), /event: ready/);
      const first = await json<DiscussionPost>(
        await request(
          room + '/messages',
          'POST',
          post('另一个账号实时收到 🎬'),
          bearer,
        ),
        201,
      );
      const pushed = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error('群消息没有在 3 秒内到达')),
            3000,
          );
          timer.unref();
        }),
      ]);
      assert.match(
        new TextDecoder().decode(pushed.value),
        /另一个账号实时收到 🎬/,
      );
      const [delayed] = await Promise.all([
        json<DiscussionPost>(
          await request(
            room + '/messages',
            'POST',
            post('断线后的消息'),
            other,
          ),
          201,
        ),
        reader.cancel(),
      ]);
      const replay = await json<{ items: DiscussionPost[] }>(
        await request(room + '/messages?after=' + first.sequence),
      );
      assert.deepEqual(
        replay.items.map((item) => item.id),
        [delayed.id],
      );
      await json(
        await request(room + '/membership', 'PUT', { enabled: false }, other),
      );
      assert.equal(
        (await request(room + '/events?after=0', 'GET', undefined, other))
          .status,
        403,
      );
    } finally {
      await reader.cancel().catch(() => {});
    }

    await json(
      await request(
        p + '/reports/' + result.id,
        'POST',
        { reason: '测试举报' },
        other,
      ),
    );
    const report = (
      await json<{ items: { id: string; postId: string }[] }>(
        await operations('/reports'),
      )
    ).items.find((item) => item.postId === result.id);
    assert.ok(report);
    await json(
      await operations('/reports/' + report.id, 'PUT', { hide: true }),
    );
    const moderated = await json<CommentPage>(await request(comment));
    assert.deepEqual(
      moderated.items.map((item) => item.id),
      [response.id],
    );
    assert.equal(moderated.commentCount, 1);
    assert.equal((await inboxItems('comment', bearer)).length, 0);
    await json(await request(postLike, 'PUT', { enabled: true }, other), 404);
    // A native JSON response must remain an object even before the first
    // application. Existing clients render the form for unrecognised statuses.
    const emptyApplication = await request(
      p + '/creator-application',
      'GET',
      undefined,
      applicant,
    );
    assert.match(
      emptyApplication.headers.get('content-type') ?? '',
      /application\/json/,
    );
    assert.equal(emptyApplication.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await json(emptyApplication), { status: 'not_submitted' });
    await json(await request(p + '/creator-application'), 401);
    const form = {
      clientId: randomUUID(),
      displayName: '申请者',
      contact: 'test@example.test',
      introduction: '示例作品',
    };
    const applied = await json<{ id: string }>(
      await request(p + '/creator-application', 'POST', form, applicant),
      201,
    );
    const latestApplication = await json<{ id: string; status: string }>(
      await request(p + '/creator-application', 'GET', undefined, applicant),
    );
    assert.equal(latestApplication.id, applied.id);
    assert.equal(latestApplication.status, 'pending');
    assert.deepEqual(
      await json(
        await request(p + '/creator-application', 'GET', undefined, other),
      ),
      { status: 'not_submitted' },
    );
    assert.equal(
      (
        await json<{ id: string }>(
          await request(p + '/creator-application', 'POST', form, applicant),
          201,
        )
      ).id,
      applied.id,
    );
    await json(
      await operations('/applications/' + applied.id, 'PUT', {
        approve: false,
        note: '请补充作品',
      }),
    );
    const reapplied = await json<{ id: string }>(
      await request(
        p + '/creator-application',
        'POST',
        { ...form, clientId: randomUUID(), introduction: '补交作品' },
        applicant,
      ),
      201,
    );
    await json(
      await operations('/applications/' + reapplied.id, 'PUT', {
        approve: true,
      }),
    );
    assert.equal(
      (
        await query<{ creator_enabled: boolean }>(
          'SELECT creator_enabled FROM users WHERE id=$1',
          [ids.applicant],
        )
      )[0]?.creator_enabled,
      true,
    );

    const applicationNotices = await inboxItems('notice', applicant);
    assert.ok(
      applicationNotices.some(
        (item) =>
          item.id === reapplied.id && item.section === 'system' && item.unread,
      ),
    );
    assert.equal(
      (await inboxItems('notice', other)).some(
        (item) => item.id === reapplied.id,
      ),
      false,
    );

    const creatorGroups = p + '/groups/creator';
    const creatorRoom = creatorGroups + '/' + ids.applicant;
    const listCreatorGroups = async (token?: string, cursor?: string) =>
      json<{ items: FanSubject[]; nextCursor: string | null }>(
        await request(
          creatorGroups + (cursor ? '?cursor=' + cursor : ''),
          'GET',
          undefined,
          token,
        ),
      );
    const emptyGroups = { items: [], nextCursor: null };
    const setCreatorRoom = async (
      field: 'follow' | 'membership',
      enabled: boolean,
    ) =>
      json(
        await request(creatorRoom + '/' + field, 'PUT', { enabled }, bearer),
      );
    await setCreatorRoom('follow', true);
    assert.deepEqual(await listCreatorGroups(bearer), emptyGroups);
    await setCreatorRoom('membership', true);
    const joinedGroups = await listCreatorGroups(bearer);
    assert.deepEqual(
      joinedGroups.items.map(({ id }) => id),
      [ids.applicant],
    );
    assert.equal(joinedGroups.items[0]?.title, form.displayName);
    assert.equal(joinedGroups.items[0]?.following, true);
    assert.equal(joinedGroups.items[0]?.joined, true);
    await json(
      await request(creatorRoom + '/follow', 'PUT', { enabled: true }, other),
    );
    assert.deepEqual(await listCreatorGroups(other), emptyGroups);
    assert.deepEqual(await listCreatorGroups(), emptyGroups);
    assert.deepEqual(
      await listCreatorGroups(bearer, ids.applicant),
      emptyGroups,
    );

    const name = '改名后的创作者';
    await json(
      await request(
        '/api/v1/auth/profile',
        'PUT',
        { displayName: name },
        applicant,
      ),
    );
    assert.equal((await listCreatorGroups(bearer)).items[0]?.title, name);
    const renamedRoom = await json<FanSubject>(await request(creatorRoom));
    assert.equal(renamedRoom.title, name);
    assert.equal(renamedRoom.joined, false);
    const creatorProfile = p + '/creators/' + ids.applicant;
    for (const token of [undefined, applicant]) {
      const renamedCreator = await json<PublicCreator>(
        await request(creatorProfile, 'GET', undefined, token),
      );
      assert.equal(renamedCreator.name, name);
      assert.equal(renamedCreator.introduction, '补交作品');
    }

    await setCreatorRoom('follow', false);
    assert.deepEqual(await listCreatorGroups(bearer), emptyGroups);
    await setCreatorRoom('follow', true);
    await setCreatorRoom('membership', false);
    assert.deepEqual(await listCreatorGroups(bearer), emptyGroups);

    const issue = post('客服问题测试');
    const ticket = await json<{ id: string }>(
      await request(p + '/support', 'POST', issue, bearer),
      201,
    );
    assert.equal(
      (
        await json<{ id: string }>(
          await request(p + '/support', 'POST', issue, bearer),
          201,
        )
      ).id,
      ticket.id,
    );
    assert.equal(
      (await request(p + '/support/' + ticket.id, 'GET', undefined, other))
        .status,
      404,
    );
    assert.equal((await request(a + '/support')).status, 401);
    await json(
      await operations('/support/' + ticket.id, 'POST', post('客服回复测试')),
      201,
    );
    const thread = await json<{ status: string; items: { body: string }[] }>(
      await request(p + '/support/' + ticket.id, 'GET', undefined, bearer),
    );
    assert.equal(thread.status, 'answered');
    assert.equal(thread.items[0]?.body, '客服回复测试');
    await json(await operations('/support/' + ticket.id + '/close', 'PUT'));
    assert.equal(
      (
        await request(
          p + '/support/' + ticket.id,
          'POST',
          post('已关闭'),
          bearer,
        )
      ).status,
      409,
    );

    // Put the fixtures ahead of ordinary UUIDs so they cross a known page boundary.
    const feedPrefix =
      'ffffffff-ffff-4fff-bfff-' + randomBytes(5).toString('hex');
    const feedEpisodeId = (n: number) =>
      feedPrefix + n.toString(16).padStart(2, '0');
    const sameDrama = Array.from({ length: 13 }, (_, i) =>
      feedEpisodeId(13 - i),
    );
    const otherDrama = feedEpisodeId(0);
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO dramas(id,title,status,published_at,cover_asset_id) VALUES($1,'另一部剧','published',now(),$3),($2,'已下架剧','offline',now(),$3)",
        [ids.otherDrama, ids.offlineDrama, ids.cover],
      );
      await db.query(
        "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,2,'fixture','ready')",
        [ids.versionWithoutHls, ids.media],
      );
      await db.query(
        "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'alternate','hls','fixture-output',$2,100,5000,80,128,'h264')",
        [ids.version, prefix + '/alternate.m3u8'],
      );
      await db.query(
        `INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy)
         SELECT id,$2,(ordinal+2)::int,'推荐样本',$3,$4,'published',now(),'free'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS input(id,ordinal)`,
        [sameDrama, ids.drama, ids.media, ids.version],
      );
      for (const [id, drama, number, version, status, policy, deleted] of [
        [
          otherDrama,
          ids.otherDrama,
          1,
          ids.version,
          'published',
          'free',
          false,
        ],
        [
          feedEpisodeId(14),
          ids.drama,
          16,
          ids.version,
          'published',
          'paid',
          false,
        ],
        [
          feedEpisodeId(15),
          ids.drama,
          17,
          ids.version,
          'offline',
          'free',
          true,
        ],
        [
          feedEpisodeId(16),
          ids.offlineDrama,
          1,
          ids.version,
          'published',
          'free',
          false,
        ],
        [
          feedEpisodeId(17),
          ids.drama,
          18,
          ids.versionWithoutHls,
          'published',
          'free',
          false,
        ],
        [
          feedEpisodeId(18),
          ids.drama,
          19,
          ids.version,
          'review',
          'free',
          false,
        ],
      ]) {
        await db.query(
          `INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy,deleted_at)
           VALUES($1,$2,$3,'推荐样本',$4,$5,$6,now(),$7,CASE WHEN $8 THEN now() END)`,
          [id, drama, number, ids.media, version, status, policy, deleted],
        );
      }
    });
    const legacyFeed = await json<{
      items: { id: string; episodeId: string }[];
    }>(await request(p + '/recommendations'));
    assert.deepEqual(
      legacyFeed.items
        .filter((item) => item.id === ids.drama)
        .map((item) => item.episodeId),
      [ids.free],
    );

    const episodeFeed = async (cursor?: string) =>
      json<{
        items: { id: string; episodeId: string }[];
        nextCursor: string | null;
      }>(
        await request(
          p + '/recommendations/episodes' + (cursor ? '?cursor=' + cursor : ''),
        ),
      );
    const firstPage = await episodeFeed();
    assert.deepEqual(
      firstPage.items.map((item) => item.episodeId),
      sameDrama.slice(0, 12),
    );
    assert.ok(firstPage.items.every((item) => item.id === ids.drama));
    assert.ok(firstPage.nextCursor);
    assert.equal(firstPage.nextCursor, sameDrama[11]);
    // A removed item shouldn't make the cursor skip the next item. The
    // separate paid-media suite validates the new-asset publication guard.
    await query("UPDATE episodes SET status='offline' WHERE id=$1", [
      firstPage.nextCursor,
    ]);
    assert.deepEqual(
      (await episodeFeed(firstPage.nextCursor)).items
        .slice(0, 2)
        .map(({ id, episodeId }) => ({ id, episodeId })),
      [
        { id: ids.drama, episodeId: sameDrama[12] },
        { id: ids.otherDrama, episodeId: otherDrama },
      ],
    );
  } finally {
    closeCommunityStreams();
    await query('DELETE FROM watch_progress WHERE drama_id=$1', [ids.drama]);
    try {
      await transaction(async (db) => {
        await db.query('DELETE FROM rainbow_circle_gifts WHERE creator_id=$1', [
          ids.creator,
        ]);
        await db.query(
          "DELETE FROM admin_audit_logs WHERE resource_type IN ('creator_application','discussion_report','support_ticket') AND (resource_id IN (SELECT id::text FROM creator_applications WHERE applicant_id=ANY($1::uuid[])) OR resource_id IN (SELECT id::text FROM support_tickets WHERE user_id=ANY($1::uuid[])) OR resource_id IN (SELECT id::text FROM discussion_reports WHERE reporter_id=ANY($1::uuid[])))",
          [fixtureUsers],
        );
        await db.query('DELETE FROM entitlement_grants WHERE user_id=$1', [
          ids.first,
        ]);
        await db.query(
          'DELETE FROM payment_transactions WHERE id=ANY($1::uuid[])',
          [[ids.payment, ids.wholePayment]],
        );
        await db.query('DELETE FROM purchase_orders WHERE user_id=$1', [
          ids.first,
        ]);
        await db.query('DELETE FROM product_prices WHERE id=ANY($1::uuid[])', [
          [ids.price, ids.wholePrice],
        ]);
        await db.query('DELETE FROM commerce_products WHERE drama_id=$1', [
          ids.drama,
        ]);
        await db.query('DELETE FROM favorites WHERE drama_id=$1', [ids.drama]);
        const fixtureDramas = [ids.drama, ids.otherDrama, ids.offlineDrama];
        await db.query('DELETE FROM episodes WHERE drama_id=ANY($1::uuid[])', [
          fixtureDramas,
        ]);
        await db.query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [
          fixtureDramas,
        ]);
        await db.query('DELETE FROM media_hls WHERE media_version_id=$1', [
          ids.version,
        ]);
        await db.query('DELETE FROM media_outputs WHERE media_version_id=$1', [
          ids.version,
        ]);
        await db.query('DELETE FROM media_versions WHERE id=ANY($1::uuid[])', [
          [ids.version, ids.versionWithoutHls],
        ]);
        await db.query('DELETE FROM media_assets WHERE id=$1', [ids.media]);
        await db.query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
        await db.query(
          'DELETE FROM operation_assets WHERE id=ANY($1::uuid[])',
          [[ids.cover, ids.cpCover]],
        );
        await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
          fixtureUsers,
        ]);
        await db.query('DELETE FROM admin_users WHERE id=$1', [ids.operator]);
      });
    } finally {
      await logout(admin.token).catch(() => {});
      if (operatorSession) await logout(operatorSession).catch(() => {});
      await Promise.all([pool.end(), closeRuntime()]);
    }
  }
});

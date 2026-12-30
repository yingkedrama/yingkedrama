import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, query, transaction } from '@shortvideo/database';
import {
  closeRuntime,
  connectRuntime,
  env,
  storage,
} from '@shortvideo/runtime';
import type {
  AdminDrama,
  AdminCreatorReport,
  CreatorOverview,
  CreatorExport,
  CreatorWebLogin,
  CreatorWork,
  Page,
  Session,
  UserTokens,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth } from '../src/services/auth';

test('creator onboarding, upload attribution and private work metrics', async () => {
  const prefix = randomUUID();
  const codes = new Map<string, string>();
  const app = createApp({
    delivery: {
      async send(_kind, identifier, code) {
        codes.set(identifier, code);
      },
    },
  });
  const userIds: string[] = [];
  const dramaIds: string[] = [];
  const productIds: string[] = [];
  const uploadIds: string[] = [];
  let adminCookie = '';
  let csrf = '';

  function call(path: string, method = 'GET', body?: object, token?: string) {
    return app.fetch(
      new Request('http://creator.local' + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Origin: env.ADMIN_ORIGIN,
          cookie: adminCookie,
          'x-csrf-token': csrf,
          'idempotency-key': randomUUID(),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      { remoteAddress: prefix },
    );
  }
  async function json<T>(response: Response, status = 200): Promise<T> {
    const data = (await response.json()) as T;
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  async function register(label: string) {
    const email = label + '-' + prefix + '@example.test';
    const { challengeId } = await json<{ challengeId: string }>(
      await call('/api/v1/auth/challenges', 'POST', {
        kind: 'email',
        identifier: email,
        purpose: 'register',
      }),
    );
    const password = 'safe-example-password';
    const tokens = await json<UserTokens>(
      await call('/api/v1/auth/register', 'POST', {
        challengeId,
        code: codes.get(email),
        displayName: label + '-' + prefix,
        password,
      }),
      201,
    );
    userIds.push(tokens.user.id);
    return { ...tokens, email, password };
  }
  const admin = '/admin/api/v1';
  const works = '/api/v1/creator/works?days=7';
  const web = '/api/v1/creator/web/';
  const overview = '/api/v1/creator/overview?days=7';
  const creatorPath = (id: string) =>
    admin + '/commerce/users/' + id + '/creator';
  const draft = {
    title: 'Creator test ' + prefix,
    categoryId: null,
    coverAssetId: null,
    summary: '',
  };
  async function createDrama(creatorUserId?: string) {
    const { id } = await json<{ id: string }>(
      await call(admin + '/dramas', 'POST', {
        ...draft,
        ...(creatorUserId ? { creatorUserId } : {}),
      }),
      201,
    );
    dramaIds.push(id);
    return id;
  }

  await connectRuntime();
  try {
    await initializeAuth();
    const first = await register('first');
    const second = await register('second');
    const csrfResponse = await call(admin + '/auth/csrf');
    adminCookie = csrfResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
    csrf = (await json<{ csrfToken: string }>(csrfResponse)).csrfToken;
    const login = await call(admin + '/auth/login', 'POST', {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD,
    });
    adminCookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    csrf = (await json<Session>(login)).csrfToken;

    assert.equal((await call(works)).status, 401);
    assert.equal(
      (await call(works, 'GET', undefined, first.accessToken)).status,
      403,
    );
    const credentials = { email: first.email, password: first.password };
    assert.equal((await call(web + 'login', 'POST', credentials)).status, 403);
    await json(
      await call(creatorPath(first.user.id), 'PUT', { enabled: true }),
    );
    const signedIn = await json<UserTokens>(
      await call('/api/v1/auth/login', 'POST', {
        email: first.email,
        password: first.password,
      }),
    );
    assert.equal(signedIn.user.creatorEnabled, true);
    const webSession = await json<CreatorWebLogin>(
      await call(web + 'login', 'POST', credentials),
    );
    assert.equal(webSession.creator.id, first.user.id);
    assert.equal('refreshToken' in webSession, false);
    assert.equal(
      (
        await call(
          '/api/v1/auth/profile',
          'GET',
          undefined,
          webSession.accessToken,
        )
      ).status,
      401,
    );
    assert.equal(
      (await call(web + 'session', 'GET', undefined, signedIn.accessToken))
        .status,
      401,
    );
    assert.equal(
      (
        await json<{ id: string }>(
          await call(web + 'session', 'GET', undefined, webSession.accessToken),
        )
      ).id,
      first.user.id,
    );

    assert.equal(
      (await call(web + 'challenge', 'POST', { phone: '+12025550196' })).status,
      410,
    );
    assert.equal(
      (
        await call(web + 'phone', 'POST', {
          challengeId: randomUUID(),
          code: '123456',
        })
      ).status,
      410,
    );
    const secondWebSession = await json<CreatorWebLogin>(
      await call(web + 'login', 'POST', credentials),
    );
    await json(
      await call(web + 'logout', 'POST', {}, secondWebSession.accessToken),
    );
    assert.equal(
      (await call(works, 'GET', undefined, secondWebSession.accessToken))
        .status,
      401,
    );
    assert.equal(
      (await call(web + 'session', 'GET', undefined, webSession.accessToken))
        .status,
      200,
    );
    const options = await json<Page<{ id: string }>>(
      await call(admin + '/creators?q=' + first.user.id),
    );
    assert.deepEqual(
      options.items.map((option) => option.id),
      [first.user.id],
    );

    const drama = await createDrama();
    const { id: episode } = await json<{ id: string }>(
      await call(admin + '/dramas/' + drama + '/episodes', 'POST', {
        episodeNo: 1,
        title: 'Episode',
      }),
      201,
    );
    const ticket = {
      episodeId: episode,
      kind: 'video',
      mimeType: 'video/mp4',
      name: 'fixture.mp4',
      sizeBytes: 1,
    };
    const rejected = await json<{ error: { code: string } }>(
      await call(admin + '/uploads', 'POST', ticket),
      409,
    );
    assert.equal(rejected.error.code, 'CREATOR_BINDING_REQUIRED');
    const edit = (creatorUserId: string, rowVersion: string) =>
      call(admin + '/dramas/' + drama, 'PATCH', {
        ...draft,
        creatorUserId,
        rowVersion,
      });
    const detail = async () =>
      json<AdminDrama>(await call(admin + '/dramas/' + drama));
    assert.equal(
      (await edit(second.user.id, (await detail()).rowVersion)).status,
      409,
    );
    await json(await edit(first.user.id, (await detail()).rowVersion));
    assert.equal((await detail()).creatorUserId, first.user.id);
    const { id: upload } = await json<{ id: string }>(
      await call(admin + '/uploads', 'POST', ticket),
      201,
    );
    uploadIds.push(upload);
    assert.equal((await detail()).creatorBindingLocked, true);
    await json(
      await call(creatorPath(second.user.id), 'PUT', { enabled: true }),
    );
    assert.equal(
      (await edit(second.user.id, (await detail()).rowVersion)).status,
      409,
    );
    const otherDrama = await createDrama(second.user.id);

    await transaction(async (db) => {
      await db.query(
        "UPDATE dramas SET creator_bound_at=now()-interval '20 days' WHERE id=$1",
        [drama],
      );
      const session = randomUUID();
      await db.query(
        `INSERT INTO playback_events(id,playback_session_id,drama_id,episode_id,user_id,event_type,occurred_at,received_at)
         VALUES(gen_random_uuid(),$1,$2,$3,$4,'start',now(),now()),
               (gen_random_uuid(),$1,$2,$3,$4,'start',now(),now()),
               (gen_random_uuid(),gen_random_uuid(),$2,$3,$4,'start',now(),now()-interval '8 days')`,
        [session, drama, episode, second.user.id],
      );
      await db.query('INSERT INTO favorites(user_id,drama_id) VALUES($1,$2)', [
        second.user.id,
        drama,
      ]);

      const [product] = await query<{ id: string }>(
        "INSERT INTO commerce_products(kind,drama_id) VALUES('drama',$1) RETURNING id",
        [drama],
        db,
      );
      assert.ok(product);
      productIds.push(product.id);
      for (const [
        currency,
        amount,
        environment,
        refunded,
        orderAge,
        paymentAge,
      ] of [
        ['CNY', 299, 'live', false, 0, 0],
        ['CNY', 299, 'live', true, 0, 0],
        ['CNY', 299, 'test', false, 0, 0],
        ['CNY', 299, 'live', false, 21, 0],
        ['CNY', 120, 'live', false, 8, 8],
        ['JPY', 500, 'live', false, 0, 0],
      ] as const) {
        const [price] = await query<{ id: string }>(
          'INSERT INTO product_prices(product_id,amount_minor,currency,active) VALUES($1,$2,$3,false) RETURNING id',
          [product.id, amount, currency],
          db,
        );
        assert.ok(price);
        const [order] = await query<{ id: string }>(
          `INSERT INTO purchase_orders(user_id,product_id,price_id,method,amount_minor,currency,snapshot,status,idempotency_key,request_hash,created_at)
           VALUES($1,$2,$3,'stripe',$4,$5,'{}',$6,gen_random_uuid(),repeat('a',64),
             now()-make_interval(days=>$7)) RETURNING id`,
          [
            second.user.id,
            product.id,
            price.id,
            amount,
            currency,
            refunded ? 'refunded' : 'paid',
            orderAge,
          ],
          db,
        );
        assert.ok(order);
        const [fact] = await query<{ id: string }>(
          `INSERT INTO payment_transactions(order_id,provider,environment,transaction_id,amount_minor,currency,refunded,created_at)
           VALUES($1,'stripe',$2,$3,$4,$5,$6,now()-make_interval(days=>$7)) RETURNING id`,
          [
            order.id,
            environment,
            randomUUID(),
            amount,
            currency,
            refunded,
            paymentAge,
          ],
          db,
        );
        assert.ok(fact);
        if (!refunded)
          await db.query(
            'INSERT INTO entitlement_grants(user_id,product_id,transaction_id) VALUES($1,$2,$3)',
            [second.user.id, product.id, fact.id],
          );
      }
    });

    const response = await call(works, 'GET', undefined, signedIn.accessToken);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const own = await json<Page<CreatorWork>>(response);
    assert.deepEqual(
      own.items.map((work) => work.id),
      [drama],
    );
    const work = own.items[0];
    assert.ok(work);
    assert.deepEqual(
      [
        work.plays,
        work.viewers,
        work.favorites,
        work.previousPlays,
        work.previousViewers,
        work.previousComplete,
      ],
      [1, 1, 1, 1, 1, true],
    );
    assert.deepEqual(work.sales, [
      { currency: 'CNY', netMinor: '299' },
      { currency: 'JPY', netMinor: '500' },
    ]);
    assert.equal(work.episodeCount, 1);
    assert.equal(work.coverUrl, null);
    const comparison = await json<CreatorOverview>(
      await call(overview, 'GET', undefined, webSession.accessToken),
    );
    assert.deepEqual(comparison.previous, {
      plays: 1,
      viewers: 1,
      sales: [{ currency: 'CNY', netMinor: '120' }],
    });
    const other = await json<Page<CreatorWork>>(
      await call(works, 'GET', undefined, second.accessToken),
    );
    assert.deepEqual(
      other.items.map((item) => item.id),
      [otherDrama],
    );
    assert.deepEqual(other.items[0]?.sales, []);
    const extraWork = await createDrama(first.user.id);
    await query(
      `INSERT INTO playback_events(id,playback_session_id,drama_id,episode_id,user_id,event_type,occurred_at)
       SELECT gen_random_uuid(),gen_random_uuid(),$1,$2,$3,'start',now()
       FROM generate_series(1,2)`,
      [extraWork, randomUUID(), second.user.id],
    );
    const totals = await json<CreatorOverview>(
      await call(overview, 'GET', undefined, webSession.accessToken),
    );
    assert.equal(totals.workCount, 2);
    assert.equal(totals.plays, 3);
    assert.equal(totals.viewers, 1);
    assert.equal(totals.favorites, 1);
    assert.deepEqual(totals.sales, work.sales);
    assert.equal(totals.previous, null);
    assert.equal(totals.salesDays?.length, 7);
    assert.ok(totals.salesDays?.slice(0, -1).every((day) => !day.sales.length));
    assert.deepEqual(totals.salesDays?.at(-1)?.sales, work.sales);
    assert.deepEqual(
      totals.topWorks?.map((item) => item.id),
      [extraWork, drama],
    );
    const month = await json<CreatorOverview>(
      await call(
        '/api/v1/creator/overview?days=30',
        'GET',
        undefined,
        webSession.accessToken,
      ),
    );
    assert.equal(month.salesDays?.length, 30);
    assert.equal(month.plays, 4);
    assert.deepEqual(month.sales, [
      { currency: 'CNY', netMinor: '419' },
      { currency: 'JPY', netMinor: '500' },
    ]);
    const report = await json<CreatorExport>(
      await call(
        '/api/v1/creator/export?days=7',
        'GET',
        undefined,
        webSession.accessToken,
      ),
    );
    assert.equal(report.overview.viewers, 1);
    assert.equal(report.overview.plays, totals.plays);
    assert.deepEqual(report.overview.sales, totals.sales);
    assert.deepEqual(
      report.works.find((item) => item.id === drama)?.sales,
      work.sales,
    );
    assert.deepEqual(report.overview.salesDays.at(-1)?.sales, work.sales);
    const otherTotals = await json<CreatorOverview>(
      await call(overview, 'GET', undefined, second.accessToken),
    );
    const reports = '/admin/api/v1/analytics/creators/';
    const selected = await json<AdminCreatorReport>(
      await call(reports + first.user.id + '?days=7'),
    );
    assert.equal(selected.plays, totals.plays);
    assert.deepEqual(selected.sales, totals.sales);
    assert.deepEqual(
      new Set(selected.items.map((item) => item.id)),
      new Set([extraWork, drama]),
    );
    const separate = await json<AdminCreatorReport>(
      await call(reports + second.user.id + '?days=7'),
    );
    assert.equal(separate.plays, 0);
    assert.equal(separate.items.length, 1);
    assert.equal(
      (await call(reports + second.user.id + '?days=120')).status,
      400,
    );
    assert.equal(otherTotals.workCount, 1);
    assert.equal(otherTotals.plays, 0);
    assert.equal(otherTotals.viewers, 0);
    assert.equal(otherTotals.favorites, 0);
    assert.deepEqual(otherTotals.sales, []);
    assert.ok(otherTotals.salesDays?.every((day) => !day.sales.length));
    assert.deepEqual(
      otherTotals.topWorks?.map((item) => item.id),
      [otherDrama],
    );
    await json(
      await call(creatorPath(first.user.id), 'PUT', { enabled: false }),
    );
    assert.equal(
      (await call(works, 'GET', undefined, signedIn.accessToken)).status,
      403,
    );
    assert.equal(
      (await call(web + 'session', 'GET', undefined, webSession.accessToken))
        .status,
      403,
    );
    assert.equal(
      (await call(overview, 'GET', undefined, webSession.accessToken)).status,
      403,
    );
    assert.equal(
      await json<{ creatorEnabled: boolean }>(
        await call(
          '/api/v1/auth/profile',
          'GET',
          undefined,
          signedIn.accessToken,
        ),
      ).then((p) => p.creatorEnabled),
      false,
    );
  } finally {
    const uploads = await query<{
      bucket: string;
      object_key: string;
      multipart_upload_id: string | null;
    }>(
      'SELECT bucket,object_key,multipart_upload_id FROM upload_sessions WHERE id=ANY($1::uuid[])',
      [uploadIds],
    );
    for (const u of uploads) {
      if (u.multipart_upload_id)
        await storage.abort(u.bucket, u.object_key, u.multipart_upload_id);
    }
    await transaction(async (db) => {
      for (const table of [
        'entitlement_grants',
        'payment_transactions',
        'purchase_orders',
      ]) {
        const selector =
          table === 'payment_transactions'
            ? 'order_id IN (SELECT id FROM purchase_orders WHERE product_id=ANY($1::uuid[]))'
            : 'product_id=ANY($1::uuid[])';
        await db.query('DELETE FROM ' + table + ' WHERE ' + selector, [
          productIds,
        ]);
      }
    });
    await query('DELETE FROM product_prices WHERE product_id=ANY($1::uuid[])', [
      productIds,
    ]);
    await query('DELETE FROM commerce_products WHERE id=ANY($1::uuid[])', [
      productIds,
    ]);
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      uploadIds,
    ]);
    await query('DELETE FROM playback_events WHERE drama_id=ANY($1::uuid[])', [
      dramaIds,
    ]);
    await query('DELETE FROM favorites WHERE drama_id=ANY($1::uuid[])', [
      dramaIds,
    ]);
    await query('DELETE FROM episodes WHERE drama_id=ANY($1::uuid[])', [
      dramaIds,
    ]);
    await query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [dramaIds]);
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [userIds]);
    await query('DELETE FROM identity_challenges WHERE identifier LIKE $1', [
      '%-' + prefix + '@example.test',
    ]);
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=ANY($1::text[])',
      [[...userIds, ...dramaIds, ...uploadIds]],
    );
    await closeRuntime();
    await pool.end();
  }
});

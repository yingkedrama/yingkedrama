import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest, env } from '@shortvideo/runtime';
import type {
  CreatorPricing,
  Page,
  ProductQuote,
  Session,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth } from '../src/services/auth';

test('creator quotes apply only once after authorized review, with safe withdrawal and price history', async () => {
  await connectRuntime();
  const noPayment = async () => {
    throw new Error('Quote review must not charge a payment');
  };
  const app = createApp({
    gateways: {
      stripe: {
        name: 'stripe',
        merchantId: 'quote-fixture',
        environment: 'test',
        create: noPayment,
        lookup: noPayment,
        refund: noPayment,
        hook: noPayment,
        statement: noPayment,
      },
    },
  });
  const owner = randomUUID();
  const other = randomUUID();
  const drama = randomUUID();
  const otherDrama = randomUUID();
  const episode = randomUUID();
  const ownerToken = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const otherToken = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const api = '/admin/api/v1';
  const products = api + '/commerce/products';
  const quotes = products + '/quotes';
  const studio = '/api/v1/creator/studio/dramas/';
  const pricing = studio + drama + '/pricing';
  const otherPricing = studio + otherDrama + '/pricing';
  const operators: string[] = [];
  const price = {
    action: 'price',
    episodeId: null,
    currency: 'CNY',
    amountMinor: 1299,
    saleStatus: 'active',
  } as const;

  function call(
    path: string,
    options: {
      body?: object;
      cookie?: string;
      csrf?: string;
      token?: string;
      key?: string;
    } = {},
  ) {
    return app.fetch(
      new Request('http://api.local' + path, {
        method: options.body ? 'POST' : 'GET',
        headers: {
          origin: env.ADMIN_ORIGIN,
          cookie: options.cookie ?? '',
          'x-csrf-token': options.csrf ?? '',
          'content-type': 'application/json',
          'idempotency-key': options.key ?? randomUUID(),
          ...(options.token
            ? { authorization: 'Bearer ' + options.token }
            : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      }),
      { remoteAddress: '192.0.2.246' },
    );
  }

  async function json<T>(
    response: Promise<Response> | Response,
    status = 200,
  ): Promise<T> {
    const result = await response;
    const data = await result.json();
    assert.equal(result.status, status, JSON.stringify(data));
    return data as T;
  }

  async function login(username: string, password: string) {
    const first = await call(api + '/auth/csrf');
    const { csrfToken } = await json<{ csrfToken: string }>(first);
    const response = await call(api + '/auth/login', {
      cookie: first.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: csrfToken,
      body: { username, password },
    });
    return {
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: (await json<Session>(response)).csrfToken,
    };
  }

  try {
    await initializeAuth();
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true),($2,'registered',true)",
        [owner, other],
      );
      for (const [id, token] of [
        [owner, ownerToken],
        [other, otherToken],
      ] as const)
        await db.query(
          `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
          VALUES($1,$2,$3,'quote test',now()+interval '1 hour',now()+interval '1 hour')`,
          [id, digest(token), digest(randomUUID())],
        );
      await db.query(
        "INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES($1,'报价测试',$2,now()),($3,'其他剧目',$4,now())",
        [drama, owner, otherDrama, other],
      );
      await db.query(
        "INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,1,'测试分集')",
        [episode, drama],
      );
    });

    const admin = await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);
    async function operator(permission: 'commerce:write' | 'content:write') {
      const username = 'quote_' + randomUUID().slice(0, 16);
      const password = randomUUID();
      operators.push(
        (
          await json<{ id: string }>(
            call(api + '/operators', {
              ...admin,
              body: { username, password, permissions: [permission] },
            }),
            201,
          )
        ).id,
      );
      return login(username, password);
    }
    const reviewer = await operator('commerce:write');
    const unprivileged = await operator('content:write');
    const status = () =>
      json<CreatorPricing>(call(pricing, { token: ownerToken }));
    const submit = (body: object, key?: string) =>
      json<{ id: string }>(
        call(pricing, {
          token: ownerToken,
          body,
          ...(key ? { key } : {}),
        }),
        201,
      );
    const decide = (id: string, body = { decision: 'approve' } as object) =>
      call(quotes + '/' + id + '/decision', { ...reviewer, body });
    const withdraw = (id: string) =>
      call(pricing + '/' + id + '/withdraw', { token: ownerToken, body: {} });

    assert.equal((await call(pricing, { token: otherToken })).status, 404);
    assert.equal(
      (await call(pricing, { token: otherToken, body: price })).status,
      404,
    );
    assert.equal(
      (
        await call(otherPricing, {
          token: otherToken,
          body: { ...price, episodeId: episode },
        })
      ).status,
      404,
    );
    assert.equal((await call(quotes, unprivileged)).status, 403);
    assert.equal((await call(quotes, { token: ownerToken })).status, 401);

    const key = randomUUID();
    const [first, replay] = await Promise.all([
      submit(price, key),
      submit(price, key),
    ]);
    assert.deepEqual(first, replay);
    assert.equal(
      (await call(pricing, { token: ownerToken, body: price })).status,
      409,
    );
    assert.equal((await status()).products.length, 0);
    assert.equal(
      (
        await call(otherPricing + '/' + first.id + '/withdraw', {
          token: otherToken,
          body: {},
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call(quotes + '/' + first.id + '/decision', {
          ...unprivileged,
          body: { decision: 'approve' },
        })
      ).status,
      403,
    );
    const pending = await json<Page<ProductQuote>>(call(quotes, reviewer));
    assert.equal(
      pending.items.find((item) => item.id === first.id)?.currentSaleStatus,
      null,
    );

    await json(decide(first.id));
    await json(decide(first.id));
    assert.equal((await withdraw(first.id)).status, 409);
    const initial = (await status()).products[0];
    const initialPrice = initial?.prices[0];
    assert.ok(initial && initialPrice);
    assert.equal(initialPrice.amountMinor, 1299);
    await query(
      `INSERT INTO purchase_orders(user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash)
       VALUES($1,$2,$3,'stripe',$4,'CNY','{}',$5,$6)`,
      [
        other,
        initial.id,
        initialPrice.id,
        initialPrice.amountMinor,
        randomUUID(),
        'a'.repeat(64),
      ],
    );

    const rejected = await submit({ ...price, amountMinor: 1999 });
    assert.equal(
      (await decide(rejected.id, { decision: 'reject', reason: ' ' })).status,
      400,
    );
    await json(
      decide(rejected.id, { decision: 'reject', reason: ' 请补充价格依据 ' }),
    );
    const rejectedRecord = (await status()).quotes.items.find(
      (item) => item.id === rejected.id,
    );
    assert.equal(rejectedRecord?.resolutionNote, '请补充价格依据');
    assert.equal(rejectedRecord?.status, 'rejected');
    assert.equal((await status()).products[0]?.prices[0]?.id, initialPrice.id);

    const withdrawn = await submit({ ...price, amountMinor: 2199 });
    await json(withdraw(withdrawn.id));
    await json(withdraw(withdrawn.id));
    assert.equal((await decide(withdrawn.id)).status, 409);

    const outdated = await submit({ ...price, amountMinor: 2299 });
    await json(
      call(products, {
        ...reviewer,
        body: {
          kind: 'drama',
          dramaId: drama,
          episodeId: null,
          status: 'active',
          currency: 'CNY',
          amountMinor: 1499,
          rowVersion: initial.rowVersion,
        },
      }),
    );
    const oldReview = await json<{ error: { code: string } }>(
      decide(outdated.id),
      409,
    );
    assert.equal(oldReview.error.code, 'QUOTE_OUTDATED');
    await json(withdraw(outdated.id));

    const replacement = await submit({ ...price, amountMinor: 1899 });
    await json(decide(replacement.id));
    const livePrice = (await status()).products[0]?.prices[0];
    assert.equal(livePrice?.amountMinor, 1899);
    assert.notEqual(livePrice?.id, initialPrice.id);
    assert.deepEqual(
      await query(
        'SELECT amount_minor,price_id FROM purchase_orders WHERE product_id=$1',
        [initial.id],
      ),
      [{ amount_minor: 1299, price_id: initialPrice.id }],
    );

    const stop = await submit({
      action: 'sale',
      episodeId: null,
      saleStatus: 'disabled',
    });
    await json(decide(stop.id));
    assert.equal((await status()).products[0]?.status, 'disabled');
    assert.equal((await status()).products[0]?.prices[0]?.id, livePrice?.id);
    const resume = await submit({
      action: 'sale',
      episodeId: null,
      saleStatus: 'active',
    });
    const race = await Promise.all([withdraw(resume.id), decide(resume.id)]);
    assert.deepEqual(
      race.map((response) => response.status).sort(),
      [200, 409],
    );
    const final = await status();
    assert.equal(
      final.products[0]?.status,
      race[0]?.ok ? 'disabled' : 'active',
    );
    assert.equal(final.products[0]?.prices[0]?.id, livePrice?.id);

    assert.equal(final.episodePolicies[episode], 'free');
    const single = await submit({
      ...price,
      episodeId: episode,
      saleStatus: 'disabled',
      accessPolicy: 'paid',
    });
    assert.equal((await status()).episodePolicies[episode], 'free');
    await json(decide(single.id));
    assert.equal((await status()).episodePolicies[episode], 'paid');
    assert.ok(
      (await status()).products.some(
        (item) =>
          item.episodeId === episode && item.prices[0]?.amountMinor === 1299,
      ),
    );
    const free = await submit({
      ...price,
      episodeId: episode,
      saleStatus: 'disabled',
      accessPolicy: 'free',
    });
    await json(decide(free.id));
    const beforeActivation = await status();
    assert.equal(beforeActivation.episodePolicies[episode], 'free');
    const enableSingle = await submit({
      action: 'sale',
      episodeId: episode,
      saleStatus: 'active',
    });
    await json(decide(enableSingle.id));
    assert.equal((await status()).episodePolicies[episode], 'paid');
    const activeSingle = (await status()).products.find(
      (item) => item.episodeId === episode,
    );
    assert.equal(activeSingle?.status, 'active');
    assert.deepEqual(
      activeSingle?.prices,
      beforeActivation.products.find((item) => item.episodeId === episode)
        ?.prices,
    );

    const stopSingle = await submit({
      action: 'sale',
      episodeId: episode,
      saleStatus: 'disabled',
    });
    await json(decide(stopSingle.id));
    assert.equal((await status()).episodePolicies[episode], 'paid');
    await json(
      decide(
        (
          await submit({
            ...price,
            episodeId: episode,
            saleStatus: 'disabled',
            accessPolicy: 'free',
          })
        ).id,
      ),
    );
    const activePrice = await submit({
      ...price,
      episodeId: episode,
      accessPolicy: 'free',
    });
    await json(decide(activePrice.id));
    assert.equal((await status()).episodePolicies[episode], 'paid');

    const locked = await submit({ ...price, amountMinor: 2999 });
    await query('UPDATE users SET creator_enabled=false WHERE id=$1', [owner]);
    assert.equal((await call(pricing, { token: ownerToken })).status, 403);
    assert.equal((await decide(locked.id)).status, 403);
    await json(
      decide(locked.id, { decision: 'reject', reason: '账号暂不可用' }),
    );

    const events = await query<{ action: string }>(
      'SELECT action FROM admin_audit_logs WHERE resource_id IN ($1,$2,$3) ORDER BY action',
      [first.id, rejected.id, withdrawn.id],
    );
    assert.deepEqual(
      events.map((event) => event.action),
      [
        'product_quote.approve',
        'product_quote.reject',
        'product_quote.submit',
        'product_quote.submit',
        'product_quote.submit',
        'product_quote.withdraw',
      ],
    );
  } finally {
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM purchase_orders WHERE user_id=$1 AND product_id IN (SELECT id FROM commerce_products WHERE drama_id=$2)',
        [other, drama],
      );
      await db.query(
        `DELETE FROM admin_audit_logs WHERE admin_user_id=ANY($1::uuid[]) OR creator_user_id=$2
          OR resource_id=ANY($1::text[]) OR resource_id IN (
            SELECT id::text FROM creator_product_quotes WHERE drama_id=$3
            UNION ALL SELECT id::text FROM commerce_products WHERE drama_id=$3
          )`,
        [operators, owner, drama],
      );
      await db.query(
        'DELETE FROM creator_product_quotes WHERE drama_id IN ($1,$2)',
        [drama, otherDrama],
      );
      await db.query(
        'DELETE FROM product_prices WHERE product_id IN (SELECT id FROM commerce_products WHERE drama_id=$1)',
        [drama],
      );
      await db.query('DELETE FROM commerce_products WHERE drama_id=$1', [
        drama,
      ]);
      await db.query(
        "DELETE FROM outbox_events WHERE aggregate_type='episodes' AND aggregate_id=$1",
        [drama],
      );
      await db.query(
        "DELETE FROM cache_generations WHERE domain='episodes' AND entity_key=$1",
        [drama],
      );
      await db.query('DELETE FROM episodes WHERE id=$1', [episode]);
      await db.query('DELETE FROM dramas WHERE id IN ($1,$2)', [
        drama,
        otherDrama,
      ]);
      await db.query('DELETE FROM idempotency_records WHERE actor=$1', [
        'creator:' + owner,
      ]);
      await db.query('DELETE FROM user_sessions WHERE user_id IN ($1,$2)', [
        owner,
        other,
      ]);
      await db.query('DELETE FROM users WHERE id IN ($1,$2)', [owner, other]);
      await db.query('DELETE FROM admin_users WHERE id=ANY($1::uuid[])', [
        operators,
      ]);
    });
    await closeRuntime();
    await pool.end();
  }
});

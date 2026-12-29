import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest, env } from '@shortvideo/runtime';
import type {
  CreatorPricing,
  DramaPricing,
  Page,
  ProductQuote,
  Session,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth } from '../src/services/auth';

test('creator quotes and drama pricing apply only after authorized review and preserve price history', async () => {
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
  const fixtureMedia: { upload: string; asset: string }[] = [];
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
      method?: string;
    } = {},
  ) {
    return app.fetch(
      new Request('http://api.local' + path, {
        method: options.method ?? (options.body ? 'POST' : 'GET'),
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

    await query('UPDATE users SET creator_enabled=true WHERE id=$1', [owner]);
    await query(
      "INSERT INTO episodes (drama_id,episode_no,title) SELECT $1,n,'分集 '||n FROM generate_series(2,12) n",
      [drama],
    );
    const pricesByEpisode = async () =>
      query<{
        id: string;
        episodeNo: number;
        policy: string;
        status: string | null;
        amount: number | null;
      }>(
        `SELECT e.id,e.episode_no AS "episodeNo",e.access_policy AS policy,p.status,r.amount_minor AS amount
         FROM episodes e LEFT JOIN commerce_products p ON p.episode_id=e.id
         LEFT JOIN product_prices r ON r.product_id=p.id AND r.active
         WHERE e.drama_id=$1 AND e.deleted_at IS NULL ORDER BY e.episode_no`,
        [drama],
      );
    const schedule = {
      action: 'schedule',
      pricing: {
        paidFromEpisode: 11,
        currency: 'CNY',
        episodeAmountMinor: 199,
        dramaAmountMinor: 2400,
      },
    };
    const editPricing = products + '/dramas/' + drama + '/pricing';
    const writePricing = (body: object) =>
      call(editPricing, { ...reviewer, method: 'PUT', body });
    assert.equal(await json(call(editPricing, reviewer)), null);
    assert.equal((await call(editPricing, unprivileged)).status, 403);
    assert.equal(
      (await call(pricing, { body: schedule, token: otherToken })).status,
      404,
    );
    assert.equal(
      (
        await call(pricing, {
          body: {
            ...schedule,
            pricing: { ...schedule.pricing, paidFromEpisode: 0 },
          },
          token: ownerToken,
        })
      ).status,
      400,
    );
    const submitted = await submit(schedule);
    assert.equal((await status()).pricing, null);
    assert.equal(
      (await pricesByEpisode()).find((item) => item.episodeNo === 11)?.policy,
      'free',
    );
    assert.deepEqual(
      (await json<Page<ProductQuote>>(call(quotes, reviewer))).items.find(
        (item) => item.id === submitted.id,
      )?.pricing,
      schedule.pricing,
    );
    await json(decide(submitted.id));
    await json(decide(submitted.id));
    const pricingState = await json<DramaPricing>(call(editPricing, reviewer));
    assert.deepEqual(pricingState, { ...schedule.pricing, rowVersion: '1' });
    const after = await pricesByEpisode();
    assert.deepEqual(
      after
        .filter((item) => item.policy === 'paid')
        .map((item) => [item.episodeNo, item.status, item.amount]),
      [
        [11, 'active', 199],
        [12, 'active', 199],
      ],
    );
    assert.equal(after[0]?.status, 'disabled');
    const managed = await status();
    assert.equal(
      managed.products.find((item) => item.kind === 'drama')?.id,
      initial.id,
    );
    assert.deepEqual(
      managed.products
        .find((item) => item.kind === 'drama')
        ?.prices.map((item) => item.amountMinor),
      [2400],
    );
    assert.deepEqual(
      await query(
        'SELECT amount_minor,price_id FROM purchase_orders WHERE product_id=$1',
        [initial.id],
      ),
      [{ amount_minor: 1299, price_id: initialPrice.id }],
    );
    const future = await json<{ id: string; episodeNo: number }>(
      call(studio + drama + '/episodes', {
        token: ownerToken,
        body: { title: '新增的第 13 集' },
      }),
      201,
    );
    assert.equal(future.episodeNo, 13);
    assert.deepEqual((await pricesByEpisode()).at(-1), {
      id: future.id,
      episodeNo: 13,
      policy: 'paid',
      status: 'active',
      amount: 199,
    });
    const legacyOverride = await json<{ error: { code: string } }>(
      call(products + '/episodes/' + future.id, {
        ...reviewer,
        method: 'PUT',
        body: { policy: 'free' },
      }),
      409,
    );
    assert.equal(legacyOverride.error.code, 'DRAMA_PRICING_MANAGED');

    const next = { ...schedule.pricing, episodeAmountMinor: 299 };
    const staleSchedule = await submit({ action: 'schedule', pricing: next });
    const newRule = {
      ...schedule.pricing,
      paidFromEpisode: 12,
      episodeAmountMinor: 350,
    };
    const updated = await json<DramaPricing>(
      writePricing({ pricing: newRule, rowVersion: pricingState.rowVersion }),
    );
    assert.equal(updated.rowVersion, '2');
    assert.equal((await decide(staleSchedule.id)).status, 409);
    await json(withdraw(staleSchedule.id));
    assert.deepEqual(
      (await pricesByEpisode())
        .slice(-3)
        .map((item) => [item.episodeNo, item.policy, item.status]),
      [
        [11, 'free', 'disabled'],
        [12, 'paid', 'active'],
        [13, 'paid', 'active'],
      ],
    );
    const editable = await query<{
      id: string;
      title: string;
      rowVersion: string;
    }>(
      'SELECT id,title,row_version::text AS "rowVersion" FROM episodes WHERE drama_id=$1 ORDER BY episode_no',
      [drama],
    );
    const firstEpisode = editable.shift();
    const lastEpisode = editable.pop();
    assert.ok(firstEpisode && lastEpisode);
    await json(
      call(api + '/dramas/' + drama + '/episodes', {
        ...admin,
        method: 'PATCH',
        body: { episodes: [lastEpisode, ...editable, firstEpisode] },
      }),
    );
    const reordered = await pricesByEpisode();
    assert.deepEqual(reordered[0], {
      id: future.id,
      episodeNo: 1,
      policy: 'free',
      status: 'disabled',
      amount: 350,
    });
    assert.deepEqual(reordered.at(-1), {
      id: episode,
      episodeNo: 13,
      policy: 'paid',
      status: 'active',
      amount: 350,
    });
    const freeRule = {
      paidFromEpisode: null,
      currency: null,
      episodeAmountMinor: null,
      dramaAmountMinor: null,
    };
    const off = await submit({ action: 'schedule', pricing: freeRule });
    await json(decide(off.id));
    assert.ok(
      (await pricesByEpisode()).every(
        (item) => item.policy === 'free' && item.status !== 'active',
      ),
    );
    assert.ok(
      (await status()).products.every((item) => item.status === 'disabled'),
    );

    const original = [];
    for (const n of [10, 11, 12]) {
      const upload = randomUUID();
      const asset = randomUUID();
      const version = randomUUID();
      await transaction(async (db) => {
        await db.query(
          `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at)
           VALUES($1,'video','quote-test',$1::uuid::text,1,1,'verified','test',now()+interval '1 hour')`,
          [upload],
        );
        await db.query(
          "INSERT INTO media_assets(id,upload_session_id,status) VALUES($1,$2,'validated')",
          [asset, upload],
        );
        await db.query(
          "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,1,'test','ready')",
          [version, asset],
        );
        await db.query(
          `UPDATE episodes SET media_asset_id=$3,active_media_version_id=$4,status='published',published_at=now()
           WHERE drama_id=$1 AND episode_no=$2`,
          [drama, n, asset, version],
        );
      });
      fixtureMedia.push({ upload, asset });
      original.push({ n, version, policy: 'free' });
    }
    const currentMedia = () =>
      query<{ n: number; version: string; policy: string }>(
        `SELECT episode_no AS n,active_media_version_id AS version,access_policy AS policy
       FROM episodes WHERE drama_id=$1 AND episode_no BETWEEN 10 AND 12 ORDER BY episode_no`,
        [drama],
      );
    const automatic = await submit(schedule);
    const currentQuote = async () =>
      (await status()).quotes.items.find((quote) => quote.id === automatic.id);
    async function prepare() {
      assert.deepEqual(await json(decide(automatic.id), 202), {
        ok: true,
        preparing: true,
      });
      const [entry] = await query<{ id: string; token: string }>(
        "SELECT id,completion_token AS token FROM paid_media_transitions WHERE quote_id=$1 AND state='pending'",
        [automatic.id],
      );
      assert.ok(entry);
      const candidates = await query<{
        id: string;
        n: number;
        version: string;
      }>(
        `SELECT a.episode_id AS id,e.episode_no AS n,a.new_version AS version FROM paid_media_transition_episodes a
         JOIN episodes e ON e.id=a.episode_id WHERE a.transition_id=$1 ORDER BY n`,
        [entry.id],
      );
      assert.deepEqual(
        candidates.map((candidate) => candidate.n),
        [11, 12],
      );
      const versions = candidates.map(({ version }) => version);
      const complete = (token = entry.token) =>
        call('/internal/paid-media/' + entry.id + '/complete', {
          method: 'POST',
          token,
        });
      return { id: entry.id, candidates, versions, complete };
    }
    async function markReady(versions: string[]) {
      // Same committed media records the worker publishes on successful transcode.
      await transaction(async (db) => {
        await db.query(
          `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec)
           SELECT id,'720p-hls','hls','quote-test',id::text,16,4000,640,360,'h264' FROM unnest($1::uuid[]) id`,
          [versions],
        );
        await db.query(
          `INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count)
           SELECT id,'{}'::jsonb,'#EXTM3U',1 FROM unnest($1::uuid[]) id`,
          [versions],
        );
        await db.query(
          `INSERT INTO media_segment_digests(media_version_id,segment,bytes,sha256)
           SELECT id,'seg00000.ts',16,repeat('0',64) FROM unnest($1::uuid[]) id`,
          [versions],
        );
        await db.query(
          "UPDATE media_versions SET status='ready' WHERE id=ANY($1::uuid[])",
          [versions],
        );
        await db.query(
          "UPDATE transcode_jobs SET status='succeeded',progress=100 WHERE media_version_id=ANY($1::uuid[])",
          [versions],
        );
      });
    }
    const firstBatch = await prepare();
    const [firstCandidate, secondCandidate] = firstBatch.versions;
    assert.ok(firstCandidate && secondCandidate);
    await json(decide(automatic.id), 202);
    assert.equal((await withdraw(automatic.id)).status, 409);
    assert.equal((await firstBatch.complete('')).status, 403);
    await markReady([firstCandidate]);
    assert.equal((await firstBatch.complete()).status, 204);
    assert.deepEqual((await currentQuote())?.mediaPreparation, {
      ready: 1,
      total: 2,
    });
    assert.deepEqual(await currentMedia(), original);
    await query(
      "UPDATE transcode_jobs SET status='failed' WHERE media_version_id=$1",
      [secondCandidate],
    );
    assert.equal((await firstBatch.complete()).status, 204);
    assert.match((await currentQuote())?.mediaFailure ?? '', /转码失败/);
    assert.deepEqual(await currentMedia(), original);

    const transitionPath =
      products + '/dramas/' + drama + '/paid-media-transition';
    const manualBatch = await json<{ id: string }>(
      call(transitionPath, {
        ...admin,
        body: {
          kind: 'rule',
          pricing: schedule.pricing,
          rowVersion: (await status()).pricing?.rowVersion,
        },
      }),
      202,
    );
    const retry = await prepare();
    assert.notEqual(retry.id, firstBatch.id);
    assert.equal(retry.id, manualBatch.id);
    const manualConfirm = await json<{ error: { code: string } }>(
      call(transitionPath + '/' + retry.id + '/confirm', {
        ...admin,
        body: {
          reviews: retry.candidates.map(({ id, version }) => ({
            id,
            versionId: version,
            checks: [true, true, true, true],
          })),
        },
      }),
      409,
    );
    assert.equal(manualConfirm.error.code, 'PAID_TRANSITION_AUTOMATIC');
    await markReady(retry.versions);
    assert.equal((await retry.complete(randomUUID())).status, 204);
    assert.deepEqual(await currentMedia(), original);
    const duplicates = await Promise.all([retry.complete(), retry.complete()]);
    assert.deepEqual(
      duplicates.map((response) => response.status),
      [204, 204],
    );
    assert.deepEqual(await currentMedia(), [
      original[0],
      { n: 11, version: retry.versions[0], policy: 'paid' },
      { n: 12, version: retry.versions[1], policy: 'paid' },
    ]);
    assert.equal((await currentQuote())?.status, 'approved');
    assert.equal((await currentQuote())?.mediaPreparation, null);
    assert.equal((await status()).pricing?.paidFromEpisode, 11);
    assert.deepEqual(
      (await pricesByEpisode())
        .filter((row) => row.policy === 'paid')
        .map((row) => row.amount),
      [199, 199, 199],
    );
  } finally {
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM purchase_orders WHERE user_id=$1 AND product_id IN (SELECT id FROM commerce_products WHERE drama_id=$2)',
        [other, drama],
      );
      await db.query(
        `DELETE FROM admin_audit_logs WHERE admin_user_id=ANY($1::uuid[]) OR creator_user_id=$2
          OR resource_id=ANY($1::uuid[]::text[]) OR resource_id=$3::uuid::text OR resource_id IN (
            SELECT id::text FROM creator_product_quotes WHERE drama_id=$3
            UNION ALL SELECT id::text FROM commerce_products WHERE drama_id=$3
          )`,
        [operators, owner, drama],
      );
      await db.query(
        'DELETE FROM paid_media_transition_episodes WHERE transition_id IN (SELECT id FROM paid_media_transitions WHERE drama_id=$1)',
        [drama],
      );
      await db.query('DELETE FROM paid_media_transitions WHERE drama_id=$1', [
        drama,
      ]);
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
      await db.query(
        "DELETE FROM outbox_events WHERE aggregate_type='media-p2p:episode' AND aggregate_id IN (SELECT id::text FROM episodes WHERE drama_id=$1)",
        [drama],
      );
      await db.query('DELETE FROM episodes WHERE drama_id=$1', [drama]);
      const assets = fixtureMedia.map(({ asset }) => asset);
      for (const table of ['transcode_jobs', 'media_outputs', 'media_hls'])
        await db.query(
          `DELETE FROM ${table} WHERE media_version_id IN (SELECT id FROM media_versions WHERE media_asset_id=ANY($1::uuid[]))`,
          [assets],
        );
      await db.query(
        'DELETE FROM media_versions WHERE media_asset_id=ANY($1::uuid[])',
        [assets],
      );
      await db.query('DELETE FROM media_assets WHERE id=ANY($1::uuid[])', [
        assets,
      ]);
      await db.query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
        fixtureMedia.map(({ upload }) => upload),
      ]);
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

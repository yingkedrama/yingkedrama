import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import {
  digest,
  redis,
  connectRuntime,
  closeRuntime,
} from '@shortvideo/runtime';
import { wrapMediaKey } from '@shortvideo/runtime/media-crypto';
import { commerceService } from '../src/services/commerce';
import { processPaymentInbox } from '../src/services/payment-inbox';
import { processStatements, billDays } from '../src/services/reconciliation';
import {
  createPlayback,
  authorizeMedia,
  renewPlayback,
} from '../src/services/media';
import { createApp } from '../src/app';
import type { Identity } from '../src/services/identity';
import type {
  PaymentGateway,
  PaymentNotification,
  VerifiedPayment,
} from '../src/adapters/payments';
import type { BillRow } from '../src/adapters/bills';

test('durable payment recovery, fenced claims and authoritative encrypted media leases', async (t) => {
  await connectRuntime();
  const prefix = 'security-' + randomUUID();
  const ids = {
    user: randomUUID(),
    asset: randomUUID(),
    drama: randomUUID(),
    upload: randomUUID(),
    media: randomUUID(),
    version: randomUUID(),
    episode: randomUUID(),
    product: randomUUID(),
    price: randomUUID(),
  };
  const orders: string[] = [];
  const transactions = new Map<string, VerifiedPayment>();
  let lookupCount = 0;
  let statement: BillRow[] = [];
  let resolveOrder: string | undefined;
  const gateway: PaymentGateway = {
    name: 'stripe',
    environment: 'test',
    merchantId: prefix,
    create: async () => ({
      kind: 'redirect',
      url: 'https://checkout.stripe.com/test',
    }),
    lookup: async (order) => {
      lookupCount++;
      const result = transactions.get(order.id);
      if (!result) throw new Error('Channel unavailable');
      return { ...result };
    },
    resolveOrder: async () => resolveOrder,
    statement: async () => statement,
    refund: async () => ({ id: 'refund', completed: true }),
    hook: async (raw) => JSON.parse(raw) as PaymentNotification,
  };
  const gateways = { stripe: gateway };
  const commerce = commerceService(gateways);
  const priorEnabled = process.env.PAYMENTS_ENABLED,
    priorDistribution = process.env.PAYMENT_DISTRIBUTION;
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENT_DISTRIBUTION = 'web';
  const sessions: { identity: Identity; bearer: string }[] = [];
  const notification = (order: string, event = randomUUID()) => ({
    eventId: event,
    orderId: order,
  });
  const tokenFrom = (url: string) => new URL(url).pathname.split('/')[2] ?? '';
  async function newOrder(legacy = false) {
    // Orders are independent facts; this direct fixture bypasses duplicate-product UX only.
    const id = randomUUID();
    orders.push(id);
    await query(
      `INSERT INTO purchase_orders(id,user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash,provider,provider_environment,merchant_id) VALUES($1,$2,$3,$4,'stripe',299,'CNY','{"title":"test"}',$5,$6,CASE WHEN $8 THEN NULL ELSE 'stripe' END,CASE WHEN $8 THEN NULL ELSE 'test' END,CASE WHEN $8 THEN NULL ELSE $7 END)`,
      [
        id,
        ids.user,
        ids.product,
        ids.price,
        randomUUID(),
        'a'.repeat(64),
        prefix,
        legacy,
      ],
    );
    transactions.set(id, {
      state: 'paid',
      transactionId: 'pi_' + id,
      amountMinor: 299,
      currency: 'CNY',
      fullyRefunded: false,
    });
    return id;
  }
  async function due() {
    await query(
      'UPDATE payment_inbox SET next_attempt_at=now() WHERE merchant_id=$1',
      [prefix],
    );
  }
  try {
    await query(
      "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','test')",
      [ids.user],
    );
    for (let i = 0; i < 3; i++) {
      const token = randomBytes(32).toString('hex'),
        session = randomUUID();
      await query(
        `INSERT INTO user_sessions(id,user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,$4,'test',now()+interval '15 minutes',now()+interval '30 days')`,
        [
          session,
          ids.user,
          digest(token),
          digest(randomBytes(32).toString('hex')),
        ],
      );
      sessions.push({
        identity: { userId: ids.user, sessionId: session, registered: true },
        bearer: 'Bearer ' + token,
      });
    }
    await query(
      "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name) VALUES($1,'generated','test',$2,'image/png',1,1,1,'test','test')",
      [ids.asset, prefix],
    );
    await query(
      "INSERT INTO dramas(id,title,cover_asset_id,status,published_at) VALUES($1,$2,$3,'published',now())",
      [ids.drama, prefix, ids.asset],
    );
    await query(
      "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at) VALUES($1,'video','test',$2,1,'test',now()+interval '1 hour')",
      [ids.upload, prefix],
    );
    await query(
      'INSERT INTO media_assets(id,upload_session_id) VALUES($1,$2)',
      [ids.media, ids.upload],
    );
    await query(
      "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,1,'test','ready')",
      [ids.version, ids.media],
    );
    await query(
      "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'hls','hls','test',$2,100,9000,240,426,'h264')",
      [ids.version, 'videos/' + prefix + '/index.m3u8'],
    );
    await query(
      `INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg00000.ts\n#EXT-X-ENDLIST',1)`,
      [ids.version, JSON.stringify(wrapMediaKey(randomBytes(16), ids.version))],
    );
    await query(
      "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$2,1,'test',$3,$4,'published',now(),'paid')",
      [ids.episode, ids.drama, ids.media, ids.version],
    );
    await query(
      "INSERT INTO commerce_products(id,kind,drama_id,episode_id,status) VALUES($1,'episode',$2,$3,'active')",
      [ids.product, ids.drama, ids.episode],
    );
    await query(
      "INSERT INTO product_prices(id,product_id,amount_minor,currency) VALUES($1,$2,299,'CNY')",
      [ids.price, ids.product],
    );
    const first = sessions[0];
    assert.ok(first);
    await assert.rejects(
      createPlayback(first.identity, first.bearer, ids.episode),
      { code: 'PURCHASE_REQUIRED' },
    );
    await t.test(
      'notification commits before acknowledgement without lookup; duplicates are single facts',
      async () => {
        const id = await newOrder(),
          event = notification(id),
          raw = JSON.stringify(event),
          before = lookupCount;
        const app = createApp({ gateways });
        const receive = () =>
          app.request('/payments/hooks/stripe', { method: 'POST', body: raw });
        assert.equal((await receive()).status, 200);
        assert.equal((await receive()).status, 200);
        assert.equal(lookupCount, before);
        const rows = await query(
          'SELECT id FROM payment_inbox WHERE merchant_id=$1 AND event_id=$2',
          [prefix, event.eventId],
        );
        assert.equal(rows.length, 1);
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE order_id=$1',
              [id],
            )
          ).length,
          0,
        );
        await processPaymentInbox(gateways);
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE order_id=$1',
              [id],
            )
          ).length,
          1,
        );
        assert.equal(
          (
            await query(
              'SELECT id FROM entitlement_grants WHERE user_id=$1 AND revoked_at IS NULL',
              [ids.user],
            )
          ).length,
          1,
        );
      },
    );
    await t.test(
      'legacy merchant snapshots bind only after authoritative paid facts, then become immutable',
      async () => {
        const id = await newOrder(true);
        const paid = transactions.get(id);
        assert.ok(paid);
        transactions.set(id, { ...paid, state: 'pending' });
        await assert.rejects(commerce.reconcile(id), {
          code: 'LEGACY_MERCHANT_UNVERIFIED',
        });
        transactions.set(id, paid);
        await commerce.reconcile(id);
        const [row] = await query<{ merchant_id: string }>(
          'SELECT merchant_id FROM purchase_orders WHERE id=$1',
          [id],
        );
        assert.equal(row?.merchant_id, prefix);
        await assert.rejects(
          query("UPDATE purchase_orders SET merchant_id='wrong' WHERE id=$1", [
            id,
          ]),
          { code: '23514' },
        );
      },
    );
    await t.test(
      'database failure cannot acknowledge a notification or partially grant a purchase',
      async () => {
        const id = await newOrder(),
          event = notification(id);
        const suffix = randomUUID().replaceAll('-', '');
        const fn = 'security_fault_' + suffix;
        const inboxTrigger = 'inbox_fault_' + suffix;
        const grantTrigger = 'grant_fault_' + suffix;
        // Scoped fault injection: other concurrent fixtures and merchants are unaffected.
        await query(
          `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF to_jsonb(NEW)->>TG_ARGV[0]=TG_ARGV[1] THEN RAISE EXCEPTION 'simulated database failure'; END IF; RETURN NEW; END $$`,
        );
        try {
          await query(
            `CREATE TRIGGER ${inboxTrigger} BEFORE INSERT ON payment_inbox FOR EACH ROW EXECUTE FUNCTION ${fn}('merchant_id','${prefix}')`,
          );
          const app = createApp({ gateways });
          const response = await app.request('/payments/hooks/stripe', {
            method: 'POST',
            body: JSON.stringify(event),
          });
          assert.equal(response.status, 503);
          assert.equal(
            (
              await query(
                'SELECT id FROM payment_inbox WHERE merchant_id=$1 AND event_id=$2',
                [prefix, event.eventId],
              )
            ).length,
            0,
          );
          await query(`DROP TRIGGER ${inboxTrigger} ON payment_inbox`);
          await commerce.hook('stripe', JSON.stringify(event), new Headers());
          await query(
            `CREATE TRIGGER ${grantTrigger} BEFORE INSERT ON entitlement_grants FOR EACH ROW EXECUTE FUNCTION ${fn}('user_id','${ids.user}')`,
          );
          await processPaymentInbox(gateways);
          assert.equal(
            (
              await query(
                'SELECT id FROM payment_transactions WHERE order_id=$1',
                [id],
              )
            ).length,
            0,
          );
          const [pending] = await query<{ status: string }>(
            'SELECT status FROM purchase_orders WHERE id=$1',
            [id],
          );
          assert.equal(pending?.status, 'pending');
          await query(`DROP TRIGGER ${grantTrigger} ON entitlement_grants`);
          await due();
          await processPaymentInbox(gateways);
          assert.equal(
            (
              await query(
                'SELECT id FROM payment_transactions WHERE order_id=$1',
                [id],
              )
            ).length,
            1,
          );
          await assert.rejects(
            query("UPDATE purchase_orders SET status='cancelled' WHERE id=$1", [
              id,
            ]),
            { code: '23514' },
          );
          await assert.rejects(
            query('UPDATE purchase_orders SET amount_minor=1 WHERE id=$1', [
              id,
            ]),
            { code: '23514' },
          );
          await assert.rejects(
            query(
              'DELETE FROM entitlement_grants WHERE transaction_id IN(SELECT id FROM payment_transactions WHERE order_id=$1)',
              [id],
            ),
            { code: '23514' },
          );
        } finally {
          await query(
            `DROP TRIGGER IF EXISTS ${inboxTrigger} ON payment_inbox`,
          );
          await query(
            `DROP TRIGGER IF EXISTS ${grantTrigger} ON entitlement_grants`,
          );
          await query(`DROP FUNCTION ${fn}()`);
        }
      },
    );
    await t.test(
      'expired claims recover after process loss; stale claimant cannot commit',
      async () => {
        const id = await newOrder(),
          event = notification(id),
          stale = randomUUID();
        await commerce.hook('stripe', JSON.stringify(event), new Headers());
        const [row] = await query<{ id: string }>(
          "UPDATE payment_inbox SET status='processing',lease_token=$3,locked_until=now()-interval '1 second',attempts=1 WHERE merchant_id=$1 AND event_id=$2 RETURNING id",
          [prefix, event.eventId, stale],
        );
        assert.ok(row);
        await assert.rejects(
          commerce.reconcile(
            id,
            { ...event, provider: 'stripe' },
            { kind: 'inbox', id: row.id, token: stale },
          ),
          { code: 'STALE_PAYMENT_TASK' },
        );
        await processPaymentInbox(gateways);
        const [done] = await query<{ status: string; attempts: number }>(
          'SELECT status,attempts FROM payment_inbox WHERE id=$1',
          [row.id],
        );
        assert.equal(done?.status, 'succeeded');
        assert.equal(done?.attempts, 2);
      },
    );
    await t.test(
      'mismatch rolls back facts and inbox acknowledgement; merchant snapshots cannot be replaced',
      async () => {
        const id = await newOrder(),
          event = notification(id);
        transactions.set(id, {
          ...(transactions.get(id) as VerifiedPayment),
          amountMinor: 1,
        });
        await commerce.hook('stripe', JSON.stringify(event), new Headers());
        await processPaymentInbox(gateways);
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE order_id=$1',
              [id],
            )
          ).length,
          0,
        );
        const [item] = await query<{ status: string }>(
          'SELECT status FROM payment_inbox WHERE merchant_id=$1 AND event_id=$2',
          [prefix, event.eventId],
        );
        assert.equal(item?.status, 'pending');
        await assert.rejects(
          commerceService({
            stripe: { ...gateway, merchantId: 'wrong' },
          }).reconcile(id),
          { code: 'MERCHANT_MISMATCH' },
        );
        transactions.set(id, {
          ...(transactions.get(id) as VerifiedPayment),
          amountMinor: 299,
        });
        await due();
        await processPaymentInbox(gateways);
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE order_id=$1',
              [id],
            )
          ).length,
          1,
        );
      },
    );
    await t.test(
      'unassociated refund remains durable; refund arriving first wins over later payment',
      async () => {
        const id = await newOrder(),
          paid = transactions.get(id);
        assert.ok(paid?.transactionId);
        const event = {
          eventId: randomUUID(),
          transactionId: paid.transactionId,
          fullRefund: {
            transactionId: paid.transactionId,
            amountMinor: 299,
            currency: 'CNY',
          },
        };
        resolveOrder = undefined;
        await commerce.hook('stripe', JSON.stringify(event), new Headers());
        await processPaymentInbox(gateways);
        let [item] = await query<{ status: string }>(
          'SELECT status FROM payment_inbox WHERE merchant_id=$1 AND event_id=$2',
          [prefix, event.eventId],
        );
        assert.equal(item?.status, 'pending');
        resolveOrder = id;
        await due();
        await processPaymentInbox(gateways);
        await commerce.reconcile(id, {
          ...notification(id),
          provider: 'stripe',
        });
        const [order] = await query<{ status: string }>(
          'SELECT status FROM purchase_orders WHERE id=$1',
          [id],
        );
        assert.equal(order?.status, 'refunded');
        assert.equal(
          (
            await query(
              'SELECT g.id FROM entitlement_grants g JOIN payment_transactions t ON t.id=g.transaction_id WHERE t.order_id=$1 AND g.revoked_at IS NULL',
              [id],
            )
          ).length,
          0,
        );
      },
    );
    await t.test(
      'missing notifications are repaired only after statement and channel agree',
      async () => {
        const id = await newOrder(),
          payment = transactions.get(id);
        assert.ok(payment?.transactionId);
        statement = [
          {
            reference: 'bt_' + id,
            orderId: id,
            transactionId: payment.transactionId,
            amountMinor: 299,
            currency: 'CNY',
            kind: 'payment',
          },
        ];
        await query(
          `INSERT INTO reconciliation_runs(provider,environment,merchant_id,bill_date) VALUES('stripe','test',$1,'2020-01-01')`,
          [prefix],
        );
        await processStatements(gateways);
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE order_id=$1',
              [id],
            )
          ).length,
          1,
        );
      },
    );
    await t.test(
      'guest playback release validates the device and preserves the existing trace event',
      async () => {
        const app = createApp({ gateways });
        const device = await app.request('/api/v1/devices', { method: 'POST' });
        assert.equal(device.status, 201);
        const guest = (await device.json()) as {
          userId: string;
          token: string;
        };
        const episode = randomUUID();
        const event = randomUUID();
        try {
          await query(
            "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$2,2,'guest',$3,$4,'published',now(),'free')",
            [episode, ids.drama, ids.media, ids.version],
          );
          const headers = { authorization: 'Bearer ' + guest.token };
          const response = await app.request('/api/v1/me/playback/' + episode, {
            method: 'POST',
            headers,
          });
          assert.equal(response.status, 200);
          const playback = (await response.json()) as {
            playbackSessionId: string;
            url: string;
          };
          const path =
            '/api/v1/me/playback-sessions/' + playback.playbackSessionId;
          const events = await app.request('/api/v1/me/events', {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify([
              {
                id: event,
                playbackSessionId: playback.playbackSessionId,
                eventType: 'start',
                occurredAt: new Date().toISOString(),
              },
            ]),
          });
          assert.ok(events.ok);
          await app.request(path, {
            method: 'DELETE',
            headers: { authorization: first.bearer },
          });
          await authorizeMedia(tokenFrom(playback.url));
          assert.equal(
            (await app.request(path, { method: 'DELETE', headers })).status,
            200,
          );
          await assert.rejects(authorizeMedia(tokenFrom(playback.url)), {
            code: 'MEDIA_UNAUTHORIZED',
          });
          const trace = playback.playbackSessionId
            .replaceAll('-', '')
            .toUpperCase();
          const rows = await query(
            'SELECT user_id,episode_id FROM playback_events WHERE id=$1 AND playback_session_id=$2::uuid',
            [event, trace],
          );
          assert.deepEqual(rows, [
            { user_id: guest.userId, episode_id: episode },
          ]);
        } finally {
          await query('DELETE FROM playback_events WHERE id=$1', [event]);
          await query('DELETE FROM users WHERE id=$1', [guest.userId]);
          await query('DELETE FROM episodes WHERE id=$1', [episode]);
        }
      },
    );
    await t.test(
      'two devices, replacement, expiry, publication, session revocation and refund are authoritative',
      async () => {
        const second = sessions[1],
          third = sessions[2];
        assert.ok(second && third);
        let a = await createPlayback(first.identity, first.bearer, ids.episode),
          b = await createPlayback(second.identity, second.bearer, ids.episode);
        await assert.rejects(
          createPlayback(third.identity, third.bearer, ids.episode),
          { code: 'PLAYBACK_DEVICE_LIMIT' },
        );
        const app = createApp({ gateways });
        const interrupted = a;
        const release = (authorization: string) =>
          app.request(
            '/api/v1/me/playback-sessions/' + interrupted.playbackSessionId,
            { method: 'DELETE', headers: { authorization } },
          );
        assert.equal((await release(second.bearer)).status, 200);
        await authorizeMedia(tokenFrom(interrupted.url));
        assert.equal((await release(first.bearer)).status, 200);
        assert.equal((await release(first.bearer)).status, 200);
        await assert.rejects(authorizeMedia(tokenFrom(interrupted.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        await assert.rejects(
          renewPlayback(
            first.identity,
            first.bearer,
            interrupted.playbackSessionId,
          ),
          { code: 'MEDIA_UNAUTHORIZED' },
        );
        await authorizeMedia(tokenFrom(b.url));
        a = await createPlayback(first.identity, first.bearer, ids.episode);
        assert.notEqual(a.playbackSessionId, interrupted.playbackSessionId);
        const old = a;
        a = await createPlayback(first.identity, first.bearer, ids.episode);
        await assert.rejects(authorizeMedia(tokenFrom(old.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        await authorizeMedia(tokenFrom(a.url));
        await renewPlayback(first.identity, first.bearer, a.playbackSessionId);
        await query("UPDATE dramas SET status='offline' WHERE id=$1", [
          ids.drama,
        ]);
        await assert.rejects(authorizeMedia(tokenFrom(a.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        await assert.rejects(
          renewPlayback(first.identity, first.bearer, a.playbackSessionId),
          { code: 'MEDIA_UNAUTHORIZED' },
        );
        await query("UPDATE dramas SET status='published' WHERE id=$1", [
          ids.drama,
        ]);
        await query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [
          second.identity.sessionId,
        ]);
        await assert.rejects(authorizeMedia(tokenFrom(b.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        await query(
          "UPDATE playback_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",
          [a.playbackSessionId],
        );
        await assert.rejects(authorizeMedia(tokenFrom(a.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        a = await createPlayback(first.identity, first.bearer, ids.episode);
        for (const id of orders) {
          const value = transactions.get(id);
          if (value) {
            transactions.set(id, { ...value, fullyRefunded: true });
            await commerce.reconcile(id);
          }
        }
        await assert.rejects(authorizeMedia(tokenFrom(a.url)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
        await assert.rejects(authorizeMedia('0'.repeat(64)), {
          code: 'MEDIA_UNAUTHORIZED',
        });
      },
    );
    await t.test(
      'Redis failure closes authentication, new playback and order entry points',
      async () => {
        redis.disconnect();
        const app = createApp({ gateways });
        for (const [path, method] of [
          ['/api/v1/auth/login', 'POST'],
          ['/api/v1/me/playback/' + ids.episode, 'GET'],
          ['/api/v1/commerce/orders', 'POST'],
        ] as const) {
          const response = await app.request(path, {
            method,
            headers: { authorization: first.bearer },
            ...(method === 'POST' ? { body: '{}' } : {}),
          });
          assert.equal(response.status, 503);
        }
      },
    );
  } finally {
    if (priorEnabled === undefined) delete process.env.PAYMENTS_ENABLED;
    else process.env.PAYMENTS_ENABLED = priorEnabled;
    if (priorDistribution === undefined)
      delete process.env.PAYMENT_DISTRIBUTION;
    else process.env.PAYMENT_DISTRIBUTION = priorDistribution;
    await query(
      'DELETE FROM reconciliation_issues WHERE inbox_id IN(SELECT id FROM payment_inbox WHERE merchant_id=$1) OR run_id IN(SELECT id FROM reconciliation_runs WHERE merchant_id=$1)',
      [prefix],
    );
    await query('DELETE FROM payment_inbox WHERE merchant_id=$1', [prefix]);
    await query('DELETE FROM reconciliation_runs WHERE merchant_id=$1', [
      prefix,
    ]);
    await transaction(async (db) => {
      await db.query('DELETE FROM entitlement_grants WHERE user_id=$1', [
        ids.user,
      ]);
      await db.query('DELETE FROM refunds WHERE order_id=ANY($1::uuid[])', [
        orders,
      ]);
      await db.query(
        'DELETE FROM payment_events WHERE order_id=ANY($1::uuid[])',
        [orders],
      );
      await db.query(
        'DELETE FROM payment_transactions WHERE order_id=ANY($1::uuid[])',
        [orders],
      );
      await db.query('DELETE FROM purchase_orders WHERE id=ANY($1::uuid[])', [
        orders,
      ]);
    });
    await query('DELETE FROM product_prices WHERE id=$1', [ids.price]);
    await query('DELETE FROM commerce_products WHERE id=$1', [ids.product]);
    await query('DELETE FROM playback_sessions WHERE user_id=$1', [ids.user]);
    await query('DELETE FROM episodes WHERE id=$1', [ids.episode]);
    await query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
    await query('DELETE FROM media_hls WHERE media_version_id=$1', [
      ids.version,
    ]);
    await query('DELETE FROM media_outputs WHERE media_version_id=$1', [
      ids.version,
    ]);
    await query('DELETE FROM media_versions WHERE id=$1', [ids.version]);
    await query('DELETE FROM media_assets WHERE id=$1', [ids.media]);
    await query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
    await query('DELETE FROM operation_assets WHERE id=$1', [ids.asset]);
    await query('DELETE FROM users WHERE id=$1', [ids.user]);
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=ANY($1::text[])',
      [orders],
    );
    await closeRuntime();
    await pool.end();
  }
});

test('bill dates respect Shanghai 11:00 and Stripe UTC boundaries', () => {
  assert.deepEqual(billDays('wechat', new Date('2026-11-26T02:59:59Z')), []);
  assert.equal(
    billDays('wechat', new Date('2026-11-26T03:00:00Z'))[0],
    '2026-11-25',
  );
  assert.equal(
    billDays('stripe', new Date('2026-11-26T03:00:00Z'))[0],
    '2026-11-25',
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import { connectRuntime, closeRuntime, env } from '@shortvideo/runtime';
import { permissions, zpaySettingsInput } from '@shortvideo/contracts';
import type {
  Actor,
  ZpaySettings,
  ZpaySettingsInput,
} from '@shortvideo/contracts';
import { zpayGateway, zpaySign } from '../src/adapters/zpay';
import type { ZpayConfig } from '../src/adapters/zpay';
import type { GatewayOrder } from '../src/adapters/payments';
import { runtimeGateways } from '../src/adapters/runtime-payments';
import { commerceService } from '../src/services/commerce';
import { processPaymentInbox } from '../src/services/payment-inbox';
import { ApiError } from '../src/errors';
import { createApp } from '../src/app';
import { initializeAuth } from '../src/services/auth';
import {
  encryptPaymentKey,
  decryptPaymentKey,
  saveZpaySettings,
} from '../src/services/payment-settings';

const config: ZpayConfig = {
  pid: 'fixture123',
  key: 'test-merchant-secret',
  publicBaseUrl: 'https://payments.example.test',
  alipayEnabled: true,
  wechatEnabled: true,
  alipayCid: '123,456',
  wechatCid: '789',
};
const order: GatewayOrder = {
  id: randomUUID(),
  title: '测试剧 · 整剧',
  amountMinor: 299,
  currency: 'CNY',
  method: 'zpay_alipay',
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
function notification(
  id: string,
  pid = config.pid,
  key = config.key,
  money = '2.99',
) {
  const values = {
    pid,
    type: 'alipay',
    money,
    name: '测试剧 & 购买',
    out_trade_no: id.replaceAll('-', ''),
    trade_no: 'tx_' + id,
    trade_status: 'TRADE_SUCCESS',
  };
  return new URLSearchParams({
    ...values,
    sign: zpaySign(values, key),
    sign_type: 'MD5',
  }).toString();
}
test('ZPAY signature, checkout, merchant and amount validation follow the protocol', async () => {
  const input = {
    z: '中文 空格&=',
    a: '1',
    empty: '',
    sign: 'ignored',
    sign_type: 'ignored',
  };
  assert.equal(
    zpaySign(input, 'secret'),
    createHash('md5').update('a=1&z=中文 空格&=secret').digest('hex'),
  );
  const gateway = zpayGateway(
    { ...config, wechatEnabled: false },
    async (url) => {
      const parsed = new URL(String(url));
      assert.equal(parsed.origin, 'https://zpayz.cn');
      assert.equal(parsed.searchParams.get('act'), 'order');
      assert.equal(
        parsed.searchParams.get('out_trade_no'),
        order.id.replaceAll('-', ''),
      );
      return Response.json({
        code: 1,
        pid: config.pid,
        type: 'alipay',
        money: '2.99',
        status: 1,
        trade_no: 'tx_' + order.id,
        out_trade_no: order.id.replaceAll('-', ''),
      });
    },
  );
  assert.deepEqual(gateway.enabledMethods, ['zpay_alipay']);
  await assert.rejects(gateway.create({ ...order, method: 'zpay_wechat' }), {
    code: 'PAYMENT_NOT_CONFIGURED',
  });
  const checkout = await gateway.create(order);
  const url = new URL(checkout.url ?? '');
  assert.equal(url.origin + url.pathname, 'https://zpayz.cn/submit.php');
  assert.equal(url.searchParams.get('cid'), '123,456');
  assert.equal(url.searchParams.get('money'), '2.99');
  assert.equal(
    url.searchParams.get('notify_url'),
    'https://payments.example.test/payments/hooks/zpay',
  );
  assert.equal(url.searchParams.get('key'), null);
  assert.equal((await gateway.lookup(order)).amountMinor, 299);
  const raw = notification(order.id);
  assert.equal((await gateway.hook(raw, new Headers()))?.orderId, order.id);
  await assert.rejects(
    gateway.hook(raw.replace('money=2.99', 'money=0.01'), new Headers()),
  );
  await assert.rejects(gateway.hook(raw + '&pid=other', new Headers()));
  await assert.rejects(
    gateway.hook(notification(order.id, 'other'), new Headers()),
  );
  await assert.rejects(gateway.create({ ...order, currency: 'USD' }));
  await assert.rejects(gateway.lookup({ ...order, amountMinor: 1 }));
  await assert.rejects(gateway.lookup(order, 'unrelated-transaction'));
  assert.equal(
    zpaySettingsInput.safeParse({ publicBaseUrl: 'http://unsafe' }).success,
    false,
  );
});

test('ZPAY decodes JSON strings once and rejects failed or malformed lookups', async () => {
  const response = {
    code: '1',
    pid: config.pid,
    type: 'alipay',
    money: '2.99',
    status: '0',
    trade_no: 'tx_' + order.id,
    out_trade_no: order.id.replaceAll('-', ''),
  };
  let payload: unknown = JSON.stringify(response);
  const gateway = zpayGateway(config, async () => Response.json(payload));
  assert.equal((await gateway.lookup(order)).state, 'pending');
  payload = JSON.stringify({ ...response, status: 0, trade_no: null });
  assert.deepEqual(await gateway.lookup(order), {
    state: 'pending',
    amountMinor: 299,
    currency: 'CNY',
    fullyRefunded: false,
  });
  await assert.rejects(gateway.lookup({ ...order, amountMinor: 1 }), {
    code: 'PAYMENT_INVALID',
  });
  payload = JSON.stringify({ ...response, status: 1, trade_no: null });
  await assert.rejects(gateway.lookup(order), {
    code: 'ZPAY_INVALID_RESPONSE',
  });
  payload = JSON.stringify({ ...response, status: '1' });
  assert.equal((await gateway.lookup(order)).state, 'paid');
  payload = JSON.stringify({ code: 0, msg: '请传入订单号或者交易号' });
  await assert.rejects(gateway.lookup(order), { code: 'ZPAY_ORDER_NOT_FOUND' });
  payload = JSON.stringify({ ...response, status: '2' });
  await assert.rejects(gateway.lookup(order), {
    code: 'ZPAY_INVALID_RESPONSE',
  });
  payload = '<html>not a provider response</html>';
  await assert.rejects(gateway.lookup(order), {
    code: 'ZPAY_INVALID_RESPONSE',
  });
});

test('ZPAY admin configuration, durable notifications, merchant switching and refund uncertainty', async (t) => {
  await connectRuntime();
  const configurationLock = await pool.connect();
  await configurationLock.query(
    "SELECT pg_advisory_lock(hashtextextended('payment-settings-tests',0))",
  );
  await initializeAuth();
  const prefix = randomUUID();
  const ids = {
    user: randomUUID(),
    drama: randomUUID(),
    episode: randomUUID(),
    product: randomUUID(),
    price: randomUUID(),
  };
  const orders: string[] = [];
  const actor: Actor = {
    id: 'system_admin',
    username: 'admin',
    role: 'system_admin',
    permissions: [...permissions],
  };
  const [priorSettings] = await query(
    'SELECT * FROM zpay_settings WHERE singleton',
  );
  const before = new Map(
    [
      'PAYMENTS_ENABLED',
      'PAYMENT_DISTRIBUTION',
      'PAYMENT_CONFIG_ENCRYPTION_KEY',
      'PAYMENT_CONFIG_ENCRYPTION_KEY_FILE',
    ].map((k) => [k, process.env[k]]),
  );
  process.env.PAYMENT_CONFIG_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  delete process.env.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE;
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENT_DISTRIBUTION = 'web';
  const pid = 'fixture' + prefix.replaceAll('-', '');
  const secondPid = pid + 'next';
  const app = createApp();
  let cookie = '',
    csrf = '';
  const call = (
    path: string,
    method = 'GET',
    body?: unknown,
    extra: Record<string, string> = {},
  ) =>
    app.fetch(
      new Request('http://local' + path, {
        method,
        headers: {
          cookie,
          'x-csrf-token': csrf,
          origin: env.ADMIN_ORIGIN,
          'content-type': 'application/json',
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { remoteAddress: prefix },
    );
  let settings: ZpaySettings;
  const input = (
    overrides: Partial<ZpaySettingsInput> = {},
  ): ZpaySettingsInput => ({
    rowVersion:
      settings?.rowVersion ??
      (priorSettings?.row_version ? String(priorSettings.row_version) : '0'),
    pid,
    key: config.key,
    publicBaseUrl: config.publicBaseUrl,
    alipayEnabled: true,
    wechatEnabled: false,
    alipayCid: '',
    wechatCid: '',
    ...overrides,
  });
  let lookupMoney = '2.99';
  let lookupError = false;
  let lookupPaid = true;
  let refundCalls = 0;
  let refundSucceeds = false;
  t.mock.method(
    globalThis,
    'fetch',
    async (url: string | URL | Request, options?: RequestInit) => {
      const parsed = new URL(String(url));
      assert.equal(parsed.origin, 'https://zpayz.cn');
      if (options?.method === 'POST') {
        refundCalls++;
        if (refundSucceeds) return Response.json({ code: 1 });
        throw new Error('Lost channel response');
      }
      if (lookupError)
        return Response.json(
          JSON.stringify({ code: 0, msg: '请传入订单号或者交易号' }),
        );
      const reply = {
        code: 1,
        pid: parsed.searchParams.get('pid'),
        type: 'alipay',
        money: lookupMoney,
        out_trade_no: parsed.searchParams.get('out_trade_no'),
        trade_no: lookupPaid
          ? 'tx_' +
            orders.find(
              (id) =>
                id.replaceAll('-', '') ===
                parsed.searchParams.get('out_trade_no'),
            )
          : null,
        status: lookupPaid ? 1 : 0,
      };
      return Response.json(JSON.stringify(reply));
    },
  );
  try {
    await t.test(
      'encrypted secrets are bound to merchant; anonymous, operator and CSRF requests are denied',
      async () => {
        const wrapped = encryptPaymentKey(pid, config.key);
        assert.equal(decryptPaymentKey(pid, wrapped), config.key);
        assert.throws(() => decryptPaymentKey(secondPid, wrapped));
        assert.equal(
          (await call('/admin/api/v1/commerce/settings/zpay')).status,
          401,
        );
        const seed = await call('/admin/api/v1/auth/csrf');
        cookie = seed.headers.get('set-cookie')?.split(';')[0] ?? '';
        csrf = ((await seed.json()) as { csrfToken: string }).csrfToken;
        const login = await call('/admin/api/v1/auth/login', 'POST', {
          username: env.ADMIN_USERNAME,
          password: env.ADMIN_PASSWORD,
        });
        assert.equal(login.status, 200);
        cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
        csrf = ((await login.json()) as { csrfToken: string }).csrfToken;
        const response = await call('/admin/api/v1/commerce/settings/zpay');
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        settings = (await response.json()) as ZpaySettings;
        assert.equal(
          (
            await call('/admin/api/v1/commerce/settings/zpay', 'PUT', input(), {
              'x-csrf-token': 'wrong',
            })
          ).status,
          403,
        );
        const saved = await call(
          '/admin/api/v1/commerce/settings/zpay',
          'PUT',
          input(),
        );
        assert.equal(saved.status, 200);
        settings = (await saved.json()) as ZpaySettings;
        assert.equal(settings.hasKey, true);
        assert.equal(settings.alipayEnabled, true);
        assert.equal(settings.wechatEnabled, false);
        assert.ok(!JSON.stringify(settings).includes(config.key));
        const [stored] = await query(
          'SELECT encrypted_key FROM zpay_accounts WHERE pid=$1',
          [pid],
        );
        assert.ok(!JSON.stringify(stored).includes(config.key));
        assert.equal(
          (
            await call(
              '/admin/api/v1/commerce/settings/zpay',
              'PUT',
              input({ rowVersion: '0' }),
            )
          ).status,
          409,
        );
        // Mounted subrouter must enforce the role even with all commerce permissions.
        const { Hono } = await import('hono');
        const { adminCommerceRoutes } = await import('../src/routes/commerce');
        const restricted = new Hono<{
          Variables: import('../src/routes/admin').Variables;
        }>();
        restricted.use('*', async (c, next) => {
          c.set('session', {
            actor: { ...actor, id: randomUUID(), role: 'operator' },
            csrfToken: 'test',
          });
          await next();
        });
        restricted.route('/', adminCommerceRoutes({}));
        restricted.onError((error, c) =>
          c.json(
            { error: 'denied' },
            error instanceof ApiError ? error.status : 503,
          ),
        );
        assert.equal((await restricted.request('/settings/zpay')).status, 403);
        assert.equal(
          (
            await restricted.request('/settings/zpay', {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(input()),
            })
          ).status,
          403,
        );
      },
    );
    await query(
      "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','ZPAY test')",
      [ids.user],
    );
    await query(
      "INSERT INTO dramas(id,title,status) VALUES($1,'ZPAY test','draft')",
      [ids.drama],
    );
    await query(
      "INSERT INTO episodes(id,drama_id,episode_no,title,access_policy) VALUES($1,$2,1,'ZPAY test','paid')",
      [ids.episode, ids.drama],
    );
    await query(
      "INSERT INTO commerce_products(id,kind,drama_id,episode_id,status) VALUES($1,'episode',$2,$3,'active')",
      [ids.product, ids.drama, ids.episode],
    );
    await query(
      "INSERT INTO product_prices(id,product_id,amount_minor,currency) VALUES($1,$2,299,'CNY')",
      [ids.price, ids.product],
    );
    const source = runtimeGateways(),
      service = commerceService(source);
    const newOrder = async () => {
      const id = randomUUID();
      orders.push(id);
      await query(
        `INSERT INTO purchase_orders(id,user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash,provider,provider_environment,merchant_id) VALUES($1,$2,$3,$4,'zpay_alipay',299,'CNY','{"title":"ZPAY test"}',$5,$6,'zpay','live',$7)`,
        [
          id,
          ids.user,
          ids.product,
          ids.price,
          randomUUID(),
          'a'.repeat(64),
          pid,
        ],
      );
      return id;
    };
    await t.test(
      'checkout methods are filtered while existing orders can be reconciled after methods or merchants change',
      async () => {
        assert.ok((await service.methods()).methods.includes('zpay_alipay'));
        assert.ok(!(await service.methods()).methods.includes('zpay_wechat'));
        const id = await newOrder();
        lookupPaid = false;
        const pending = await call(
          '/admin/api/v1/commerce/orders/' + id + '/reconcile',
          'POST',
        );
        assert.equal(pending.status, 200);
        assert.equal((await pending.json()).status, 'pending');
        const resumed = await service.resume(
          { userId: ids.user, registered: true, sessionId: 'test' },
          id,
        );
        assert.ok(resumed?.url);
        assert.equal(
          new URL(resumed.url).searchParams.get('out_trade_no'),
          id.replaceAll('-', ''),
        );
        const [unsettled] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM payment_transactions WHERE order_id=$1',
          [id],
        );
        assert.equal(unsettled?.n, 0);
        lookupPaid = true;
        lookupError = true;
        const lookup = await call(
          '/admin/api/v1/commerce/orders/' + id + '/reconcile',
          'POST',
        );
        assert.equal(lookup.status, 502);
        assert.equal(
          ((await lookup.json()) as { error: { code: string } }).error.code,
          'ZPAY_ORDER_NOT_FOUND',
        );
        lookupError = false;
        await assert.rejects(
          service.hook(
            'zpay',
            notification(id, pid, config.key, '0.01'),
            new Headers(),
          ),
        );
        const raw = notification(id, pid);
        for (let i = 0; i < 2; i++) {
          const response = await call('/payments/hooks/zpay?' + raw);
          assert.equal(response.status, 200);
          assert.equal(await response.text(), 'success');
          assert.equal(response.headers.get('cache-control'), 'no-store');
        }
        const [inbox] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM payment_inbox WHERE merchant_id=$1',
          [pid],
        );
        assert.equal(inbox?.n, 1);
        const [noGrant] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM entitlement_grants WHERE user_id=$1',
          [ids.user],
        );
        assert.equal(noGrant?.n, 0);
        lookupMoney = '0.01';
        await assert.rejects(service.reconcile(id));
        lookupMoney = '2.99';
        settings = await saveZpaySettings(
          actor,
          prefix,
          input({ alipayEnabled: false }),
        );
        assert.equal(settings.enabled, false);
        assert.ok(!(await service.methods()).methods.includes('zpay_alipay'));
        await assert.rejects(
          service.resume(
            { userId: ids.user, registered: true, sessionId: 'test' },
            id,
          ),
          { code: 'PAYMENT_NOT_CONFIGURED' },
        );
        settings = await saveZpaySettings(
          actor,
          prefix,
          input({ pid: secondPid, enabled: false }),
        );
        assert.ok((await service.methods()).methods.includes('zpay_alipay'));
        await assert.rejects(
          service.resume(
            { userId: ids.user, registered: true, sessionId: 'test' },
            id,
          ),
        );
        const storeDistribution = process.env.PAYMENT_DISTRIBUTION;
        process.env.PAYMENT_DISTRIBUTION = 'app_store';
        assert.ok((await service.methods()).methods.includes('zpay_alipay'));
        process.env.PAYMENT_DISTRIBUTION = storeDistribution;
        await processPaymentInbox(source);
        const [paid] = await query<{ status: string }>(
          'SELECT status FROM purchase_orders WHERE id=$1',
          [id],
        );
        assert.equal(paid?.status, 'paid');
        await service.reconcile(id);
        const [grant] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM entitlement_grants WHERE user_id=$1',
          [ids.user],
        );
        assert.equal(grant?.n, 1);
      },
    );
    await t.test(
      'unknown refund result is claimed before sending and cannot be resent by concurrent retries',
      async () => {
        const id = orders[0];
        assert.ok(id);
        const attempts = await Promise.allSettled([
          service.refund(actor, prefix, id, 'ZPAY test refund'),
          service.refund(actor, prefix, id, 'ZPAY concurrent refund'),
        ]);
        assert.ok(attempts.every((result) => result.status === 'rejected'));
        await assert.rejects(service.retryRefund(id));
        assert.equal(refundCalls, 1);
        const [attempt] = await query<{ status: string }>(
          `SELECT a.status FROM zpay_refund_attempts a JOIN refunds r ON r.id=a.refund_id WHERE r.order_id=$1`,
          [id],
        );
        assert.equal(attempt?.status, 'attention');
      },
    );
    await t.test(
      'successful full refund revokes only its source and repeated reconciliation cannot restore it',
      async () => {
        refundSucceeds = true;
        const id = await newOrder();
        await service.reconcile(id);
        await service.refund(actor, prefix, id, 'ZPAY successful refund');
        await service.refund(actor, prefix, id, 'ZPAY repeated refund');
        assert.equal(refundCalls, 2);
        await service.reconcile(id);
        const [record] = await query<{ status: string; revoked: boolean }>(
          `SELECT o.status,(g.revoked_at IS NOT NULL) AS revoked FROM purchase_orders o JOIN payment_transactions t ON t.order_id=o.id JOIN entitlement_grants g ON g.transaction_id=t.id WHERE o.id=$1`,
          [id],
        );
        assert.equal(record?.status, 'refunded');
        assert.equal(record.revoked, true);
      },
    );
  } finally {
    t.mock.restoreAll();
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM reconciliation_issues WHERE inbox_id IN(SELECT id FROM payment_inbox WHERE merchant_id=ANY($1::text[]))',
        [[pid, secondPid]],
      );
      await db.query(
        'DELETE FROM payment_inbox WHERE merchant_id=ANY($1::text[])',
        [[pid, secondPid]],
      );
      await db.query(
        'DELETE FROM zpay_refund_attempts WHERE refund_id IN(SELECT id FROM refunds WHERE order_id=ANY($1::uuid[]))',
        [orders],
      );
      await db.query(
        "DELETE FROM security_alerts WHERE code='ZPAY_REFUND_UNCERTAIN' AND reference IN(SELECT id::text FROM refunds WHERE order_id=ANY($1::uuid[]))",
        [orders],
      );
      await db.query('DELETE FROM refunds WHERE order_id=ANY($1::uuid[])', [
        orders,
      ]);
      await db.query(
        'DELETE FROM payment_events WHERE order_id=ANY($1::uuid[])',
        [orders],
      );
      await db.query('DELETE FROM entitlement_grants WHERE user_id=$1', [
        ids.user,
      ]);
      await db.query(
        'DELETE FROM payment_transactions WHERE order_id=ANY($1::uuid[])',
        [orders],
      );
      await db.query('DELETE FROM purchase_orders WHERE id=ANY($1::uuid[])', [
        orders,
      ]);
      await db.query('DELETE FROM zpay_settings');
      if (priorSettings)
        await db.query(
          'INSERT INTO zpay_settings SELECT * FROM json_populate_record(NULL::zpay_settings,$1)',
          [JSON.stringify(priorSettings)],
        );
      await db.query('DELETE FROM zpay_accounts WHERE pid=ANY($1::text[])', [
        [pid, secondPid],
      ]);
      await db.query('DELETE FROM product_prices WHERE id=$1', [ids.price]);
      await db.query('DELETE FROM commerce_products WHERE id=$1', [
        ids.product,
      ]);
      await db.query('DELETE FROM episodes WHERE id=$1', [ids.episode]);
      await db.query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
      await db.query('DELETE FROM users WHERE id=$1', [ids.user]);
      await db.query(
        "DELETE FROM admin_audit_logs WHERE request_id=$1 OR (action='payment.settings' AND resource_id=ANY($2::text[]))",
        [prefix, [pid, secondPid]],
      );
    });
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await closeRuntime();
    await configurationLock.query(
      "SELECT pg_advisory_unlock(hashtextextended('payment-settings-tests',0))",
    );
    configurationLock.release();
    await pool.end();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import { connectRuntime, closeRuntime } from '@shortvideo/runtime';
import {
  permissions,
  paymentConfigFields,
  paymentChannelInput,
} from '@shortvideo/contracts';
import type {
  Actor,
  PaymentChannelInput,
  PaymentChannelName,
} from '@shortvideo/contracts';
import type {
  GatewaySelection,
  GatewaySource,
  GatewayOrder,
} from '../src/adapters/payments';
import { resolveGateways } from '../src/adapters/payments';
import {
  savePaymentChannel,
  readPaymentChannels,
} from '../src/services/payment-channels';
import { channelConfigs } from '../src/repositories/payment-settings';
import { runtimeGateways } from '../src/adapters/runtime-payments';
import { commerceService } from '../src/services/commerce';
import { processPaymentInbox } from '../src/services/payment-inbox';
import { createApp } from '../src/app';
import { adminCommerceRoutes } from '../src/routes/commerce';
import { ApiError } from '../src/errors';
import { Hono } from 'hono';
import Stripe from 'stripe';

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const actor: Actor = {
  id: 'system_admin',
  username: 'admin',
  role: 'system_admin',
  permissions: [...permissions],
};
const credentials: Record<PaymentChannelName, Record<string, string>> = {
  stripe: {
    STRIPE_ACCOUNT_ID: 'acct_fixturefirst',
    STRIPE_SECRET_KEY: 'sk_test_fixturefirst',
    STRIPE_WEBHOOK_SECRET: 'whsec_fixturefirst',
  },
  alipay: {
    ALIPAY_APP_ID: 'alipayapp',
    ALIPAY_SELLER_ID: 'alipayseller',
    ALIPAY_PRIVATE_KEY: keys.privateKey,
    ALIPAY_PUBLIC_KEY: keys.publicKey,
  },
  wechat: {
    WECHAT_MCH_ID: 'wxmerchant',
    WECHAT_APP_ID: 'wxapp',
    WECHAT_CERT_SERIAL: 'certserial',
    WECHAT_PLATFORM_KEY_ID: 'pubserial',
    WECHAT_PRIVATE_KEY: keys.privateKey,
    WECHAT_PLATFORM_PUBLIC_KEY: keys.publicKey,
    WECHAT_API_V3_KEY: '0123456789abcdef0123456789abcdef',
  },
};
const input = (
  provider: PaymentChannelName,
  rowVersion = '0',
): PaymentChannelInput => ({
  rowVersion,
  environment: provider === 'wechat' ? 'live' : 'test',
  publicBaseUrl: 'https://payments.example.test',
  fields: credentials[provider],
  applePayEnabled: true,
  googlePayEnabled: false,
});
test('unified payment channels preserve secrets, live configuration, merchant snapshots and signed callbacks', async (t) => {
  await connectRuntime();
  const configurationLock = await pool.connect();
  await configurationLock.query(
    "SELECT pg_advisory_lock(hashtextextended('payment-settings-tests',0))",
  );
  const prefix = randomUUID();
  const original = await query('SELECT * FROM payment_channel_settings');
  const versions: string[] = [];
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
  const before = new Map(
    [
      'PAYMENTS_ENABLED',
      'PAYMENT_DISTRIBUTION',
      'STRIPE_APPLE_PAY_ENABLED',
      'STRIPE_GOOGLE_PAY_ENABLED',
    ].map((k) => [k, process.env[k]]),
  );
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENT_DISTRIBUTION = 'web';
  process.env.STRIPE_APPLE_PAY_ENABLED = 'false';
  process.env.STRIPE_GOOGLE_PAY_ENABLED = 'false';
  const base = runtimeGateways();
  const seen: {
    action: string;
    configurationId: string | undefined;
    merchantId: string;
  }[] = [];
  let latestOrder = '';
  const source: GatewaySource = async (selection?: GatewaySelection) => {
    const gateways = await resolveGateways(base, selection);
    const stripe = gateways.stripe;
    if (stripe) {
      stripe.create = async (order: GatewayOrder) => {
        latestOrder = order.id;
        seen.push({
          action: 'create',
          configurationId: stripe.configurationId,
          merchantId: stripe.merchantId,
        });
        return { kind: 'redirect', url: 'https://checkout.stripe.com/fixture' };
      };
      stripe.lookup = async (order) => {
        seen.push({
          action: 'lookup',
          configurationId: stripe.configurationId,
          merchantId: stripe.merchantId,
        });
        return {
          state: 'paid',
          transactionId: 'tx_' + order.id,
          amountMinor: order.amountMinor,
          currency: order.currency,
          fullyRefunded: false,
        };
      };
      stripe.refund = async () => {
        seen.push({
          action: 'refund',
          configurationId: stripe.configurationId,
          merchantId: stripe.merchantId,
        });
        return { id: 'refund_fixture', completed: true };
      };
    }
    return gateways;
  };
  const service = commerceService(source);
  async function save(
    provider: PaymentChannelName,
    values: PaymentChannelInput,
  ) {
    const overview = await savePaymentChannel(actor, prefix, provider, values);
    versions.push(
      ...(await channelConfigs())
        .map((r) => r.id)
        .filter(
          (id) =>
            !versions.includes(id) &&
            !original.some((r) => r.configuration_id === id),
        ),
    );
    return overview;
  }
  try {
    await query('DELETE FROM payment_channel_settings');
    await t.test(
      'all direct providers accept inline keys and responses/audits contain no credentials',
      async () => {
        for (const provider of ['wechat', 'alipay', 'stripe'] as const) {
          const overview = await save(provider, input(provider));
          const channel = overview.channels.find(
            (c) => c.provider === provider,
          );
          assert.ok(channel?.configured);
          assert.ok(!JSON.stringify(overview).includes('PRIVATE KEY'));
          for (const field of paymentConfigFields[provider].filter(
            (f) => f.secret,
          ))
            assert.ok(
              !JSON.stringify(overview).includes(
                credentials[provider][field.key] ?? 'UNMATCHED',
              ),
            );
          const gateway = (await resolveGateways(base))[provider];
          assert.ok(gateway);
          assert.equal(
            gateway.environment,
            provider === 'wechat' ? 'live' : 'test',
          );
        }
        const methods = (await service.methods()).methods;
        assert.ok(methods.includes('apple_pay'));
        assert.ok(methods.includes('google_pay'));
        const [audit] = await query<{ changes: unknown }>(
          'SELECT changes FROM admin_audit_logs WHERE request_id=$1 LIMIT 1',
          [prefix],
        );
        assert.ok(!JSON.stringify(audit).includes('PRIVATE KEY'));
        assert.ok(!JSON.stringify(audit).includes('sk_test_fixturefirst'));
        const app = createApp({ gateways: {} });
        assert.equal(
          (await app.request('/admin/api/v1/commerce/settings')).status,
          401,
        );
        const denied = new Hono<{
          Variables: import('../src/routes/admin').Variables;
        }>();
        denied.use('*', async (c, next) => {
          c.set('session', {
            actor: { ...actor, id: randomUUID(), role: 'operator' },
            csrfToken: 'test',
          });
          await next();
        });
        denied.route('/', adminCommerceRoutes({}));
        denied.onError((error, c) =>
          c.json(
            { error: 'denied' },
            error instanceof ApiError ? error.status : 503,
          ),
        );
        assert.equal((await denied.request('/settings')).status, 403);
        assert.equal(
          (
            await denied.request('/settings/channels/stripe', {
              method: 'PUT',
              body: JSON.stringify(input('stripe')),
              headers: { 'content-type': 'application/json' },
            })
          ).status,
          403,
        );
      },
    );
    await t.test(
      'unknown fields, invalid keys and stale concurrent versions cannot overwrite configuration',
      async () => {
        const channel = (await readPaymentChannels()).channels.find(
          (c) => c.provider === 'stripe',
        );
        assert.ok(channel);
        await assert.rejects(
          save('stripe', {
            ...input('stripe', channel.rowVersion),
            fields: { ...credentials.stripe, DATABASE_URL_FILE: '/etc/passwd' },
          }),
          { code: 'INVALID_INPUT' },
        );
        await assert.rejects(
          save('stripe', {
            ...input('stripe', channel.rowVersion),
            fields: {
              ...credentials.stripe,
              STRIPE_SECRET_KEY: 'sk_live_wrongmode',
            },
          }),
          { code: 'PAYMENT_KEY_INVALID' },
        );
        assert.equal(
          paymentChannelInput.safeParse({
            ...input('stripe'),
            publicBaseUrl: 'https://user:password@example.test',
          }).success,
          false,
        );
        const keeping = {
          ...input('stripe', channel.rowVersion),
          fields: { STRIPE_ACCOUNT_ID: 'acct_fixturefirst' },
        };
        const attempts = await Promise.allSettled([
          save('stripe', keeping),
          save('stripe', keeping),
        ]);
        assert.equal(
          attempts.filter((r) => r.status === 'fulfilled').length,
          1,
        );
        assert.equal(attempts.filter((r) => r.status === 'rejected').length, 1);
        const fresh = (await readPaymentChannels()).channels.find(
          (c) => c.provider === 'stripe',
        );
        assert.equal(fresh?.configuredSecrets.length, 2);
        const records = await channelConfigs();
        const version = records.find((r) => r.provider === 'stripe');
        assert.ok(version);
        await assert.rejects(
          query(
            'UPDATE payment_config_versions SET merchant_id=$2 WHERE id=$1',
            [version.id, 'different'],
          ),
        );
      },
    );
    // A published fixture exercises normal order creation without contacting real channels.
    await query(
      "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','test')",
      [ids.user],
    );
    await query(
      "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name) VALUES($1,'generated','test',$2,'image/png',1,1,1,'test','test')",
      [ids.asset, prefix],
    );
    await query(
      "INSERT INTO dramas(id,title,cover_asset_id,status,published_at) VALUES($1,'channel test',$2,'published',now())",
      [ids.drama, ids.asset],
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
    await t.test(
      'signed versioned notifications and refunds keep the original merchant after incomplete draft and account switch',
      async () => {
        const prior = (await readPaymentChannels()).channels.find(
          (c) => c.provider === 'stripe',
        );
        assert.ok(prior?.configurationId);
        const identity = {
          userId: ids.user,
          sessionId: randomUUID(),
          registered: true,
        };
        const created = await service.create(
          identity,
          { productId: ids.product, priceId: ids.price, method: 'apple_pay' },
          randomUUID(),
        );
        orders.push(created.order.id);
        assert.equal(created.order.id, latestOrder);
        const [snapshot] = await query<{ payment_config_id: string }>(
          'SELECT payment_config_id FROM purchase_orders WHERE id=$1',
          [created.order.id],
        );
        assert.equal(snapshot?.payment_config_id, prior.configurationId);
        await assert.rejects(
          query(
            'UPDATE purchase_orders SET payment_config_id=NULL WHERE id=$1',
            [created.order.id],
          ),
        );
        const draft = await save('stripe', {
          ...input('stripe', prior.rowVersion),
          fields: { STRIPE_ACCOUNT_ID: 'acct_fixturesecond' },
        });
        assert.ok(!(await service.methods()).methods.includes('stripe'));
        const draftVersion =
          draft.channels.find((c) => c.provider === 'stripe')?.rowVersion ?? '';
        await save('stripe', {
          ...input('stripe', draftVersion),
          enabled: false,
          fields: {
            STRIPE_ACCOUNT_ID: 'acct_fixturesecond',
            STRIPE_SECRET_KEY: 'sk_test_fixturesecond',
            STRIPE_WEBHOOK_SECRET: 'whsec_fixturesecond',
          },
        });
        assert.ok((await service.methods()).methods.includes('stripe'));
        await assert.rejects(service.resume(identity, created.order.id));
        const raw = JSON.stringify({
          id: 'evt_' + prefix,
          type: 'checkout.session.completed',
          object: 'event',
          livemode: false,
          data: {
            object: {
              id: 'cs_fixture',
              metadata: { orderId: created.order.id },
            },
          },
        });
        const client = new Stripe('sk_test_fixturefirst');
        const signature = client.webhooks.generateTestHeaderString({
          payload: raw,
          secret: 'whsec_fixturefirst',
        });
        const app = createApp({ gateways: source });
        const request = () =>
          app.request(
            '/payments/hooks/stripe?config=' + prior.configurationId,
            {
              method: 'POST',
              headers: { 'stripe-signature': signature },
              body: raw,
            },
          );
        assert.equal((await request()).status, 200);
        assert.equal((await request()).status, 200);
        const [inbox] = await query<{ payment_config_id: string }>(
          'SELECT payment_config_id FROM payment_inbox WHERE event_id=$1',
          ['evt_' + prefix],
        );
        assert.equal(inbox?.payment_config_id, prior.configurationId);
        const [empty] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM entitlement_grants WHERE user_id=$1',
          [ids.user],
        );
        assert.equal(empty?.n, 0);
        await processPaymentInbox(source);
        const [paid] = await query<{ status: string }>(
          'SELECT status FROM purchase_orders WHERE id=$1',
          [created.order.id],
        );
        assert.equal(paid?.status, 'paid');
        await service.refund(
          actor,
          prefix,
          created.order.id,
          'configuration test',
        );
        const [refunded] = await query<{ status: string }>(
          'SELECT status FROM purchase_orders WHERE id=$1',
          [created.order.id],
        );
        assert.equal(refunded?.status, 'refunded');
        assert.ok(
          seen
            .filter((r) => r.action === 'lookup' || r.action === 'refund')
            .every(
              (r) =>
                r.merchantId === 'acct_fixturefirst' &&
                r.configurationId === prior.configurationId,
            ),
        );
        const originalValues = new Map(
          [
            'STRIPE_ACCOUNT_ID',
            'STRIPE_SECRET_KEY',
            'STRIPE_WEBHOOK_SECRET',
            'PAYMENT_PUBLIC_BASE_URL',
          ].map((k) => [k, process.env[k]]),
        );
        let legacySource: GatewaySource;
        try {
          Object.assign(process.env, credentials.stripe, {
            PAYMENT_PUBLIC_BASE_URL: 'https://payments.example.test',
          });
          legacySource = runtimeGateways();
        } finally {
          for (const [k, v] of originalValues) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }
        const legacy = (
          await resolveGateways(legacySource, {
            provider: 'stripe',
            merchantId: 'acct_fixturefirst',
            environment: 'test',
          })
        ).stripe;
        assert.equal(legacy?.merchantId, 'acct_fixturefirst');
        assert.deepEqual(legacy?.enabledMethods, []);
        process.env.PAYMENT_DISTRIBUTION = 'app_store';
        assert.ok((await service.methods()).methods.includes('stripe'));
      },
    );
  } finally {
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM reconciliation_issues WHERE inbox_id IN(SELECT id FROM payment_inbox WHERE event_id=$1)',
        ['evt_' + prefix],
      );
      await db.query('DELETE FROM payment_inbox WHERE event_id=$1', [
        'evt_' + prefix,
      ]);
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
      await db.query('DELETE FROM product_prices WHERE id=$1', [ids.price]);
      await db.query('DELETE FROM commerce_products WHERE id=$1', [
        ids.product,
      ]);
      await db.query('DELETE FROM episodes WHERE id=$1', [ids.episode]);
      await db.query('DELETE FROM media_versions WHERE id=$1', [ids.version]);
      await db.query('DELETE FROM media_assets WHERE id=$1', [ids.media]);
      await db.query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
      await db.query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
      await db.query('DELETE FROM operation_assets WHERE id=$1', [ids.asset]);
      await db.query('DELETE FROM users WHERE id=$1', [ids.user]);
      await db.query('DELETE FROM payment_channel_settings');
      for (const row of original)
        await db.query(
          'INSERT INTO payment_channel_settings SELECT * FROM json_populate_record(NULL::payment_channel_settings,$1)',
          [JSON.stringify(row)],
        );
      await db.query(
        'DELETE FROM payment_config_versions WHERE id=ANY($1::uuid[])',
        [versions],
      );
      await db.query('DELETE FROM admin_audit_logs WHERE request_id=$1', [
        prefix,
      ]);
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

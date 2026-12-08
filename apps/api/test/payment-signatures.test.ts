import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateKeyPairSync,
  createSign,
  createCipheriv,
  randomUUID,
} from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Stripe from 'stripe';
import { createGateways } from '../src/adapters/payments';
const pair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const rsa = (message: string, key: string) => {
  const s = createSign('RSA-SHA256');
  s.update(message);
  return s.sign(key, 'base64');
};
test('payment adapters reject altered, expired and wrong-merchant notifications', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yingke-signatures-')),
    merchant = pair(),
    platform = pair(),
    alipay = pair();
  const variables: Record<string, string> = {
    PAYMENT_PUBLIC_BASE_URL: 'https://payments.example.test',
    STRIPE_ACCOUNT_ID: 'acct_fixture',
    STRIPE_SECRET_KEY: 'sk_test_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    WECHAT_MCH_ID: '123456',
    WECHAT_APP_ID: 'wx-test',
    WECHAT_CERT_SERIAL: 'merchant-serial',
    WECHAT_PLATFORM_KEY_ID: 'platform-serial',
    WECHAT_PRIVATE_KEY_FILE: join(dir, 'merchant.pem'),
    WECHAT_PLATFORM_PUBLIC_KEY_FILE: join(dir, 'platform.pem'),
    WECHAT_API_V3_KEY: '0123456789abcdef0123456789abcdef',
    ALIPAY_APP_ID: 'alipay-test',
    ALIPAY_SELLER_ID: 'seller-test',
    ALIPAY_PRIVATE_KEY_FILE: join(dir, 'merchant.pem'),
    ALIPAY_PUBLIC_KEY_FILE: join(dir, 'alipay.pem'),
    ALIPAY_ENV: 'test',
  };
  const before = new Map(
    Object.keys(variables).map((k) => [k, process.env[k]]),
  );
  try {
    await Promise.all([
      writeFile(variables.WECHAT_PRIVATE_KEY_FILE ?? '', merchant.privateKey, {
        mode: 0o600,
      }),
      writeFile(
        variables.WECHAT_PLATFORM_PUBLIC_KEY_FILE ?? '',
        platform.publicKey,
      ),
      writeFile(variables.ALIPAY_PUBLIC_KEY_FILE ?? '', alipay.publicKey),
    ]);
    for (const [k, v] of Object.entries(variables)) process.env[k] = v;
    const gateways = createGateways(),
      orderId = randomUUID();
    assert.ok(gateways.stripe && gateways.wechat && gateways.alipay);
    await t.test(
      'Stripe keeps the existing retry key and recovers a legacy checkout',
      async (t) => {
        const gateway = gateways.stripe;
        assert.ok(gateway);
        t.mock.method(Stripe.prototype, 'rawRequest', async () => ({
          id: 'acct_fixture',
        }));
        const client = new Stripe('sk_test_fixture');
        const sessions = Object.getPrototypeOf(
          client.checkout.sessions,
        ) as typeof client.checkout.sessions;
        const calls: { success?: string; cancel?: string; key?: string }[] = [];
        t.mock.method(
          sessions,
          'create',
          async (
            params: Stripe.Checkout.SessionCreateParams,
            options: Stripe.RequestOptions,
          ) => {
            calls.push({
              ...(params.success_url ? { success: params.success_url } : {}),
              ...(params.cancel_url ? { cancel: params.cancel_url } : {}),
              ...(options.idempotencyKey
                ? { key: options.idempotencyKey }
                : {}),
            });
            if (calls.length === 1)
              throw new Stripe.errors.StripeIdempotencyError({
                type: 'idempotency_error',
              });
            return {
              id: 'cs_fixture',
              url: 'https://checkout.stripe.com/c/pay/cs_fixture',
            };
          },
        );
        const checkout = await gateway.create({
          id: orderId,
          method: 'stripe',
          amountMinor: 299,
          currency: 'CNY',
          title: '测试剧',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        });
        const success =
          'https://payments.example.test/payments/return?orderId=' + orderId;
        const key = 'checkout:' + orderId;
        assert.deepEqual(calls, [
          { success, cancel: success + '&cancelled=1', key },
          { success, cancel: success, key },
        ]);
        assert.equal(checkout.payload?.sessionId, 'cs_fixture');
      },
    );
    await t.test(
      'Stripe verifies raw bytes and live/test environment',
      async () => {
        const client = new Stripe('sk_test_fixture');
        const raw = JSON.stringify({
          id: 'evt_fixture',
          object: 'event',
          type: 'checkout.session.completed',
          livemode: false,
          data: { object: { id: 'cs_fixture', metadata: { orderId } } },
        });
        const signature = client.webhooks.generateTestHeaderString({
          payload: raw,
          secret: 'whsec_fixture',
        });
        const headers = new Headers({ 'stripe-signature': signature });
        assert.equal(
          (await gateways.stripe?.hook(raw, headers))?.orderId,
          orderId,
        );
        const unrelated = JSON.stringify({
          id: 'evt_other',
          object: 'event',
          type: 'customer.created',
          livemode: false,
          data: { object: { id: 'cus_fixture' } },
        });
        assert.equal(
          await gateways.stripe?.hook(
            unrelated,
            new Headers({
              'stripe-signature': client.webhooks.generateTestHeaderString({
                payload: unrelated,
                secret: 'whsec_fixture',
              }),
            }),
          ),
          null,
        );
        await assert.rejects(
          gateways.stripe?.hook(raw + ' ', headers) ?? Promise.resolve(),
        );
        const live = raw.replace('"livemode":false', '"livemode":true');
        await assert.rejects(
          gateways.stripe?.hook(
            live,
            new Headers({
              'stripe-signature': client.webhooks.generateTestHeaderString({
                payload: live,
                secret: 'whsec_fixture',
              }),
            }),
          ) ?? Promise.resolve(),
        );
      },
    );
    await t.test(
      'WeChat verifies platform RSA signature, freshness and AES-GCM tag',
      async () => {
        const nonce = '0123456789ab',
          aad = 'transaction',
          cipher = createCipheriv(
            'aes-256-gcm',
            Buffer.from(variables.WECHAT_API_V3_KEY ?? ''),
            nonce,
          );
        cipher.setAAD(Buffer.from(aad));
        const encrypted = Buffer.concat([
          cipher.update(
            JSON.stringify({
              mchid: '123456',
              out_trade_no: orderId.replace(/-/g, ''),
            }),
          ),
          cipher.final(),
          cipher.getAuthTag(),
        ]).toString('base64');
        const raw = JSON.stringify({
            id: 'wx-event',
            resource: {
              algorithm: 'AEAD_AES_256_GCM',
              ciphertext: encrypted,
              nonce,
              associated_data: aad,
            },
          }),
          timestamp = String(Math.floor(Date.now() / 1000));
        const headers = new Headers({
          'wechatpay-timestamp': timestamp,
          'wechatpay-nonce': 'nonce',
          'wechatpay-serial': 'platform-serial',
          'wechatpay-signature': rsa(
            timestamp + '\nnonce\n' + raw + '\n',
            platform.privateKey,
          ),
        });
        assert.equal(
          (await gateways.wechat?.hook(raw, headers))?.orderId,
          orderId,
        );
        // Refund notifications may omit currency; this APP gateway only sells CNY.
        const refundCipher = createCipheriv(
          'aes-256-gcm',
          Buffer.from(variables.WECHAT_API_V3_KEY ?? ''),
          nonce,
        );
        refundCipher.setAAD(Buffer.from(aad));
        const refundBody = JSON.stringify({
          id: 'wx-refund-event',
          resource: {
            algorithm: 'AEAD_AES_256_GCM',
            nonce,
            associated_data: aad,
            ciphertext: Buffer.concat([
              refundCipher.update(
                JSON.stringify({
                  mchid: '123456',
                  out_trade_no: orderId.replace(/-/g, ''),
                  transaction_id: 'wx-refund-transaction',
                  refund_status: 'SUCCESS',
                  amount: { total: 299, refund: 299 },
                }),
              ),
              refundCipher.final(),
              refundCipher.getAuthTag(),
            ]).toString('base64'),
          },
        });
        const refundHeaders = new Headers(headers);
        refundHeaders.set(
          'wechatpay-signature',
          rsa(timestamp + '\nnonce\n' + refundBody + '\n', platform.privateKey),
        );
        assert.deepEqual(
          (await gateways.wechat?.hook(refundBody, refundHeaders))?.fullRefund,
          {
            transactionId: 'wx-refund-transaction',
            amountMinor: 299,
            currency: 'CNY',
          },
        );
        await assert.rejects(
          gateways.wechat?.hook(raw + ' ', headers) ?? Promise.resolve(),
        );
        const stale = new Headers(headers);
        stale.set('wechatpay-timestamp', '1');
        stale.set(
          'wechatpay-signature',
          rsa('1\nnonce\n' + raw + '\n', platform.privateKey),
        );
        await assert.rejects(
          gateways.wechat?.hook(raw, stale) ?? Promise.resolve(),
        );
      },
    );
    await t.test(
      'Alipay verifies RSA2 and merchant identifiers before parsing an order',
      async () => {
        const values: Record<string, string> = {
          app_id: 'alipay-test',
          seller_id: 'seller-test',
          notify_id: 'ali-event',
          out_trade_no: orderId,
          trade_status: 'TRADE_SUCCESS',
          total_amount: '2.99',
        };
        const sign = (v: Record<string, string>) => {
          const raw = Object.keys(v)
            .sort()
            .map((k) => k + '=' + v[k])
            .join('&');
          return new URLSearchParams({
            ...v,
            sign_type: 'RSA2',
            sign: rsa(raw, alipay.privateKey),
          }).toString();
        };
        assert.equal(
          (await gateways.alipay?.hook(sign(values), new Headers()))?.orderId,
          orderId,
        );
        const refunded = await gateways.alipay?.hook(
          sign({
            ...values,
            trade_status: 'TRADE_CLOSED',
            trade_no: 'ali-refund-transaction',
            refund_fee: '2.99',
          }),
          new Headers(),
        );
        assert.deepEqual(refunded?.fullRefund, {
          transactionId: 'ali-refund-transaction',
          amountMinor: 299,
          currency: 'CNY',
        });
        await assert.rejects(
          gateways.alipay?.hook(
            sign({ ...values, seller_id: 'other-merchant' }),
            new Headers(),
          ) ?? Promise.resolve(),
        );
        const raw = sign(values);
        await assert.rejects(
          gateways.alipay?.hook(raw.replace('2.99', '0.01'), new Headers()) ??
            Promise.resolve(),
        );
      },
    );
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { JWT, OAuth2Client } from 'google-auth-library';
import { googleGateway } from '../src/adapters/stores';
import type { StoreConfig } from '../src/repositories/stores';
const config: StoreConfig = {
  id: 'version',
  provider: 'google_play',
  environment: 'test',
  app_identifier: 'com.yingke.test',
  public_config: {
    publicBaseUrl: 'https://api.example.test',
    fields: {
      serviceAccountEmail: 'publisher@example.iam.gserviceaccount.com',
      pushServiceAccountEmail: 'push@example.iam.gserviceaccount.com',
    },
  },
  encrypted_credentials: {},
};
test('Publisher verification cross-checks token, order, SKU, environment and exact monetary facts', async (t) => {
  mock.method(JWT.prototype, 'authorize', async () => ({
    access_token: 'fixture-token',
  }));
  let purchase: Record<string, unknown> = {},
    order: Record<string, unknown> = {};
  const reset = () => {
    purchase = {
      orderId: 'GPA.fixture',
      obfuscatedExternalAccountId: 'a'.repeat(64),
      testPurchaseContext: {},
      acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
      purchaseStateContext: { purchaseState: 'PURCHASED' },
      productLineItem: [
        {
          productId: 'episode.1',
          productOfferDetails: {
            quantity: 1,
            consumptionState: 'CONSUMPTION_STATE_YET_TO_BE_CONSUMED',
          },
        },
      ],
    };
    order = {
      orderId: 'GPA.fixture',
      purchaseToken: 'opaque-token',
      state: 'PROCESSED',
      total: { currencyCode: 'USD', nanos: 990000000 },
      lineItems: [{ productId: 'episode.1' }],
    };
  };
  const paths: string[] = [];
  mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      assert.ok(
        url.startsWith(
          'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.yingke.test/',
        ),
      );
      assert.equal(init?.redirect, 'error');
      paths.push(url);
      return Response.json(url.includes('/orders/') ? order : purchase);
    },
  );
  try {
    const gateway = googleGateway(config, { privateKey: 'fixture' });
    await t.test(
      'omitted protobuf zero units and integer scaling retain the actual price',
      async () => {
        reset();
        const fact = await gateway.verify('opaque-token');
        assert.equal(fact.amountMinor, 99);
        assert.equal(fact.currency, 'USD');
        assert.equal(fact.revoked, false);
        assert.equal(paths.length, 2);
      },
    );
    await t.test(
      'cross-token, cross-order and cross-SKU substitution are rejected',
      async () => {
        for (const key of ['purchaseToken', 'orderId']) {
          reset();
          order[key] = 'different';
          await assert.rejects(gateway.verify('opaque-token'));
        }
        reset();
        order.lineItems = [{ productId: 'other' }];
        await assert.rejects(gateway.verify('opaque-token'));
      },
    );
    await t.test(
      'live/test confusion and consumption, rental or multiple quantities are rejected',
      async () => {
        reset();
        delete purchase.testPurchaseContext;
        await assert.rejects(gateway.verify('opaque-token'));
        for (const detail of [
          { quantity: 2 },
          { quantity: 1, consumptionState: 'CONSUMPTION_STATE_CONSUMED' },
          { quantity: 1, rentOfferDetails: {} },
          { quantity: 1, preorderOfferDetails: {} },
        ]) {
          reset();
          purchase.productLineItem = [
            { productId: 'episode.1', productOfferDetails: detail },
          ];
          await assert.rejects(gateway.verify('opaque-token'));
        }
      },
    );
    await t.test(
      'pending and inconsistent cancellation cannot grant paid rights; partial refund needs review',
      async () => {
        reset();
        purchase.purchaseStateContext = { purchaseState: 'PENDING' };
        assert.equal((await gateway.verify('opaque-token')).state, 'pending');
        reset();
        purchase.purchaseStateContext = { purchaseState: 'CANCELLED' };
        assert.equal((await gateway.verify('opaque-token')).state, 'pending');
        reset();
        order.state = 'PARTIALLY_REFUNDED';
        await assert.rejects(gateway.verify('opaque-token'));
        reset();
        order.state = 'REFUNDED';
        assert.equal((await gateway.verify('opaque-token')).revoked, true);
        delete order.total;
        const refunded = await gateway.verify('opaque-token');
        assert.equal(refunded.revoked, true);
        assert.equal(refunded.amountMinor, 0);
      },
    );
  } finally {
    mock.restoreAll();
  }
});

test('Google RTDN verifies the signed identity, exact audience, service account and package', async () => {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  // Only the certificate retrieval is replaced; the official library still verifies RS256 and claims.
  mock.method(
    OAuth2Client.prototype,
    'getFederatedSignonCertsAsync',
    async () => ({ certs: { fixture: keys.publicKey }, format: 'PEM' }),
  );
  const gateway = googleGateway(config, { privateKey: keys.privateKey });
  const audience =
    'https://api.example.test/payments/store/google_play/version';
  const jwt = (overrides: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000),
      header = Buffer.from(
        JSON.stringify({ alg: 'RS256', kid: 'fixture' }),
      ).toString('base64url'),
      body = Buffer.from(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          sub: 'fixture-service-account',
          aud: audience,
          iat: now,
          exp: now + 600,
          email: 'push@example.iam.gserviceaccount.com',
          email_verified: true,
          ...overrides,
        }),
      ).toString('base64url');
    const signed = header + '.' + body;
    return (
      signed +
      '.' +
      createSign('RSA-SHA256').update(signed).sign(keys.privateKey, 'base64url')
    );
  };
  const event = (packageName = 'com.yingke.test') =>
    JSON.stringify({
      message: {
        messageId: 'fixture-event',
        data: Buffer.from(
          JSON.stringify({
            packageName,
            oneTimeProductNotification: { purchaseToken: 'opaque-token' },
          }),
        ).toString('base64'),
      },
    });
  try {
    const token = jwt(),
      headers = new Headers({ authorization: 'Bearer ' + token });
    assert.deepEqual(await gateway.notification(event(), headers), {
      eventId: 'fixture-event',
      reference: 'opaque-token',
      expectRevoked: false,
      signedRevocation: false,
    });
    for (const claims of [
      { aud: 'https://attacker.example.test' },
      { email: 'other@example.iam.gserviceaccount.com' },
      { email_verified: false },
      { iss: 'https://attacker.example.test' },
      { exp: Math.floor(Date.now() / 1000) - 600 },
    ])
      await assert.rejects(
        gateway.notification(
          event(),
          new Headers({ authorization: 'Bearer ' + jwt(claims) }),
        ),
      );
    await assert.rejects(gateway.notification(event('com.other.app'), headers));
    const split = token.split('.');
    split[1] = Buffer.from(
      JSON.stringify({
        email: 'push@example.iam.gserviceaccount.com',
        aud: audience,
      }),
    ).toString('base64url');
    await assert.rejects(
      gateway.notification(
        event(),
        new Headers({ authorization: 'Bearer ' + split.join('.') }),
      ),
    );
    await assert.rejects(gateway.notification(event(), new Headers()));
  } finally {
    mock.restoreAll();
  }
});

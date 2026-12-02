import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { query, transaction, pool } from '@shortvideo/database';
import { connectRuntime, closeRuntime } from '@shortvideo/runtime';
import { permissions } from '@shortvideo/contracts';
import type { Actor, StoreProvider } from '@shortvideo/contracts';
import {
  saveStoreSettings,
  readStoreSettings,
  saveStoreSku,
} from '../src/services/store-settings';
import { currentStore } from '../src/repositories/stores';
import {
  storeCatalog,
  storeIntent,
  storeRestoreContext,
  submitStorePurchase,
  verifyStorePurchase,
  recheckStoreOrder,
  storeReferenceHash,
} from '../src/services/stores';
import {
  receiveStoreNotification,
  processStoreMaintenance,
} from '../src/services/store-maintenance';
import { commerceService, publicOrder } from '../src/services/commerce';
import { createGateways, providerFor } from '../src/adapters/payments';
import { appleGateway, minorUnits } from '../src/adapters/stores';
import type {
  StoreFact,
  StoreEvent,
  StoreGatewayFactory,
} from '../src/adapters/stores';
import { createApp } from '../src/app';
import { ApiError } from '../src/errors';
const actor: Actor = {
  id: 'system_admin',
  username: 'admin',
  role: 'system_admin',
  permissions: [...permissions],
};
const codes = (code: string) => (e: unknown) =>
  e instanceof ApiError && e.code === code;
test('native purchases keep verified ledger, immutable ownership, durable refunds and crash recovery', async (t) => {
  await connectRuntime();
  const before = new Map(
    [
      'PAYMENTS_ENABLED',
      'PAYMENT_DISTRIBUTION',
      'STORE_MAINTENANCE_READY',
      'NODE_ENV',
      'STORE_SANDBOX_USER_IDS',
    ].map((k) => [k, process.env[k]]),
  );
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENT_DISTRIBUTION = 'app_store';
  process.env.STORE_MAINTENANCE_READY = 'true';
  const old = await query('SELECT * FROM store_settings');
  const ids = {
    user: randomUUID(),
    other: randomUUID(),
    asset: randomUUID(),
    drama: randomUUID(),
    upload: randomUUID(),
    media: randomUUID(),
    version: randomUUID(),
    episode: randomUUID(),
    product: randomUUID(),
  };
  const prefix = randomUUID(),
    versions: string[] = [],
    refs: string[] = [];
  let facts = new Map<string, StoreFact>(),
    nextEvent: StoreEvent = {
      eventId: 'initial',
      reference: null,
      expectRevoked: false,
      signedRevocation: false,
    },
    ackFail = false,
    ackCalls = 0,
    lookupFail = false;
  const factory: StoreGatewayFactory = () => ({
    verify: async (reference) => {
      if (lookupFail) throw new Error('unavailable');
      const fact = facts.get(reference);
      if (!fact) throw new ApiError(400, 'STORE_PURCHASE_INVALID', 'invalid');
      return { ...fact };
    },
    notification: async (raw) => {
      if (raw !== 'signed-test-event')
        throw new ApiError(400, 'STORE_PURCHASE_INVALID', 'invalid');
      return { ...nextEvent };
    },
    acknowledge: async () => {
      ackCalls++;
      if (ackFail) throw new Error('unavailable');
    },
  });
  const appleKey = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' },
  }).privateKey;
  const googleKey = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' },
  }).privateKey;
  let appleId = '',
    googleId = '',
    appleToken = '',
    googleToken = '',
    skuId = '';
  async function configure(provider: StoreProvider) {
    const value = await readStoreSettings(provider);
    const result = await saveStoreSettings(actor, prefix, provider, {
      rowVersion: value.rowVersion,
      enabled: false,
      environment: 'test',
      publicBaseUrl: 'https://api.example.test',
      fields:
        provider === 'app_store'
          ? {
              bundleId: 'com.yingke.test' + prefix.replaceAll('-', ''),
              issuerId: randomUUID(),
              keyId: '1234567890',
              privateKey: appleKey,
            }
          : {
              packageName: 'com.yingke.test' + prefix.replaceAll('-', ''),
              serviceAccountEmail: 'publisher@example.iam.gserviceaccount.com',
              pushServiceAccountEmail: 'push@example.iam.gserviceaccount.com',
              privateKey: googleKey,
            },
    });
    assert.ok(result.configurationId);
    versions.push(result.configurationId);
    return result;
  }
  async function purchase(
    reference: string,
    overrides: Partial<StoreFact> = {},
    provider: StoreProvider = 'app_store',
  ) {
    refs.push(reference);
    facts.set(reference, {
      state: 'paid',
      transactionId: reference,
      sku: 'episode.1',
      accountToken: provider === 'app_store' ? appleToken : googleToken,
      amountMinor: 399,
      currency: 'USD',
      revoked: false,
      acknowledged: provider === 'app_store',
      ...overrides,
    });
    return submitStorePurchase(ids.user, { provider, reference }, factory);
  }
  try {
    await query(
      "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','store test'),($2,'registered','other')",
      [ids.user, ids.other],
    );
    await query(
      "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name) VALUES($1,'generated','test',$2,'image/png',1,1,1,'test','test')",
      [ids.asset, prefix],
    );
    await query(
      "INSERT INTO dramas(id,title,cover_asset_id,status,published_at) VALUES($1,'store test',$2,'published',now())",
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
    await t.test(
      'configuration is encrypted and SKU identity cannot be reassigned',
      async () => {
        const a = await configure('app_store'),
          g = await configure('google_play');
        appleId = a.configurationId ?? '';
        googleId = g.configurationId ?? '';
        assert.equal(JSON.stringify(a).includes('PRIVATE KEY'), false);
        assert.equal(a.configured, true);
        const mixed = commerceService(
          createGateways({
            STRIPE_ACCOUNT_ID: 'acct_mixedfixture',
            STRIPE_SECRET_KEY: 'sk_test_mixedfixture',
            STRIPE_WEBHOOK_SECRET: 'whsec_mixedfixture',
            PAYMENT_PUBLIC_BASE_URL: 'https://payments.example.test',
          }),
        );
        assert.deepEqual((await mixed.methods()).methods, [
          'stripe',
          'google_pay',
          'apple_pay',
          'app_store',
          'google_play',
        ]);
        assert.equal(
          JSON.stringify(
            (await currentStore('app_store'))?.encrypted_credentials,
          ).includes(appleKey),
          false,
        );
        for (const p of ['app_store', 'google_play'] as const)
          await saveStoreSku(actor, prefix, p, {
            productId: ids.product,
            sku: 'episode.1',
            enabled: true,
            rowVersion: '0',
          });
        const catalog = await storeCatalog(ids.user, ids.drama, 'app_store');
        appleToken = catalog.accountToken;
        skuId = catalog.products[0]?.skuId ?? '';
        assert.ok(skuId);
        googleToken = (await storeRestoreContext(ids.user, 'google_play'))
          .accountToken;
        await assert.rejects(
          saveStoreSku(actor, prefix, 'app_store', {
            productId: ids.product,
            sku: 'different',
            enabled: true,
            rowVersion: '1',
          }),
          codes('STORE_SKU_IMMUTABLE'),
        );
        await assert.rejects(
          query('UPDATE store_accounts SET user_id=$2 WHERE user_id=$1', [
            ids.user,
            ids.other,
          ]),
        );
        await assert.rejects(
          query(
            "UPDATE store_config_versions SET environment='live' WHERE id=$1",
            [appleId],
          ),
        );
        await assert.rejects(
          saveStoreSettings(actor, prefix, 'app_store', {
            ...a,
            rowVersion: '0',
          }),
          codes('VERSION_CONFLICT'),
        );
      },
    );
    let orderId = '';
    await t.test(
      'intent, concurrency, server price, restore and cross-account protection',
      async () => {
        const key = randomUUID(),
          intent = await storeIntent(ids.user, skuId, key);
        assert.equal(
          (await storeIntent(ids.user, skuId, key)).intentId,
          intent.intentId,
        );
        const reference = 'purchase-' + prefix;
        refs.push(reference);
        facts.set(reference, {
          state: 'paid',
          transactionId: reference,
          sku: 'episode.1',
          accountToken: appleToken,
          amountMinor: 399,
          currency: 'USD',
          revoked: false,
          acknowledged: true,
        });
        const results = await Promise.all(
          Array.from({ length: 4 }, () =>
            submitStorePurchase(
              ids.user,
              { provider: 'app_store', reference, intentId: intent.intentId },
              factory,
            ),
          ),
        );
        orderId = results[0]?.id ?? '';
        assert.ok(orderId);
        assert.equal(new Set(results.map((r) => r.id)).size, 1);
        assert.equal(results[0]?.amountMinor, 399);
        assert.equal(
          (
            await query('SELECT id FROM entitlement_grants WHERE user_id=$1', [
              ids.user,
            ])
          ).length,
          1,
        );
        const prices = await query<{ active: boolean }>(
          'SELECT active FROM product_prices WHERE product_id=$1',
          [ids.product],
        );
        assert.equal(prices[0]?.active, false);
        await assert.rejects(
          submitStorePurchase(
            ids.other,
            { provider: 'app_store', reference },
            factory,
          ),
          codes('STORE_ACCOUNT_MISMATCH'),
        );
        await assert.rejects(
          purchase('wrong-owner-' + prefix, { accountToken: randomUUID() }),
        );
        await assert.rejects(
          purchase('wrong-sku-' + prefix, { sku: 'unmapped' }),
        );
        await assert.rejects(
          purchase('wrong-intent-' + prefix, {}).then(() =>
            submitStorePurchase(
              ids.user,
              {
                provider: 'app_store',
                reference: 'wrong-intent-' + prefix,
                intentId: randomUUID(),
              },
              factory,
            ),
          ),
        );
        await assert.rejects(
          storeIntent(ids.user, skuId, randomUUID()),
          codes('ALREADY_OWNED'),
        );
        assert.throws(
          () => providerFor('app_store'),
          codes('STORE_CHECKOUT_REQUIRED'),
        );
        await assert.rejects(
          commerceService({}).refund(actor, prefix, orderId, 'test'),
          codes('STORE_REFUND_REQUIRED'),
        );
        assert.equal(
          (await query('SELECT id FROM refunds WHERE order_id=$1', [orderId]))
            .length,
          0,
        );
        assert.equal(
          JSON.stringify(
            publicOrder(results[0] ?? (results[1] as (typeof results)[number])),
          ).includes(reference),
          false,
        );
      },
    );
    await t.test(
      'pending, production sandbox and expired task cannot create a ledger',
      async () => {
        await assert.rejects(
          purchase('pending-' + prefix, { state: 'pending' }),
          codes('STORE_PURCHASE_PENDING'),
        );
        process.env.NODE_ENV = 'production';
        process.env.STORE_SANDBOX_USER_IDS = '';
        await assert.rejects(
          purchase('sandbox-' + prefix),
          codes('STORE_SANDBOX_ACCOUNT_REQUIRED'),
        );
        process.env.NODE_ENV = before.get('NODE_ENV');
        const reference = 'stale-' + prefix;
        refs.push(reference);
        facts.set(reference, {
          state: 'paid',
          transactionId: reference,
          sku: 'episode.1',
          accountToken: appleToken,
          amountMinor: 299,
          currency: 'USD',
          revoked: false,
          acknowledged: true,
        });
        const config = await currentStore('app_store');
        assert.ok(config);
        await assert.rejects(
          verifyStorePurchase(config, reference, ids.user, undefined, factory, {
            kind: 'inbox',
            id: randomUUID(),
            token: randomUUID(),
          }),
          codes('STALE_STORE_TASK'),
        );
        assert.equal(
          (
            await query(
              'SELECT id FROM payment_transactions WHERE transaction_id=$1',
              [reference],
            )
          ).length,
          0,
        );
      },
    );
    await t.test(
      'signed refund is durable before lookup; disable and replay cannot restore revoked rights',
      async () => {
        const reference = 'purchase-' + prefix;
        nextEvent = {
          eventId: 'refund-' + prefix,
          reference,
          expectRevoked: true,
          signedRevocation: true,
        };
        lookupFail = true;
        await receiveStoreNotification(
          'app_store',
          appleId,
          'signed-test-event',
          new Headers(),
          factory,
        );
        await receiveStoreNotification(
          'app_store',
          appleId,
          'signed-test-event',
          new Headers(),
          factory,
        );
        assert.equal(
          (
            await query<{ status: string }>(
              'SELECT status FROM purchase_orders WHERE id=$1',
              [orderId],
            )
          )[0]?.status,
          'refunded',
        );
        assert.equal(
          (
            await query(
              'SELECT id FROM store_inbox WHERE configuration_id=$1',
              [appleId],
            )
          ).length,
          1,
        );
        await processStoreMaintenance(factory);
        assert.equal(
          (
            await query<{ status: string }>(
              'SELECT status FROM store_inbox WHERE configuration_id=$1',
              [appleId],
            )
          )[0]?.status,
          'pending',
        );
        lookupFail = false;
        process.env.PAYMENTS_ENABLED = 'false';
        assert.equal(
          (await storeCatalog(ids.user, ids.drama, 'app_store')).provider,
          'app_store',
        );
        assert.equal(
          (await storeCatalog(ids.user, ids.drama, 'google_play')).provider,
          'google_play',
        );
        assert.equal(
          (await storeRestoreContext(ids.user, 'app_store')).accountToken,
          appleToken,
        );
        const replay = await submitStorePurchase(
          ids.user,
          { provider: 'app_store', reference },
          factory,
        );
        assert.equal(replay.status, 'refunded');
        assert.equal(
          (
            await query(
              'SELECT id FROM entitlement_grants WHERE user_id=$1 AND revoked_at IS NULL AND transaction_id IN(SELECT id FROM payment_transactions WHERE order_id=$2)',
              [ids.user, orderId],
            )
          ).length,
          0,
        );
        facts.set(reference, {
          ...(facts.get(reference) as StoreFact),
          revoked: true,
        });
        await query(
          "UPDATE store_inbox SET next_attempt_at=now(),locked_until=now()-interval '1 second',status='processing' WHERE configuration_id=$1",
          [appleId],
        );
        await processStoreMaintenance(factory);
        assert.equal(
          (
            await query<{ status: string }>(
              'SELECT status FROM store_inbox WHERE configuration_id=$1',
              [appleId],
            )
          )[0]?.status,
          'succeeded',
        );
        const count = (
          await query('SELECT id FROM store_inbox WHERE configuration_id=$1', [
            appleId,
          ])
        ).length;
        await assert.rejects(
          receiveStoreNotification(
            'app_store',
            appleId,
            'tampered',
            new Headers(),
            factory,
          ),
        );
        assert.equal(
          (
            await query(
              'SELECT id FROM store_inbox WHERE configuration_id=$1',
              [appleId],
            )
          ).length,
          count,
        );
      },
    );
    await t.test(
      'refund before client submission creates only a revoked transaction',
      async () => {
        const reference = 'refund-first-' + prefix;
        refs.push(reference);
        facts.set(reference, {
          state: 'paid',
          transactionId: reference,
          sku: 'episode.1',
          accountToken: appleToken,
          amountMinor: 199,
          currency: 'USD',
          revoked: false,
          acknowledged: true,
        });
        nextEvent = {
          eventId: 'early-' + prefix,
          reference,
          expectRevoked: true,
          signedRevocation: true,
        };
        await receiveStoreNotification(
          'app_store',
          appleId,
          'signed-test-event',
          new Headers(),
          factory,
        );
        const r = await submitStorePurchase(
          ids.user,
          { provider: 'app_store', reference },
          factory,
        );
        assert.equal(r.status, 'refunded');
        assert.equal(
          (
            await query(
              'SELECT g.id FROM entitlement_grants g JOIN payment_transactions t ON t.id=g.transaction_id WHERE t.order_id=$1',
              [r.id],
            )
          ).length,
          0,
        );
      },
    );
    await t.test(
      'Google acknowledge is after commit and survives failure and process restart',
      async () => {
        ackFail = true;
        const r = await purchase('google-' + prefix, {}, 'google_play');
        assert.equal(r.status, 'paid');
        assert.ok(ackCalls > 0);
        assert.equal(
          (
            await query<{ acknowledged: boolean }>(
              'SELECT acknowledged FROM store_purchases WHERE order_id=$1',
              [r.id],
            )
          )[0]?.acknowledged,
          false,
        );
        ackFail = false;
        await query(
          "UPDATE store_purchases SET check_at=now(),locked_until=now()-interval '1 second' WHERE order_id=$1",
          [r.id],
        );
        await processStoreMaintenance(factory);
        assert.equal(
          (
            await query<{ acknowledged: boolean }>(
              'SELECT acknowledged FROM store_purchases WHERE order_id=$1',
              [r.id],
            )
          )[0]?.acknowledged,
          true,
        );
        await assert.rejects(
          query(
            'UPDATE store_purchases SET reference_hash=$2 WHERE order_id=$1',
            [r.id, storeReferenceHash('google_play', 'other')],
          ),
        );
      },
    );
    await t.test(
      'refund without a price persists denial and stale tasks cannot revoke',
      async () => {
        const reference = 'missing-refund-price-' + prefix;
        refs.push(reference);
        facts.set(reference, {
          state: 'paid',
          transactionId: reference,
          sku: 'episode.1',
          accountToken: googleToken,
          amountMinor: 0,
          currency: '',
          revoked: true,
          acknowledged: true,
        });
        const config = await currentStore('google_play');
        assert.ok(config);
        await assert.rejects(
          verifyStorePurchase(config, reference, ids.user, undefined, factory, {
            kind: 'purchase',
            id: randomUUID(),
            token: randomUUID(),
          }),
          codes('STALE_STORE_TASK'),
        );
        assert.equal(
          (
            await query(
              'SELECT 1 FROM store_revocations WHERE reference_hash=$1',
              [storeReferenceHash('google_play', reference)],
            )
          ).length,
          0,
        );
        await assert.rejects(
          submitStorePurchase(
            ids.user,
            { provider: 'google_play', reference },
            factory,
          ),
          codes('STORE_PRICE_UNAVAILABLE'),
        );
        assert.equal(
          (
            await query(
              'SELECT 1 FROM store_revocations WHERE reference_hash=$1',
              [storeReferenceHash('google_play', reference)],
            )
          ).length,
          1,
        );
        facts.set(reference, {
          ...(facts.get(reference) as StoreFact),
          amountMinor: 299,
          currency: 'USD',
          revoked: false,
        });
        const oldLookup = await submitStorePurchase(
          ids.user,
          { provider: 'google_play', reference },
          factory,
        );
        assert.equal(oldLookup.status, 'refunded');
        assert.equal(
          (
            await query(
              'SELECT g.id FROM entitlement_grants g JOIN payment_transactions t ON t.id=g.transaction_id WHERE t.order_id=$1',
              [oldLookup.id],
            )
          ).length,
          0,
        );
      },
    );
    await t.test(
      'database commit failure rolls back ledger; failed inbox delivery is retryable',
      async () => {
        const reference = 'rollback-' + prefix;
        refs.push(reference);
        facts.set(reference, {
          state: 'paid',
          transactionId: reference,
          sku: 'episode.1',
          accountToken: googleToken,
          amountMinor: 199,
          currency: 'USD',
          revoked: false,
          acknowledged: false,
        });
        await query(
          "CREATE FUNCTION store_fixture_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected commit failure'; END $$",
        );
        const beforeAck = ackCalls;
        try {
          await query(
            'CREATE CONSTRAINT TRIGGER store_fixture_commit AFTER INSERT ON store_purchases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_fixture_failure()',
          );
          await assert.rejects(
            submitStorePurchase(
              ids.user,
              { provider: 'google_play', reference },
              factory,
            ),
          );
          assert.equal(ackCalls, beforeAck);
          assert.equal(
            (
              await query(
                'SELECT id FROM purchase_orders WHERE request_hash=$1',
                [storeReferenceHash('google_play', reference)],
              )
            ).length,
            0,
          );
          assert.equal(
            (
              await query(
                'SELECT id FROM payment_transactions WHERE transaction_id=$1',
                [reference],
              )
            ).length,
            0,
          );
          await query('DROP TRIGGER store_fixture_commit ON store_purchases');
          const recovered = await submitStorePurchase(
            ids.user,
            { provider: 'google_play', reference },
            factory,
          );
          assert.equal(recovered.status, 'paid');
          nextEvent = {
            eventId: 'db-retry-' + prefix,
            reference: null,
            expectRevoked: false,
            signedRevocation: false,
          };
          await query(
            'CREATE TRIGGER store_fixture_inbox BEFORE INSERT ON store_inbox FOR EACH ROW EXECUTE FUNCTION store_fixture_failure()',
          );
          await assert.rejects(
            receiveStoreNotification(
              'app_store',
              appleId,
              'signed-test-event',
              new Headers(),
              factory,
            ),
          );
          assert.equal(
            (
              await query('SELECT id FROM store_inbox WHERE event_id=$1', [
                nextEvent.eventId,
              ])
            ).length,
            0,
          );
          await query('DROP TRIGGER store_fixture_inbox ON store_inbox');
          await receiveStoreNotification(
            'app_store',
            appleId,
            'signed-test-event',
            new Headers(),
            factory,
          );
          await processStoreMaintenance(factory);
          assert.equal(
            (
              await query<{ status: string }>(
                'SELECT status FROM store_inbox WHERE event_id=$1',
                [nextEvent.eventId],
              )
            )[0]?.status,
            'succeeded',
          );
        } finally {
          await query(
            'DROP TRIGGER IF EXISTS store_fixture_commit ON store_purchases',
          );
          await query(
            'DROP TRIGGER IF EXISTS store_fixture_inbox ON store_inbox',
          );
          await query('DROP FUNCTION store_fixture_failure()');
        }
        await assert.rejects(
          query('DELETE FROM store_purchases WHERE order_id=$1', [orderId]),
        );
      },
    );
    await t.test(
      'API never accepts caller prices or anonymous purchase verification',
      async () => {
        const app = createApp({ gateways: {}, storeGateways: factory });
        const response = await app.request('/api/v1/commerce/store/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            provider: 'app_store',
            reference: 'fake',
            amountMinor: 1,
          }),
        });
        assert.equal(response.status, 401);
      },
    );
    await t.test(
      'official Apple verifier rejects forged notifications; currency scaling is exact',
      async () => {
        const config = await currentStore('app_store');
        assert.ok(config);
        const gateway = appleGateway(config, { privateKey: appleKey });
        await assert.rejects(
          gateway.notification(
            JSON.stringify({
              signedPayload: 'eyJhbGciOiJFUzI1NiJ9.e30.ZmFrZQ',
            }),
            new Headers(),
          ),
        );
        assert.equal(minorUnits(1990n, 3, 'USD'), 199);
        assert.equal(minorUnits(1234000n, 3, 'JPY'), 1234);
        assert.equal(minorUnits(1234n, 3, 'KWD'), 1234);
        assert.equal(minorUnits(1234n, 3, 'IQD'), 1234);
        assert.equal(minorUnits(1230n, 3, 'AFN'), 123);
        assert.throws(() => minorUnits(1991n, 3, 'USD'));
      },
    );
  } finally {
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM store_inbox WHERE configuration_id=ANY($1::uuid[])',
        [versions],
      );
      await db.query(
        'DELETE FROM store_revocations WHERE app_identifier LIKE $1',
        ['com.yingke.test' + prefix.replaceAll('-', '')],
      );
      await db.query(
        'DELETE FROM store_purchases WHERE order_id IN(SELECT id FROM purchase_orders WHERE user_id=$1)',
        [ids.user],
      );
      await db.query('DELETE FROM entitlement_grants WHERE user_id=$1', [
        ids.user,
      ]);
      await db.query(
        'DELETE FROM payment_transactions WHERE order_id IN(SELECT id FROM purchase_orders WHERE user_id=$1)',
        [ids.user],
      );
      await db.query('DELETE FROM purchase_orders WHERE user_id=$1', [
        ids.user,
      ]);
      await db.query('DELETE FROM store_intents WHERE user_id=$1', [ids.user]);
      await db.query('DELETE FROM store_skus WHERE product_id=$1', [
        ids.product,
      ]);
      await db.query('DELETE FROM store_accounts WHERE user_id=$1', [ids.user]);
      await db.query('DELETE FROM product_prices WHERE product_id=$1', [
        ids.product,
      ]);
      await db.query('DELETE FROM commerce_products WHERE id=$1', [
        ids.product,
      ]);
      await db.query('DELETE FROM episodes WHERE id=$1', [ids.episode]);
      await db.query('DELETE FROM media_versions WHERE id=$1', [ids.version]);
      await db.query('DELETE FROM media_assets WHERE id=$1', [ids.media]);
      await db.query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
      await db.query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
      await db.query('DELETE FROM operation_assets WHERE id=$1', [ids.asset]);
      await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
        [ids.user, ids.other],
      ]);
      await db.query('DELETE FROM store_settings');
      for (const row of old)
        await db.query(
          'INSERT INTO store_settings SELECT * FROM json_populate_record(NULL::store_settings,$1)',
          [JSON.stringify(row)],
        );
      await db.query(
        'DELETE FROM store_config_versions WHERE id=ANY($1::uuid[])',
        [versions],
      );
      await db.query(
        'DELETE FROM admin_audit_logs WHERE request_id=$1 OR resource_id IN(SELECT id::text FROM purchase_orders WHERE user_id=$2)',
        [prefix, ids.user],
      );
    });
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await closeRuntime();
    await pool.end();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import {
  connectRuntime,
  closeRuntime,
  redis,
  key,
  digest,
} from '@shortvideo/runtime';
import { createApp } from '../src/app';
import { identityService, identify, refresh } from '../src/services/identity';
import {
  commerceService,
  playbackEntitlement,
  ownedOrder,
} from '../src/services/commerce';
import { minorFromDecimal } from '../src/adapters/payments';
import type {
  PaymentGateway,
  VerifiedPayment,
  GatewayOrder,
} from '../src/adapters/payments';
import type { UserTokens, Actor } from '@shortvideo/contracts';
import { permissions } from '@shortvideo/contracts';
import { email } from '@shortvideo/contracts';
import * as repo from '../src/repositories/commerce';
const prefix = randomUUID(),
  codes = new Map<string, string>(),
  users: string[] = [],
  resourceIds: string[] = [];
const delivery = {
  async send(_kind: string, identifier: string, code: string) {
    codes.set(identifier, code);
  },
};
const identity = identityService(delivery);
const actor: Actor = {
  id: 'system_admin',
  username: 'admin',
  role: 'system_admin',
  permissions: [...permissions],
};
async function register(label: string, guestToken?: string) {
  const identifier = label + '-' + prefix + '@example.test';
  const c = await identity.challenge(
    { kind: 'email', identifier, purpose: 'register' },
    label,
  );
  const user = await identity.register({
    challengeId: c.challengeId,
    code: codes.get(identifier) ?? '',
    password: 'a-strong-password-123',
    displayName: label,
    deviceLabel: '测试设备',
    ...(guestToken ? { guestToken } : {}),
  });
  users.push(user.user.id);
  return user;
}
test('registered identities, session security and purchase lifecycle', async (t) => {
  await connectRuntime();
  const oldEnabled = process.env.PAYMENTS_ENABLED,
    oldDistribution = process.env.PAYMENT_DISTRIBUTION;
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENT_DISTRIBUTION = 'direct_android';
  const state = new Map<string, VerifiedPayment>();
  const created = new Map<string, GatewayOrder>();
  const gateway: PaymentGateway = {
    name: 'stripe',
    merchantId: 'acct_fixture',
    statement: async () => [],
    environment: 'test',
    async create(order) {
      created.set(order.id, order);
      return {
        kind: 'redirect',
        url: 'https://checkout.stripe.com/test',
        payload: { sessionId: 'test' },
      };
    },
    async lookup(order) {
      return (
        state.get(order.id) ?? {
          state: 'pending',
          amountMinor: order.amountMinor,
          currency: order.currency,
          fullyRefunded: false,
        }
      );
    },
    async refund(order, refundId) {
      const s = state.get(order.id);
      if (s) state.set(order.id, { ...s, fullyRefunded: true });
      return { id: refundId, completed: true };
    },
    async hook() {
      throw new Error('No test hook bypass');
    },
  };
  const commerce = commerceService({ stripe: gateway });
  let first: UserTokens, second: UserTokens;
  let drama = '',
    episode = '',
    asset = '',
    upload = '',
    media = '',
    version = '';
  try {
    await t.test(
      'phone replacement requires current and new codes and revokes all sessions',
      async () => {
        const owner = await register('change-phone-owner');
        const otherAccount = await register('change-phone-other');
        const ownerActor = await identify('Bearer ' + owner.accessToken);
        const otherActor = await identify('Bearer ' + otherAccount.accessToken);
        const suffix = Date.now().toString().slice(-8);
        const oldNumber = '+1202' + suffix;
        const newNumber = '+1203' + suffix;
        await query(
          "INSERT INTO user_identities (user_id,kind,identifier) VALUES($1,'phone',$2)",
          [owner.user.id, oldNumber],
        );
        const oldProof = await identity.challenge(
          { kind: 'phone', identifier: oldNumber, purpose: 'change_phone_old' },
          prefix,
          ownerActor,
        );
        const newProof = await identity.challenge(
          { kind: 'phone', identifier: newNumber, purpose: 'change_phone_new' },
          prefix,
          ownerActor,
        );
        const current = {
          challengeId: oldProof.challengeId,
          code: codes.get(oldNumber) ?? '',
        };
        const replacement = {
          challengeId: newProof.challengeId,
          code: codes.get(newNumber) ?? '',
        };
        const wrong = (value: string) =>
          value === '123456' ? '000000' : '123456';
        await assert.rejects(
          identity.changePhone(otherActor, { current, replacement }),
          { code: 'PHONE_CHANGE_OLD_CODE_INVALID' },
        );
        await assert.rejects(
          identity.changePhone(ownerActor, {
            current,
            replacement: { ...replacement, code: wrong(replacement.code) },
          }),
          { code: 'INVALID_CODE' },
        );
        const competing = await Promise.allSettled([
          identity.changePhone(ownerActor, { current, replacement }),
          identity.changePhone(ownerActor, { current, replacement }),
        ]);
        assert.equal(
          competing.filter((result) => result.status === 'fulfilled').length,
          1,
        );
        assert.deepEqual(
          await query(
            "SELECT identifier FROM user_identities WHERE user_id=$1 AND kind='phone'",
            [owner.user.id],
          ),
          [{ identifier: newNumber }],
        );
        await assert.rejects(identify('Bearer ' + owner.accessToken), {
          code: 'SESSION_EXPIRED',
        });
        await assert.rejects(refresh(owner.refreshToken), { status: 401 });
      },
    );
    await t.test(
      'email register verifies once, guest remains isolated, password login and session rotation revoke replay',
      async () => {
        const app = createApp({ delivery, gateways: { stripe: gateway } });
        const response = await app.fetch(
          new Request('http://local/api/v1/devices', { method: 'POST' }),
          { remoteAddress: prefix },
        );
        const guest = (await response.json()) as {
          token: string;
          userId: string;
        };
        users.push(guest.userId);
        first = await register('first', guest.token);
        second = await register('second');
        assert.equal(first.user.kind, 'registered');
        assert.equal(
          email.parse('  Person@Example.Test  '),
          'person@example.test',
        );
        await assert.rejects(identify('Bearer ' + guest.token));
        const login = await identity.login(
          {
            email: first.user.email ?? '',
            password: 'a-strong-password-123',
            deviceLabel: '第二设备',
          },
          prefix,
        );
        const rotated = await refresh(login.refreshToken);
        assert.equal(
          (await identify('Bearer ' + rotated.accessToken)).userId,
          first.user.id,
        );
        await assert.rejects(refresh(login.refreshToken));
        await assert.rejects(identify('Bearer ' + rotated.accessToken));
        await assert.rejects(
          identity.login(
            {
              email: first.user.email ?? '',
              password: 'incorrect',
              deviceLabel: '测试',
            },
            prefix,
          ),
        );
      },
    );
    await t.test(
      'OTP attempt limit persists on failures, reset revokes all sessions, verified phone login creates a recoverable identity',
      async () => {
        const name = 'brute-' + prefix + '@example.test';
        const challenge = await identity.challenge(
          { kind: 'email', identifier: name, purpose: 'register' },
          'brute',
        );
        const correct = codes.get(name) ?? '';
        const incorrect = correct === '000000' ? '111111' : '000000';
        for (let i = 0; i < 5; i++)
          await assert.rejects(
            identity.register({
              challengeId: challenge.challengeId,
              code: incorrect,
              password: 'another-strong-pass',
              displayName: 'bad',
              deviceLabel: 'test',
            }),
          );
        await assert.rejects(
          identity.register({
            challengeId: challenge.challengeId,
            code: correct,
            password: 'another-strong-pass',
            displayName: 'bad',
            deviceLabel: 'test',
          }),
        );
        const phone =
          '+1555' + String(Math.floor(1000000 + Math.random() * 8999999));
        const p = await identity.challenge(
          { kind: 'phone', identifier: phone, purpose: 'login' },
          'phone',
        );
        const person = await identity.phoneLogin({
          challengeId: p.challengeId,
          code: codes.get(phone) ?? '',
          deviceLabel: 'phone',
        });
        users.push(person.user.id);
        assert.equal(person.user.phone, phone);
        await redis.del(
          key('rate:user:send:' + digest(first.user.email ?? '')),
        );
        const reset = await identity.challenge(
          {
            kind: 'email',
            identifier: first.user.email ?? '',
            purpose: 'reset',
          },
          'reset',
        );
        await identity.reset({
          challengeId: reset.challengeId,
          code: codes.get(first.user.email ?? '') ?? '',
          password: 'replacement-password-456',
        });
        await assert.rejects(identify('Bearer ' + first.accessToken));
        first = await identity.login(
          {
            email: first.user.email ?? '',
            password: 'replacement-password-456',
            deviceLabel: '重新登录',
          },
          'afterreset',
        );
      },
    );
    await t.test(
      'paid episode defaults deny, order ownership and concurrent idempotency, amount mismatch cannot grant',
      async () => {
        const [a] = await query<{ id: string }>(
          `INSERT INTO operation_assets(source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name) VALUES('generated','test',$1,'image/png',1,1,1,'system','test') RETURNING id`,
          ['commerce-' + prefix],
        );
        asset = a?.id ?? '';
        const [d] = await query<{ id: string }>(
          `INSERT INTO dramas(title,cover_asset_id,status,published_at) VALUES($1,$2,'published',now()) RETURNING id`,
          ['commerce-' + prefix, asset],
        );
        drama = d?.id ?? '';
        const [u] = await query<{ id: string }>(
          `INSERT INTO upload_sessions(kind,bucket,object_key,expected_bytes,created_by_actor,expires_at) VALUES('video','test',$1,1,'test',now()+interval '1 hour') RETURNING id`,
          [prefix],
        );
        upload = u?.id ?? '';
        const [m] = await query<{ id: string }>(
          'INSERT INTO media_assets(upload_session_id) VALUES($1) RETURNING id',
          [upload],
        );
        media = m?.id ?? '';
        const [v] = await query<{ id: string }>(
          `INSERT INTO media_versions(media_asset_id,version_no,template_version,status) VALUES($1,1,'test','ready') RETURNING id`,
          [media],
        );
        version = v?.id ?? '';
        const [e] = await query<{ id: string }>(
          `INSERT INTO episodes(drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,1,'test',$2,$3,'published',now(),'paid') RETURNING id`,
          [drama, media, version],
        );
        episode = e?.id ?? '';
        await assert.rejects(playbackEntitlement(first.user.id, episode));
        await commerce.setProduct(actor, prefix, {
          kind: 'episode',
          dramaId: drama,
          episodeId: episode,
          status: 'active',
          amountMinor: 299,
          currency: 'CNY',
        });
        const p = (await repo.products(drama))[0];
        assert.ok(p?.prices[0]);
        resourceIds.push(p.id);
        const input = {
          productId: p.id,
          priceId: p.prices[0].id,
          method: 'stripe' as const,
        };
        const key = randomUUID();
        const user = await identify('Bearer ' + first.accessToken);
        const [one, two] = await Promise.all([
          commerce.create(user, input, key),
          commerce.create(user, input, key),
        ]);
        assert.equal(one.order.id, two.order.id);
        assert.equal(created.size, 1);
        await assert.rejects(
          ownedOrder(
            one.order.id,
            await identify('Bearer ' + second.accessToken),
          ),
        );
        state.set(one.order.id, {
          state: 'paid',
          transactionId: 'tx-' + prefix,
          amountMinor: 1,
          currency: 'CNY',
          fullyRefunded: false,
        });
        await assert.rejects(commerce.reconcile(one.order.id));
        await assert.rejects(playbackEntitlement(first.user.id, episode));
        state.set(one.order.id, {
          state: 'paid',
          transactionId: 'tx-' + prefix,
          amountMinor: 299,
          currency: 'CNY',
          fullyRefunded: false,
        });
        await Promise.all([
          commerce.reconcile(one.order.id),
          commerce.reconcile(one.order.id),
        ]);
        await playbackEntitlement(first.user.id, episode);
        const [count] = await query<{ n: number }>(
          'SELECT count(*)::int AS n FROM entitlement_grants WHERE user_id=$1',
          [first.user.id],
        );
        assert.equal(count?.n, 1);
        await assert.rejects(commerce.create(user, input, randomUUID()));
      },
    );
    await t.test(
      'whole-drama purchase, overlapping refund sources and late paid cancelled orders preserve correct rights',
      async () => {
        await commerce.setProduct(actor, prefix, {
          kind: 'drama',
          dramaId: drama,
          episodeId: null,
          status: 'active',
          amountMinor: 999,
          currency: 'CNY',
        });
        const p = (await repo.products(drama)).find((p) => p.kind === 'drama');
        assert.ok(p?.prices[0]);
        resourceIds.push(p.id);
        const user = await identify('Bearer ' + first.accessToken);
        const whole = await commerce.create(
          user,
          { productId: p.id, priceId: p.prices[0].id, method: 'stripe' },
          randomUUID(),
        );
        await query(
          "UPDATE purchase_orders SET status='cancelled' WHERE id=$1",
          [whole.order.id],
        );
        state.set(whole.order.id, {
          state: 'paid',
          transactionId: 'whole-' + prefix,
          amountMinor: 999,
          currency: 'CNY',
          fullyRefunded: false,
        });
        await commerce.reconcile(whole.order.id);
        const [single] = await query<{ id: string }>(
          'SELECT o.id FROM purchase_orders o JOIN commerce_products p ON p.id=o.product_id WHERE o.user_id=$1 AND p.kind=$2',
          [first.user.id, 'episode'],
        );
        assert.ok(single);
        await commerce.refund(actor, prefix, single.id, '退款测试');
        await playbackEntitlement(first.user.id, episode);
        await commerce.refund(actor, prefix, whole.order.id, '整剧退款测试');
        await assert.rejects(playbackEntitlement(first.user.id, episode));
        await commerce.reconcile(single.id);
        await assert.rejects(playbackEntitlement(first.user.id, episode));
        assert.equal(minorFromDecimal('1.09'), 109);
        assert.throws(() => minorFromDecimal('1.001'));
      },
    );
    await t.test(
      'HTTP endpoints enforce account ownership, price input and store distribution restrictions',
      async () => {
        const app = createApp({ delivery, gateways: { stripe: gateway } });
        const call = (
          path: string,
          method = 'GET',
          body?: unknown,
          accessToken?: string,
        ) =>
          app.fetch(
            new Request('http://local/api/v1' + path, {
              method,
              headers: {
                'content-type': 'application/json',
                'idempotency-key': randomUUID(),
                ...(accessToken
                  ? { authorization: 'Bearer ' + accessToken }
                  : {}),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
            { remoteAddress: 'http-' + prefix },
          );
        assert.equal((await call('/auth/profile')).status, 401);
        const profile = await call(
          '/auth/profile',
          'GET',
          undefined,
          first.accessToken,
        );
        assert.equal(profile.status, 200);
        assert.equal(profile.headers.get('cache-control'), 'no-store');
        assert.equal(
          ((await profile.json()) as { id: string }).id,
          first.user.id,
        );
        const [own] = await query<{ id: string }>(
          'SELECT id FROM purchase_orders WHERE user_id=$1 LIMIT 1',
          [first.user.id],
        );
        assert.ok(own);
        assert.equal(
          (
            await call(
              '/commerce/orders/' + own.id,
              'GET',
              undefined,
              second.accessToken,
            )
          ).status,
          404,
        );
        const product = (await repo.products(drama))[0];
        assert.ok(product?.prices[0]);
        const input = {
          productId: product.id,
          priceId: product.prices[0].id,
          method: 'stripe',
        };
        assert.equal(
          (
            await call(
              '/commerce/orders',
              'POST',
              { ...input, amountMinor: 1 },
              first.accessToken,
            )
          ).status,
          400,
        );
        for (const distribution of [
          'app_store',
          'google_play',
          'unconfigured',
        ]) {
          process.env.PAYMENT_DISTRIBUTION = distribution;
          process.env.PAYMENTS_ENABLED = 'false';
          assert.ok(
            (
              (await (await call('/commerce/methods')).json()) as {
                methods: string[];
              }
            ).methods.includes('stripe'),
          );
        }
        process.env.PAYMENT_DISTRIBUTION = 'direct_android';
      },
    );
    await t.test(
      'full-refund notifications must match authoritative transactions and cannot revive entitlements',
      async () => {
        const product = (await repo.products(drama)).find(
          (p) => p.kind === 'episode',
        );
        assert.ok(product?.prices[0]);
        const order = await commerce.create(
          await identify('Bearer ' + second.accessToken),
          {
            productId: product.id,
            priceId: product.prices[0].id,
            method: 'stripe',
          },
          randomUUID(),
        );
        const payment: VerifiedPayment = {
          state: 'paid',
          transactionId: 'hint-' + prefix,
          amountMinor: 299,
          currency: 'CNY',
          fullyRefunded: false,
        };
        state.set(order.order.id, payment);
        await commerce.reconcile(order.order.id);
        await playbackEntitlement(second.user.id, episode);
        const event = {
          provider: 'stripe' as const,
          orderId: order.order.id,
          eventId: 'refund-' + prefix,
          fullRefund: {
            transactionId: payment.transactionId ?? '',
            amountMinor: 299,
            currency: 'CNY',
          },
        };
        await assert.rejects(
          commerce.reconcile(order.order.id, {
            ...event,
            fullRefund: { ...event.fullRefund, amountMinor: 1 },
          }),
        );
        await playbackEntitlement(second.user.id, episode);
        await commerce.reconcile(order.order.id, event);
        await assert.rejects(playbackEntitlement(second.user.id, episode));
        await commerce.reconcile(order.order.id);
        assert.equal((await repo.order(order.order.id))?.status, 'refunded');
        await assert.rejects(playbackEntitlement(second.user.id, episode));
      },
    );
    await t.test(
      'pending refunds retain provider identity for polling and revoke only after confirmation',
      async () => {
        const product = (await repo.products(drama)).find(
          (p) => p.kind === 'drama',
        );
        assert.ok(product?.prices[0]);
        let calls = 0;
        const delayed = commerceService({
          stripe: {
            ...gateway,
            async refund(_order, _id, _transaction, providerRefundId) {
              calls++;
              assert.equal(
                providerRefundId,
                calls === 1 ? undefined : 're-pending-' + prefix,
              );
              return { id: 're-pending-' + prefix, completed: calls > 1 };
            },
          },
        });
        const order = await delayed.create(
          await identify('Bearer ' + second.accessToken),
          {
            productId: product.id,
            priceId: product.prices[0].id,
            method: 'stripe',
          },
          randomUUID(),
        );
        state.set(order.order.id, {
          state: 'paid',
          transactionId: 'pending-refund-' + prefix,
          amountMinor: 999,
          currency: 'CNY',
          fullyRefunded: false,
        });
        await delayed.reconcile(order.order.id);
        await delayed.refund(
          actor,
          prefix,
          order.order.id,
          'asynchronous refund',
        );
        await playbackEntitlement(second.user.id, episode);
        assert.equal((await repo.order(order.order.id))?.status, 'paid');
        await delayed.retryRefund(order.order.id);
        assert.equal((await repo.order(order.order.id))?.status, 'refunded');
        await assert.rejects(playbackEntitlement(second.user.id, episode));
        await delayed.retryRefund(order.order.id);
        assert.equal(calls, 2);
      },
    );
    await t.test(
      'bound identity challenges cannot be used by another account and account closure revokes tokens',
      async () => {
        const a = await identify('Bearer ' + second.accessToken);
        const address = 'bound-' + prefix + '@example.test';
        const bind = await identity.challenge(
          { kind: 'email', identifier: address, purpose: 'bind' },
          'bind',
          a,
        );
        await assert.rejects(
          identity.bind(await identify('Bearer ' + first.accessToken), {
            challengeId: bind.challengeId,
            code: codes.get(address) ?? '',
          }),
        );
        await redis.del(
          key('rate:user:send:' + digest(second.user.email ?? '')),
        );
        const close = await identity.challenge(
          {
            kind: 'email',
            identifier: second.user.email ?? '',
            purpose: 'close',
          },
          'close',
          a,
        );
        await identity.close(a, {
          challengeId: close.challengeId,
          code: codes.get(second.user.email ?? '') ?? '',
        });
        await assert.rejects(identify('Bearer ' + second.accessToken));
      },
    );
  } finally {
    if (oldEnabled === undefined) delete process.env.PAYMENTS_ENABLED;
    else process.env.PAYMENTS_ENABLED = oldEnabled;
    if (oldDistribution === undefined) delete process.env.PAYMENT_DISTRIBUTION;
    else process.env.PAYMENT_DISTRIBUTION = oldDistribution;
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM payment_events WHERE order_id IN(SELECT id FROM purchase_orders WHERE user_id=ANY($1::uuid[]))',
        [users],
      );
      await db.query(
        'DELETE FROM refunds WHERE order_id IN(SELECT id FROM purchase_orders WHERE user_id=ANY($1::uuid[]))',
        [users],
      );
      await db.query(
        'DELETE FROM entitlement_grants WHERE user_id=ANY($1::uuid[])',
        [users],
      );
      await db.query(
        'DELETE FROM payment_transactions WHERE order_id IN(SELECT id FROM purchase_orders WHERE user_id=ANY($1::uuid[]))',
        [users],
      );
      await db.query(
        'DELETE FROM purchase_orders WHERE user_id=ANY($1::uuid[])',
        [users],
      );
    });
    await query('DELETE FROM product_prices WHERE product_id=ANY($1::uuid[])', [
      resourceIds,
    ]);
    await query('DELETE FROM commerce_products WHERE id=ANY($1::uuid[])', [
      resourceIds,
    ]);
    if (episode) await query('DELETE FROM episodes WHERE id=$1', [episode]);
    if (version)
      await query('DELETE FROM media_versions WHERE id=$1', [version]);
    if (media) await query('DELETE FROM media_assets WHERE id=$1', [media]);
    if (upload)
      await query('DELETE FROM upload_sessions WHERE id=$1', [upload]);
    if (drama) await query('DELETE FROM dramas WHERE id=$1', [drama]);
    if (asset) await query('DELETE FROM operation_assets WHERE id=$1', [asset]);
    await query('DELETE FROM identity_challenges WHERE identifier LIKE $1', [
      '%' + prefix + '%',
    ]);
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await query('DELETE FROM admin_audit_logs WHERE request_id=$1', [prefix]);
    await closeRuntime();
    await pool.end();
  }
});

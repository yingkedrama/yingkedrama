import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import {
  connectRuntime,
  closeRuntime,
  redis,
  key,
  digest,
  env,
  storage,
} from '@shortvideo/runtime';
import { createApp } from '../src/app';
import { wrapMediaKey } from '@shortvideo/runtime/media-crypto';
import {
  authorizeMedia,
  createPlayback,
  renewPlayback,
} from '../src/services/media';
import {
  protectedPlayback,
  renewProtectedPlayback,
  revalidateProtectedPlayback,
} from '../src/services/protected-playback';
import {
  issueDeviceChallenge,
  removeVerifiedDevice,
} from '../src/services/verified-devices';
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
import * as p2p from '../src/services/media-p2p';
import {
  confirmPaidTransition,
  preparePaidTransition,
} from '../src/services/paid-media-transition';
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
    version = '',
    paidChange = '',
    paidOutput = '';
  try {
    await t.test(
      'retired phone endpoints reject old proof and email-only bind rejects it too',
      async () => {
        const owner = await register('retired-phone');
        const proofCode = '123456';
        const oldNumber =
          '+1555' + String(Math.floor(1000000 + Math.random() * 8999999));
        const [proof] = await query<{ id: string }>(
          "INSERT INTO identity_challenges(kind,identifier,purpose,actor_id,code_hash,state) VALUES('phone',$1,'bind',$2,$3,'ready') RETURNING id",
          [oldNumber, owner.user.id, digest(oldNumber + ':bind:' + proofCode)],
        );
        assert.ok(proof);
        const app = createApp({ delivery, gateways: { stripe: gateway } });
        const call = (path: string, body: object) =>
          app.request('/api/v1/auth' + path, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + owner.accessToken,
            },
            body: JSON.stringify(body),
          });
        for (const path of ['/phone', '/phone-change']) {
          assert.equal(
            (await call(path, { challengeId: proof.id, code: proofCode }))
              .status,
            410,
          );
        }
        assert.equal(
          (
            await call('/challenges', {
              kind: 'phone',
              identifier: oldNumber,
              purpose: 'bind',
            })
          ).status,
          400,
        );
        assert.equal(
          (await call('/bind', { challengeId: proof.id, code: proofCode }))
            .status,
          400,
        );
        assert.equal(codes.has(oldNumber), false);
        assert.deepEqual(
          await query('SELECT kind FROM user_identities WHERE user_id=$1', [
            owner.user.id,
          ]),
          [{ kind: 'email' }],
        );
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
      'OTP attempt limit persists on failures and email reset revokes all sessions',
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
      'enabling a single episode makes it paid atomically, with purchase ownership and idempotency',
      async (test) => {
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
        const freePlaylist =
          '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg00000.ts\n#EXT-X-ENDLIST\n';
        await query(
          `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec)
          VALUES($1,'test','hls',$2,$3,16,4000,640,360,'h264')`,
          [
            version,
            env.S3_BUCKET_MEDIA,
            'videos/' +
              media +
              '/' +
              version +
              '/' +
              randomUUID() +
              '/index.m3u8',
          ],
        );
        await query(
          'INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,$3,1)',
          [version, wrapMediaKey(randomBytes(16), version), freePlaylist],
        );

        const [e] = await query<{ id: string }>(
          `INSERT INTO episodes(drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at) VALUES($1,1,'test',$2,$3,'published',now()) RETURNING id`,
          [drama, media, version],
        );
        episode = e?.id ?? '';
        await playbackEntitlement(first.user.id, episode);
        await test.test(
          'production offers free peers by default; unavailable peers keep the HTTPS lease',
          async () => {
            const names = [
              'VERCEL_TARGET_ENV',
              'VERCEL_ENV',
              'MEDIA_P2P_ENABLED',
              'MEDIA_P2P_FREE_DRAMAS',
              'MEDIA_P2P_SIGNING_KEY',
            ] as const;
            const previous = names.map((name) => process.env[name]);
            const app = createApp();
            const bearer = 'Bearer ' + first.accessToken;
            const owner = await identify(bearer);
            const open = () => createPlayback(owner, bearer, episode);
            const join = (id: string) =>
              app.request('/api/v1/media-p2p/join', {
                method: 'POST',
                headers: {
                  Authorization: bearer,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  playback: id,
                  quality: '720p',
                  upload: false,
                }),
              });
            try {
              for (const name of names) delete process.env[name];
              process.env.VERCEL_ENV = 'preview';
              process.env.MEDIA_P2P_SIGNING_KEY = generateKeyPairSync('ec', {
                namedCurve: 'prime256v1',
              })
                .privateKey.export({ type: 'pkcs8', format: 'der' })
                .toString('base64');
              assert.equal((await open()).p2p, undefined);
              process.env.VERCEL_ENV = 'production';
              const playback = await open();
              assert.equal(playback.p2p, undefined);
              assert.equal(
                (await join(playback.playbackSessionId)).status,
                404,
              );
              const token = new URL(playback.url).pathname.split('/')[2] ?? '';
              assert.equal(
                (await authorizeMedia(token, 'seg00000.ts')).versionId,
                version,
              );

              await query(
                'INSERT INTO media_segment_digests(media_version_id,segment,bytes,sha256) VALUES($1,$2,$3,$4)',
                [version, 'seg00000.ts', 16, 'a'.repeat(64)],
              );
              process.env.MEDIA_P2P_FREE_DRAMAS = randomUUID(); // Legacy setting must no longer restrict titles.
              const eligible = await open();
              assert.equal(eligible.p2p, 'free');
              const ready = await join(eligible.playbackSessionId);
              assert.equal(ready.status, 200);
              const { peer } = (await ready.json()) as { peer: string };
              await p2p.leave(await p2p.connection(peer, owner, bearer));

              process.env.MEDIA_P2P_ENABLED = '0';
              assert.equal((await open()).p2p, undefined);
              delete process.env.MEDIA_P2P_ENABLED;
              process.env.MEDIA_P2P_SIGNING_KEY = 'invalid';
              assert.equal((await open()).p2p, undefined);
            } finally {
              for (const [index, name] of names.entries()) {
                const value = previous[index];
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
              }
            }
          },
        );
        const product = {
          kind: 'episode',
          dramaId: drama,
          episodeId: episode,
          status: 'active',
          amountMinor: 299,
          currency: 'CNY',
        } as const;
        const draft = await commerce.setProduct(actor, prefix, {
          ...product,
          status: 'disabled',
        });
        resourceIds.push(draft.id);
        const [draftProduct] = await repo.products(drama);
        assert.ok(draftProduct);
        const withoutChannels = commerceService({});
        withoutChannels.methods = async () => ({ enabled: false, methods: [] });
        const activation = { ...product, rowVersion: draftProduct.rowVersion };
        await assert.rejects(
          withoutChannels.setProduct(actor, prefix, activation),
          { code: 'PAYMENT_NOT_CONFIGURED' },
        );
        assert.deepEqual((await repo.products(drama))[0], draftProduct);
        await playbackEntitlement(first.user.id, episode);
        await assert.rejects(commerce.setProduct(actor, prefix, activation), {
          constraint: 'paid_media_transition_required',
        });
        await playbackEntitlement(first.user.id, episode);
        const prepared = await preparePaidTransition(
          actor,
          prefix,
          drama,
          { kind: 'episode', episodeId: episode },
          true,
        );
        assert.ok(prepared?.episodes[0]);
        paidChange = prepared.id;
        const candidate = prepared.episodes[0].versionId;
        const preview = [{ id: episode, versionId: candidate }];
        await assert.rejects(
          confirmPaidTransition(
            actor,
            prefix,
            drama,
            paidChange,
            preview,
            true,
          ),
          { code: 'PAID_TRANSITION_NOT_READY' },
        );
        await playbackEntitlement(first.user.id, episode);
        const playlist =
          '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg00000.ts\n#EXT-X-ENDLIST\n';
        const ciphertext = Buffer.alloc(16, 123);
        paidOutput =
          'videos/' +
          media +
          '/' +
          candidate +
          '/' +
          randomUUID() +
          '/index.m3u8';
        await storage.put(
          env.S3_BUCKET_MEDIA,
          paidOutput,
          Buffer.from(playlist),
          'application/vnd.apple.mpegurl',
        );
        await query("UPDATE media_versions SET status='ready' WHERE id=$1", [
          candidate,
        ]);
        await query(
          "UPDATE transcode_jobs SET status='succeeded',progress=100 WHERE media_version_id=$1",
          [candidate],
        );
        await query(
          `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec)
          VALUES($1,'test','hls',$2,$3,16,4000,640,360,'h264')`,
          [candidate, env.S3_BUCKET_MEDIA, paidOutput],
        );
        await query(
          'INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,$3,1)',
          [candidate, wrapMediaKey(randomBytes(16), candidate), playlist],
        );
        await query(
          "INSERT INTO media_segment_digests(media_version_id,segment,bytes,sha256) VALUES($1,'seg00000.ts',16,$2)",
          [candidate, createHash('sha256').update(ciphertext).digest('hex')],
        );
        const before = await createPlayback(
          await identify('Bearer ' + first.accessToken),
          'Bearer ' + first.accessToken,
          episode,
        );
        await confirmPaidTransition(
          actor,
          prefix,
          drama,
          paidChange,
          preview,
          true,
        );
        version = candidate;
        await assert.rejects(
          authorizeMedia(new URL(before.url).pathname.split('/')[2] ?? ''),
          { code: 'MEDIA_UNAUTHORIZED' },
        );
        await commerce.setProduct(actor, prefix, activation);
        await assert.rejects(playbackEntitlement(first.user.id, episode), {
          code: 'PURCHASE_REQUIRED',
        });
        await test.test(
          'trial sessions cannot read paid segments or survive a disabled preview',
          async () => {
            const clip = randomUUID(),
              bearer = 'Bearer ' + first.accessToken,
              viewer = await identify(bearer);
            const open = () => createPlayback(viewer, bearer, episode);
            try {
              await query('UPDATE episodes SET trial_seconds=2 WHERE id=$1', [
                episode,
              ]);
              await assert.rejects(open(), { code: 'PURCHASE_REQUIRED' });
              await query(
                `INSERT INTO episode_trial_clips(id,version_id,seconds,bucket,object_key,playlist,wrapped_key) VALUES($1,$2,2,$3,$4,$5,$6)`,
                [
                  clip,
                  candidate,
                  env.S3_BUCKET_MEDIA,
                  'videos/trials/' + clip + '/index.m3u8',
                  freePlaylist.replace('4,', '2,'),
                  wrapMediaKey(randomBytes(16), clip),
                ],
              );
              const trial = await open();
              assert.equal(trial.durationMs, 2000);
              assert.equal(trial.versionId, clip);
              const token = new URL(trial.url).pathname.split('/')[2] ?? '';
              assert.equal(
                (await authorizeMedia(token, 'seg00000.ts')).versionId,
                clip,
              );
              assert.equal((await authorizeMedia(token)).lowPlaylist, null);
              await assert.rejects(authorizeMedia(token, 'seg00001.ts'), {
                code: 'NOT_FOUND',
              });
              await assert.rejects(authorizeMedia(token, 'seg10000.ts'), {
                code: 'NOT_FOUND',
              });
              await renewPlayback(viewer, bearer, trial.playbackSessionId);
              await query('UPDATE episodes SET trial_seconds=0 WHERE id=$1', [
                episode,
              ]);
              await assert.rejects(authorizeMedia(token), {
                code: 'MEDIA_UNAUTHORIZED',
              });
              await assert.rejects(
                renewPlayback(viewer, bearer, trial.playbackSessionId),
                { code: 'MEDIA_UNAUTHORIZED' },
              );
            } finally {
              await query('UPDATE episodes SET trial_seconds=0 WHERE id=$1', [
                episode,
              ]);
              await query('DELETE FROM playback_sessions WHERE trial_id=$1', [
                clip,
              ]);
              await query('DELETE FROM episode_trial_clips WHERE id=$1', [
                clip,
              ]);
            }
          },
        );
        await assert.rejects(
          commerce.accessPolicy(actor, prefix, episode, 'free'),
          { code: 'EPISODE_ON_SALE' },
        );
        const p = (await repo.products(drama))[0];
        assert.ok(p?.prices[0]);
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
      'pending single-episode and whole-drama orders can be recovered, cancelled and replaced',
      async () => {
        const buyer = await register('pending-purchase');
        const user = await identify('Bearer ' + buyer.accessToken);
        const products = await repo.products(drama);
        const single = products.find(
          (product) => product.episodeId === episode,
        );
        const whole = products.find((product) => product.kind === 'drama');
        assert.ok(single?.prices[0] && whole?.prices[0]);
        const input = {
          productId: single.id,
          priceId: single.prices[0].id,
          method: 'stripe' as const,
        };
        const bundle = {
          ...input,
          productId: whole.id,
          priceId: whole.prices[0].id,
        };
        const unavailable = commerceService({
          stripe: {
            ...gateway,
            create: async () => {
              throw new Error('gateway did not return checkout');
            },
          },
        });
        await assert.rejects(
          unavailable.create(user, input, randomUUID()),
          /gateway did not return checkout/,
        );

        const app = createApp({ delivery, gateways: { stripe: gateway } });
        const request = (
          path: string,
          method = 'GET',
          token = buyer.accessToken,
        ) =>
          app.request('/api/v1/commerce/orders' + path, {
            method,
            headers: { Authorization: 'Bearer ' + token },
          });
        const pendingPath = '/pending?dramaId=' + drama;
        const episodePath = pendingPath + '&episodeId=' + episode;
        const recovered = await request(episodePath);
        assert.equal(recovered.status, 200);
        const { order } = await recovered.json();
        assert.equal(order.episodeId, episode);
        assert.equal(order.status, 'pending');
        assert.equal(
          (await (await request(pendingPath)).json()).order.id,
          order.id,
        );
        assert.deepEqual(
          await (await request(pendingPath, 'GET', first.accessToken)).json(),
          { order: null },
        );
        assert.equal(
          (await request('/' + order.id + '/cancel', 'POST', first.accessToken))
            .status,
          404,
        );
        await assert.rejects(commerce.create(user, bundle, randomUUID()), {
          code: 'ORDER_PENDING',
        });
        await assert.rejects(
          commerce.create(
            user,
            { ...input, method: 'apple_pay' },
            randomUUID(),
          ),
          { code: 'ORDER_PENDING' },
        );

        const resumed = await request('/' + order.id + '/checkout', 'POST');
        assert.equal(resumed.status, 200);
        assert.equal((await resumed.json()).kind, 'redirect');
        assert.ok(created.has(order.id));
        for (const attempt of [1, 2]) {
          const cancelled = await request('/' + order.id + '/cancel', 'POST');
          assert.equal(cancelled.status, 200, 'cancel attempt ' + attempt);
          assert.equal((await cancelled.json()).order.status, 'cancelled');
        }
        assert.deepEqual(await (await request(episodePath)).json(), {
          order: null,
        });

        const [episodeAttempt, bundleAttempt] = await Promise.allSettled([
          commerce.create(user, input, randomUUID()),
          commerce.create(user, bundle, randomUUID()),
        ]);
        assert.ok(
          episodeAttempt.status === 'fulfilled' ||
            bundleAttempt.status === 'fulfilled',
        );
        const createdOrder =
          episodeAttempt.status === 'fulfilled'
            ? episodeAttempt
            : bundleAttempt;
        const blocked =
          episodeAttempt.status === 'fulfilled'
            ? bundleAttempt
            : episodeAttempt;
        assert.equal(blocked.status, 'rejected');
        assert.equal(blocked.reason.code, 'ORDER_PENDING');
        assert.equal(createdOrder.status, 'fulfilled');
        await commerce.cancel(user, createdOrder.value.order.id);

        const newWhole = await commerce.create(user, bundle, randomUUID());
        assert.equal(
          (await (await request(episodePath)).json()).order.id,
          newWhole.order.id,
        );
        await assert.rejects(commerce.create(user, input, randomUUID()), {
          code: 'ORDER_PENDING',
        });
        await query('UPDATE purchase_orders SET expires_at=now() WHERE id=$1', [
          newWhole.order.id,
        ]);
        assert.equal(
          (await (await request('/' + newWhole.order.id)).json()).status,
          'expired',
        );
        assert.deepEqual(await (await request(episodePath)).json(), {
          order: null,
        });
        assert.equal(
          (await request('/' + newWhole.order.id + '/checkout', 'POST')).status,
          409,
        );
        const newSingle = await commerce.create(user, input, randomUUID());
        assert.notEqual(newSingle.order.id, order.id);
        await commerce.cancel(user, newSingle.order.id);

        let markCheckoutStarted: (id: string) => void = () => {};
        let releaseCheckout: () => void = () => {};
        const checkoutStarted = new Promise<string>((resolve) => {
          markCheckoutStarted = resolve;
        });
        const waitForRelease = new Promise<void>((resolve) => {
          releaseCheckout = resolve;
        });
        const delayed = commerceService({
          stripe: {
            ...gateway,
            async create(order) {
              markCheckoutStarted(order.id);
              await waitForRelease;
              return gateway.create(order);
            },
          },
        });
        const creatingOrder = delayed.create(user, bundle, randomUUID());
        try {
          const id = await Promise.race([
            checkoutStarted,
            creatingOrder.then(() => assert.fail('Expected delayed checkout')),
          ]);
          assert.equal((await commerce.cancel(user, id)).status, 'cancelled');
        } finally {
          releaseCheckout();
        }
        const cancelledDuringCheckout = await creatingOrder;
        assert.equal(cancelledDuringCheckout.order.status, 'cancelled');
        assert.equal(cancelledDuringCheckout.checkout, null);
      },
    );
    await t.test(
      'device-bound paid playback verifies possession, serializes device switches, and rechecks revocations',
      async () => {
        const verified = [
          await identify('Bearer ' + first.accessToken),
          await identify(
            'Bearer ' +
              (
                await identity.login(
                  {
                    email: first.user.email ?? '',
                    password: 'replacement-password-456',
                    deviceLabel: '第二台测试设备',
                  },
                  prefix,
                )
              ).accessToken,
          ),
        ];
        const owner = verified[0],
          other = verified[1];
        assert.ok(owner?.sessionId && other?.sessionId);
        const fingerprint = () =>
          generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const bound = [fingerprint(), fingerprint()];
        const saved = {
          policy: process.env.MEDIA_DEVICE_POLICY,
          secret: process.env.MEDIA_DEVICE_LEASE_SECRET,
          delivery: process.env.MEDIA_DEVICE_DELIVERY,
        };
        let deviceIds: string[] = [];
        try {
          const [product] = (await repo.products(drama)).filter(
            (product) => product.kind === 'episode',
          );
          assert.ok(product?.prices[0]);
          const paid = await commerce.create(
            owner,
            {
              productId: product.id,
              priceId: product.prices[0].id,
              method: 'stripe',
            },
            randomUUID(),
          );
          state.set(paid.order.id, {
            state: 'paid',
            transactionId: 'device-test-' + prefix,
            amountMinor: 299,
            currency: 'CNY',
            fullyRefunded: false,
          });
          await commerce.reconcile(paid.order.id);
          const bearer = 'Bearer ' + first.accessToken;
          delete process.env.MEDIA_DEVICE_POLICY;
          const legacy = await createPlayback(owner, bearer, episode);
          const token = new URL(legacy.url).pathname.split('/')[2] ?? '';
          await authorizeMedia(token, 'seg00000.ts');
          process.env.MEDIA_DEVICE_POLICY = drama;
          process.env.MEDIA_DEVICE_LEASE_SECRET =
            randomBytes(32).toString('hex');
          await assert.rejects(createPlayback(owner, bearer, episode), {
            code: 'DEVICE_PROOF_REQUIRED',
          });
          await assert.rejects(
            renewPlayback(owner, bearer, legacy.playbackSessionId),
            { code: 'DEVICE_PROOF_REQUIRED' },
          );
          await assert.rejects(authorizeMedia(token, 'seg00000.ts'), {
            code: 'MEDIA_UNAUTHORIZED',
          });

          deviceIds = await transaction(async (db) => {
            const added = [];
            for (const [index, key] of bound.entries()) {
              const pub = key.publicKey
                .export({ format: 'der', type: 'spki' })
                .toString('base64url');
              const [row] = await query<{ id: string }>(
                "INSERT INTO verified_devices(user_id,slot,platform,public_key,media_public_key) VALUES($1,$2,'android',$3,$3) RETURNING id",
                [owner.userId, index + 1, pub],
                db,
              );
              assert.ok(row);
              await db.query(
                'UPDATE user_sessions SET verified_device_id=$2 WHERE id=$1',
                [verified[index]?.sessionId, row.id],
              );
              added.push(row.id);
            }
            return added;
          });
          const makeProof = async (
            index: number,
            purpose: 'play' | 'renew',
            id: string,
            signer = index,
          ) => {
            const key = bound[signer],
              deviceId = deviceIds[index];
            assert.ok(key && deviceId);
            const { challenge } = await issueDeviceChallenge(
              purpose,
              verified[index]?.sessionId ?? undefined,
            );
            return {
              deviceId,
              challenge,
              assertion: sign(
                'sha256',
                Buffer.from(
                  ['yk-device-v1', purpose, challenge, id].join('\n'),
                ),
                key.privateKey,
              ).toString('base64url'),
            };
          };
          await assert.rejects(
            protectedPlayback(
              owner,
              episode,
              await makeProof(0, 'play', episode, 1),
            ),
            { code: 'DEVICE_PROOF_REQUIRED' },
          );
          await assert.rejects(
            protectedPlayback(
              other,
              episode,
              await makeProof(0, 'play', episode),
            ),
            { code: 'DEVICE_CHALLENGE_INVALID' },
          );
          const attempt = async (index: number, individual: typeof owner) =>
            protectedPlayback(
              individual,
              episode,
              await makeProof(index, 'play', episode),
            );
          const results = await Promise.allSettled([
            attempt(0, owner),
            attempt(1, other),
          ]);
          const winner = results.findIndex(
            (result) => result.status === 'fulfilled',
          );
          const loser = 1 - winner;
          const active = results[winner];
          assert.ok(active?.status === 'fulfilled');
          assert.deepEqual(results[loser]?.status, 'rejected');
          assert.equal(
            (results[loser] as PromiseRejectedResult).reason.code,
            'PLAYBACK_DEVICE_LIMIT',
          );
          const activeIdentity = verified[winner],
            inactiveIdentity = verified[loser],
            activeDevice = deviceIds[winner];
          assert.ok(activeIdentity && inactiveIdentity && activeDevice);
          const lease = active.value;
          assert.deepEqual([lease.videoWidth, lease.videoHeight], [640, 360]);
          assert.equal(lease.renewAfterSeconds, 45);
          assert.ok(Date.parse(lease.expiresAt) - Date.now() <= 60_000);
          assert.match(lease.url, /\/media\/v2\//);
          await revalidateProtectedPlayback(lease.playbackSessionId, version);
          const nextProof = await makeProof(
            winner,
            'renew',
            lease.playbackSessionId,
          );
          const renewed = await renewProtectedPlayback(
            activeIdentity,
            lease.playbackSessionId,
            nextProof,
          );
          assert.notEqual(renewed.mediaLease, lease.mediaLease);
          await assert.rejects(
            renewProtectedPlayback(
              activeIdentity,
              lease.playbackSessionId,
              nextProof,
            ),
            { code: 'DEVICE_CHALLENGE_INVALID' },
          );
          await query("UPDATE episodes SET status='offline' WHERE id=$1", [
            episode,
          ]);
          await assert.rejects(
            renewProtectedPlayback(
              activeIdentity,
              lease.playbackSessionId,
              await makeProof(winner, 'renew', lease.playbackSessionId),
            ),
            { code: 'SECURE_PLAYBACK_UNAVAILABLE' },
          );
          await query("UPDATE episodes SET status='published' WHERE id=$1", [
            episode,
          ]);

          const app = createApp();
          assert.equal(
            (
              await app.request(
                '/internal/media/device-revalidate?session=' +
                  lease.playbackSessionId +
                  '&version=' +
                  version,
              )
            ).status,
            403,
          );
          await transaction((db) =>
            removeVerifiedDevice(db, owner.userId, activeDevice),
          );
          await assert.rejects(
            revalidateProtectedPlayback(lease.playbackSessionId, version),
            { code: 'MEDIA_UNAUTHORIZED' },
          );
          await assert.rejects(attempt(loser, inactiveIdentity), {
            code: 'PLAYBACK_DEVICE_LIMIT',
          });
          const firstRevoked = deviceIds[loser];
          assert.ok(firstRevoked);
          await assert.rejects(
            transaction((db) =>
              removeVerifiedDevice(db, owner.userId, firstRevoked),
            ),
            { code: 'DEVICE_REPLACEMENT_LIMIT' },
          );
          await query(
            "UPDATE playback_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",
            [lease.playbackSessionId],
          );
          const next = await attempt(loser, inactiveIdentity);
          await commerce.refund(
            actor,
            prefix,
            paid.order.id,
            '设备播放撤权测试',
          );
          await assert.rejects(
            renewProtectedPlayback(
              inactiveIdentity,
              next.playbackSessionId,
              await makeProof(loser, 'renew', next.playbackSessionId),
            ),
            { code: 'PURCHASE_REQUIRED' },
          );
          await assert.rejects(
            revalidateProtectedPlayback(next.playbackSessionId, version),
            { code: 'MEDIA_UNAUTHORIZED' },
          );
        } finally {
          for (const [field, value] of [
            ['MEDIA_DEVICE_POLICY', saved.policy],
            ['MEDIA_DEVICE_LEASE_SECRET', saved.secret],
            ['MEDIA_DEVICE_DELIVERY', saved.delivery],
          ] as const)
            if (value === undefined) delete process.env[field];
            else process.env[field] = value;
          await query("UPDATE episodes SET status='published' WHERE id=$1", [
            episode,
          ]);
          await query('DELETE FROM playback_sessions WHERE episode_id=$1', [
            episode,
          ]);
          await query(
            'UPDATE user_sessions SET verified_device_id=NULL,revoked_at=CASE WHEN id=$2 THEN NULL ELSE revoked_at END WHERE verified_device_id=ANY($1::uuid[])',
            [deviceIds, owner.sessionId],
          );
          await query('DELETE FROM verified_devices WHERE id=ANY($1::uuid[])', [
            deviceIds,
          ]);
        }
      },
    );
    await t.test(
      'P2P requires both purchases, authenticates the device, and spends each validated ciphertext ticket once',
      async () => {
        const names = [
          'MEDIA_P2P_ENABLED',
          'MEDIA_P2P_PAID_DRAMAS',
          'MEDIA_DEVICE_POLICY',
          'MEDIA_DEVICE_LEASE_SECRET',
          'MEDIA_P2P_SIGNING_KEY',
        ] as const;
        const previous = names.map((name) => process.env[name]);
        const clients = await Promise.all(
          [first, second].map(async (u) => {
            const bearer = 'Bearer ' + u.accessToken;
            return {
              bearer,
              owner: await identify(bearer),
              key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
            };
          }),
        );
        const [product] = (await repo.products(drama)).filter(
          (p) => p.kind === 'episode',
        );
        assert.ok(product?.prices[0]);
        const devices: string[] = [];
        const orders: string[] = [];
        try {
          process.env.MEDIA_P2P_ENABLED = '1';
          process.env.MEDIA_P2P_PAID_DRAMAS = randomUUID(); // The retired allowlist is ignored.
          process.env.MEDIA_DEVICE_POLICY = '';
          process.env.MEDIA_DEVICE_LEASE_SECRET =
            randomBytes(32).toString('hex');
          process.env.MEDIA_P2P_SIGNING_KEY = clients[0]!.key.privateKey
            .export({ format: 'der', type: 'pkcs8' })
            .toString('base64');
          for (const c of clients) {
            assert.ok(c.owner.sessionId);
            await query(
              'UPDATE playback_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
              [c.owner.userId],
            );
            const pub = c.key.publicKey
              .export({ format: 'der', type: 'spki' })
              .toString('base64url');
            const [device] = await query<{ id: string }>(
              "INSERT INTO verified_devices(user_id,slot,platform,public_key,media_public_key) VALUES($1,1,'android',$2,$2) RETURNING id",
              [c.owner.userId, pub],
            );
            assert.ok(device);
            devices.push(device.id);
            await query(
              'UPDATE user_sessions SET verified_device_id=$2 WHERE id=$1',
              [c.owner.sessionId, device.id],
            );
          }
          const proof = async (
            index: number,
            operation: 'play' | 'play-p2p' | 'renew' | 'renew-p2p' | 'p2p',
            context: string,
          ) => {
            const c = clients[index]!;
            const { challenge } = await issueDeviceChallenge(
              operation,
              c.owner.sessionId!,
            );
            return {
              challenge,
              deviceId: devices[index]!,
              assertion: sign(
                'sha256',
                Buffer.from(
                  ['yk-device-v1', operation, challenge, context].join('\n'),
                ),
                c.key.privateKey,
              ).toString('base64url'),
            };
          };
          const app = createApp();
          const askPlayback = (bearer: string, offerPeers: boolean) =>
            app.request(
              '/api/v1/me/playback/' +
                episode +
                (offerPeers ? '?peer=android' : ''),
              { method: 'POST', headers: { Authorization: bearer } },
            );
          const unpaid = await askPlayback(clients[0]!.bearer, true);
          assert.equal(unpaid.status, 403);
          assert.equal(
            ((await unpaid.json()) as { error: { code: string } }).error.code,
            'PURCHASE_REQUIRED',
          );
          for (const [i, c] of clients.entries()) {
            const created = await commerce.create(
              c.owner,
              {
                productId: product.id,
                priceId: product.prices[0].id,
                method: 'stripe',
              },
              randomUUID(),
            );
            state.set(created.order.id, {
              state: 'paid',
              transactionId: 'p2p-' + i + '-' + prefix,
              amountMinor: 299,
              currency: 'CNY',
              fullyRefunded: false,
            });
            await commerce.reconcile(created.order.id);
            orders.push(created.order.id);
          }
          const players = await Promise.all(
            clients.map(async (c, i) => {
              const ordinary = await askPlayback(c.bearer, false);
              assert.equal(ordinary.status, 200);
              const { p2p: hint, playbackSessionId: ordinaryId } =
                (await ordinary.json()) as {
                  p2p?: string;
                  playbackSessionId: string;
                };
              assert.equal(hint, undefined);
              await assert.rejects(
                p2p.join(c.owner, c.bearer, {
                  playback: ordinaryId,
                  quality: '720p',
                  upload: false,
                }),
                { code: 'P2P_DENIED' },
              );
              const challenge = await askPlayback(c.bearer, true);
              assert.equal(challenge.status, 409);
              assert.equal(
                ((await challenge.json()) as { error: { code: string } }).error
                  .code,
                'PEER_DEVICE_PROOF_REQUIRED',
              );
              await assert.rejects(
                protectedPlayback(
                  c.owner,
                  episode,
                  await proof(i, 'play', episode),
                ),
                {
                  code: 'PEER_PLAYBACK_UNAVAILABLE',
                },
              );
              const lease = await protectedPlayback(
                c.owner,
                episode,
                await proof(i, 'play-p2p', episode),
                true,
              );
              assert.equal(lease.p2pStrict, true);
              const playback = lease.playbackSessionId;
              await assert.rejects(
                p2p.join(c.owner, c.bearer, {
                  playback,
                  quality: '720p',
                  upload: true,
                }),
                { code: 'P2P_DENIED' },
              );
              const joined = await p2p.join(c.owner, c.bearer, {
                playback,
                quality: '720p',
                upload: true,
                proof: await proof(i, 'p2p', playback + ':720p:1'),
              });
              assert.equal(joined.segments[0]?.bytes, 16);
              assert.equal(JSON.stringify(joined).includes('videos/'), false);
              return p2p.connection(joined.peer, c.owner, c.bearer);
            }),
          );
          const [to, from] = players;
          assert.ok(to && from);
          await assert.rejects(
            renewProtectedPlayback(
              clients[0]!.owner,
              to.playback,
              await proof(0, 'renew', to.playback),
            ),
            {
              code: 'PLAYBACK_UPGRADE_REQUIRED',
            },
          );
          await renewProtectedPlayback(
            clients[0]!.owner,
            to.playback,
            await proof(0, 'renew-p2p', to.playback),
            true,
          );
          assert.deepEqual(await p2p.peerList(to), [
            { peer: from.peer, upload: true },
          ]);
          const path = '/api/v1/media-p2p/';
          const events = await app.request(path + to.peer + '/events', {
            headers: { Authorization: clients[0]!.bearer },
          });
          assert.equal(events.status, 200);
          assert.match(
            events.headers.get('content-type') ?? '',
            /text\/event-stream/,
          );
          const reader = events.body?.getReader();
          assert.ok(reader);
          const decoder = new TextDecoder();
          try {
            assert.match(
              decoder.decode((await reader.read()).value),
              /"type":"peers"/,
            );
            const offer =
              'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
            const response = await app.request(path + from.peer + '/signal', {
              method: 'POST',
              headers: {
                Authorization: clients[1]!.bearer,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ to: to.peer, type: 'offer', data: offer }),
            });
            assert.equal(response.status, 204);
            assert.match(
              decoder.decode((await reader.read()).value),
              /"type":"offer"/,
            );
          } finally {
            await reader.cancel();
          }
          await assert.rejects(p2p.grant(to, from.peer, 'seg10000.ts'), {
            code: 'P2P_UNAVAILABLE',
          });
          const { ticket } = await p2p.grant(to, from.peer, 'seg00000.ts');
          const [, payload] = ticket.split('.');
          assert.ok(payload);
          const claims: p2p.Ticket = JSON.parse(
            Buffer.from(payload, 'base64url').toString(),
          );
          await assert.rejects(
            p2p.consume(
              from,
              p2p.signTicket({ ...claims, expires: Date.now() - 1 }),
            ),
            {
              code: 'P2P_DENIED',
            },
          );
          await assert.rejects(p2p.consume(to, ticket), { code: 'P2P_DENIED' });
          await p2p.consume(from, ticket);
          await assert.rejects(p2p.consume(from, ticket), {
            code: 'P2P_DENIED',
          });
          await commerce.refund(actor, prefix, orders[0]!, 'p2p refund');
          await assert.rejects(p2p.grant(to, from.peer, 'seg00000.ts'), {
            code: 'P2P_REVOKED',
          });
          process.env.MEDIA_P2P_ENABLED = '0';
          assert.equal(
            (
              await app.request(path + from.peer + '/events', {
                headers: { Authorization: clients[1]!.bearer },
              })
            ).status,
            404,
          );
          await revalidateProtectedPlayback(from.playback, version);
          await assert.rejects(
            revalidateProtectedPlayback(to.playback, version),
            { code: 'MEDIA_UNAUTHORIZED' },
          );
          await Promise.all(players.map(p2p.leave));
        } finally {
          for (const order of orders)
            if ((await repo.order(order))?.status === 'paid')
              await commerce.refund(actor, prefix, order, 'end P2P test');
          for (const [i, name] of names.entries()) {
            const value = previous[i];
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          if (devices.length) {
            await query(
              'UPDATE user_sessions SET verified_device_id=NULL WHERE verified_device_id=ANY($1::uuid[])',
              [devices],
            );
            await query(
              'DELETE FROM playback_sessions WHERE verified_device_id=ANY($1::uuid[])',
              [devices],
            );
            await query(
              'DELETE FROM verified_devices WHERE id=ANY($1::uuid[])',
              [devices],
            );
          }
        }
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
        const ownedResult = await call(
          '/commerce/orders/' + own.id,
          'GET',
          undefined,
          first.accessToken,
        );
        const ownedRecord = await repo.order(own.id);
        assert.ok(ownedRecord);
        assert.equal(ownedResult.status, 200);
        const returned = await ownedResult.json();
        assert.equal(returned.dramaId, ownedRecord.snapshot.dramaId);
        assert.equal(returned.episodeId, ownedRecord.snapshot.episodeId);
        assert.equal(returned.checkout, undefined);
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
    if (paidChange) {
      await query(
        'DELETE FROM paid_media_transition_episodes WHERE transition_id=$1',
        [paidChange],
      );
      await query('DELETE FROM paid_media_transitions WHERE id=$1', [
        paidChange,
      ]);
    }
    if (episode) {
      await query('DELETE FROM playback_sessions WHERE episode_id=$1', [
        episode,
      ]);
      await query('DELETE FROM episodes WHERE id=$1', [episode]);
    }
    if (paidOutput)
      await storage.remove(env.S3_BUCKET_MEDIA, paidOutput).catch(() => {});
    if (media) {
      await query(
        'DELETE FROM transcode_jobs WHERE media_version_id IN (SELECT id FROM media_versions WHERE media_asset_id=$1)',
        [media],
      );
      await query(
        'DELETE FROM media_hls WHERE media_version_id IN (SELECT id FROM media_versions WHERE media_asset_id=$1)',
        [media],
      );
      await query(
        'DELETE FROM media_outputs WHERE media_version_id IN (SELECT id FROM media_versions WHERE media_asset_id=$1)',
        [media],
      );
      await query('DELETE FROM media_versions WHERE media_asset_id=$1', [
        media,
      ]);
    }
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

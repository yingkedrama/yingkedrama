import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStoreController } from '../common/store-controller';
import type {
  StoreBridge,
  StoreClient,
  StoreResult,
} from '../common/store-controller';
function fixture() {
  let user = 'first',
    failed = false;
  const events: string[] = [],
    receipt = {
      reference: 'opaque',
      sku: 'episode.1',
      accountToken: 'account',
    };
  const bridge: StoreBridge = {
    provider: () => 'app_store',
    call: (raw, callback) => {
      const req = JSON.parse(raw) as { op: string };
      events.push(req.op);
      const result: StoreResult =
        req.op === 'purchase'
          ? { purchase: receipt }
          : req.op === 'restore' || req.op === 'pending'
            ? { purchases: [receipt] }
            : { ok: true };
      callback(JSON.stringify(result));
    },
  };
  const client: StoreClient = {
    user: () => user,
    context: async () => ({ provider: 'app_store', accountToken: 'account' }),
    intent: async () => ({
      provider: 'app_store',
      accountToken: 'account',
      sku: 'episode.1',
      intentId: 'intent',
    }),
    verify: async () => {
      events.push('commit');
      if (failed) throw new Error('database failure');
      return { status: 'paid' };
    },
  };
  return {
    bridge,
    client,
    events,
    controller: createStoreController(bridge, client),
    switchUser: () => {
      user = 'second';
    },
    fail: () => {
      failed = true;
    },
  };
}
test('StoreKit finish follows a committed server result', async () => {
  const f = fixture();
  await f.controller.purchase('sku', 'key');
  assert.deepEqual(f.events, ['purchase', 'commit', 'finish']);
});
test('server failure leaves transaction unfinished and recoverable', async () => {
  const f = fixture();
  f.fail();
  await assert.rejects(f.controller.purchase('sku', 'key'));
  assert.deepEqual(f.events, ['purchase', 'commit']);
  assert.deepEqual(await f.controller.restore(), {
    restored: 0,
    failed: 1,
    remaining: 0,
  });
  assert.equal(f.events.includes('finish'), false);
});
test('account switch during native checkout cannot confirm or finish purchase', async () => {
  const f = fixture(),
    original = f.bridge.call;
  f.bridge.call = (raw, callback) => {
    f.switchUser();
    original(raw, callback);
  };
  await assert.rejects(f.controller.purchase('sku', 'key'), /账号已切换/);
  assert.equal(f.events.includes('commit'), false);
  assert.equal(f.events.includes('finish'), false);
});
test('restore works independently of the sale catalog and skips foreign ownership', async () => {
  const f = fixture();
  f.bridge.call = (_raw, callback) =>
    callback(
      JSON.stringify({
        purchases: [
          { reference: 'foreign', sku: 'episode.1', accountToken: 'other' },
          { reference: 'own', sku: 'episode.1', accountToken: 'account' },
        ],
      }),
    );
  assert.deepEqual(await f.controller.restore(), {
    restored: 1,
    failed: 0,
    remaining: 0,
  });
  assert.deepEqual(f.events, ['commit']);
});
test('channel mismatch cannot launch native checkout', async () => {
  const f = fixture();
  f.bridge.provider = () => 'google_play';
  await assert.rejects(f.controller.purchase('sku', 'key'), /渠道不一致/);
  assert.equal(f.events.length, 0);
});

import { formatPrice } from '../common/money';
test('purchased order display retains ISO units without CLDR display rounding', () => {
  const cases: [number, string, string][] = [
    [12345, 'USD', 'USD 123.45'],
    [12345, 'JPY', 'JPY 12345'],
    [12345, 'KWD', 'KWD 12.345'],
    [12345, 'AFN', 'AFN 123.45'],
    [12345, 'IQD', 'IQD 12.345'],
    [12345, 'COP', 'COP 123.45'],
  ];
  for (const [amount, currency, expected] of cases)
    assert.equal(formatPrice(amount, currency), expected);
});

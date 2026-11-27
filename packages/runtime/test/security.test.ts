import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  clientIp,
  normalizeIp,
  limitedBody,
  budget,
  CapacityError,
} from '../src/security';
import { wrapMediaKey, unwrapMediaKey } from '../src/media-crypto';
import {
  connectRuntime,
  closeRuntime,
  rateLimit,
  RateLimitError,
} from '../src/index';
test('untrusted forwarded chains cannot impersonate IPs and IPv6 is canonical', () => {
  const cidrs = '10.0.0.0/8,127.0.0.1/32,::1/128';
  assert.equal(clientIp('8.8.8.8', '1.2.3.4', cidrs, true), '8.8.8.8');
  assert.equal(clientIp('127.0.0.1', '1.2.3.4', cidrs, false), '127.0.0.1');
  assert.equal(
    clientIp('127.0.0.1', '6.6.6.6, 9.9.9.9, 10.0.0.2', cidrs, true),
    '9.9.9.9',
  );
  assert.equal(clientIp('127.0.0.1', 'bad,1.2.3.4', cidrs, true), '127.0.0.1');
  assert.equal(normalizeIp('::FFFF:c000:0201'), '192.0.2.1');
  assert.equal(normalizeIp('2001:0DB8:0:0:0:0:0:0001'), '2001:db8::1');
  assert.equal(normalizeIp('fe80::1%en0'), null);
});
test('chunked bodies are cancelled on size/deadline and concurrency does not queue work', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    limitedBody(
      new Request('http://test', {
        method: 'POST',
        body,
        duplex: 'half',
      } as RequestInit),
      1500,
    ),
    RangeError,
  );
  assert.equal(cancelled, true);
  const slow = new ReadableStream({
    pull() {
      return new Promise(() => {});
    },
  });
  await assert.rejects(
    limitedBody(
      new Request('http://test', {
        method: 'POST',
        body: slow,
        duplex: 'half',
      } as RequestInit),
      10,
      20,
    ),
    /BODY_TIMEOUT/,
  );
  let finish: () => void = () => {};
  const pending = budget(
    'test',
    1,
    () =>
      new Promise<void>((r) => {
        finish = r;
      }),
  );
  await assert.rejects(
    budget('test', 1, async () => {}),
    CapacityError,
  );
  finish();
  await pending;
});
test('key wrapping binds version and refuses modified ciphertext', () => {
  const key = randomBytes(16),
    wrapped = wrapMediaKey(key, 'version-a');
  assert.deepEqual(unwrapMediaKey(wrapped, 'version-a'), key);
  assert.throws(() => unwrapMediaKey(wrapped, 'version-b'));
  assert.throws(() =>
    unwrapMediaKey({ ...wrapped, tag: '0'.repeat(32) }, 'version-a'),
  );
  assert.ok(!JSON.stringify(wrapped).includes(key.toString('hex')));
});
test('Redis rate limits are atomic and expose the actual remaining TTL', async () => {
  await connectRuntime();
  try {
    const key = 'test:' + randomUUID();
    const result = await Promise.allSettled(
      Array.from({ length: 20 }, () => rateLimit(key, 5, 60)),
    );
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 5);
    for (const item of result)
      if (item.status === 'rejected') {
        assert.ok(item.reason instanceof RateLimitError);
        assert.ok(item.reason.retryAfter > 55 && item.reason.retryAfter <= 60);
      }
  } finally {
    await closeRuntime();
  }
});

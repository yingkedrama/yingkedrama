import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { PublicCache, BusyError } from '../src/cache';
test('actual Redis Lua coalesces instances and rejects a late owner with a larger revision pointer', async () => {
  const url = process.env.REDIS_URL,
    namespace = process.env.CACHE_NAMESPACE;
  if (!url || !namespace)
    throw new Error('Run pnpm infra:env before integration tests.');
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  const prefix = namespace + ':test:' + randomUUID();
  const cacheA = new PublicCache(redis, prefix),
    cacheB = new PublicCache(redis, prefix);
  let calls = 0;
  try {
    const load = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 30));
      return { value: 'current', revision: '1' };
    };
    const result = await Promise.all(
      Array.from({ length: 80 }, (_, i) =>
        (i % 2 ? cacheA : cacheB).get('home', load),
      ),
    );
    assert.ok(result.every((v) => v === 'current'));
    assert.equal(calls, 1);
    await assert.rejects(
      cacheA.get('late', async () => {
        await redis.set(prefix + ':late:lock', 'successor', 'PX', 5000);
        await redis.set(
          prefix + ':late:revision',
          '9007199254740994',
          'PX',
          5000,
        );
        return { value: 'late', revision: '9007199254740993' };
      }),
      BusyError,
    );
    assert.equal(await redis.get(prefix + ':late:lock'), 'successor');
    assert.equal(
      await redis.get(prefix + ':late:revision'),
      '9007199254740994',
    );
  } finally {
    await redis.del(
      prefix + ':home:lock',
      prefix + ':home:revision',
      prefix + ':home:r1',
      prefix + ':late:lock',
      prefix + ':late:revision',
      prefix + ':late:r9007199254740993',
    );
    redis.disconnect();
  }
});

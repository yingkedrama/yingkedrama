import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PublicCache, BusyError } from '../src/cache';
class Store {
  values = new Map<string, string>();
  offline = false;
  async get(k: string) {
    if (this.offline) throw new Error('offline');
    return this.values.get(k) ?? null;
  }
  async set(
    k: string,
    v: string,
    _expiry: string,
    _ttl: number,
    _condition: string,
  ) {
    if (this.values.has(k)) return null;
    this.values.set(k, v);
    return 'OK';
  }
  async eval(script: string, _count: number, ...args: (string | number)[]) {
    const a = args.map(String);
    if (script.includes('KEYS[3]')) {
      const [lock, pointer, snapshot, token, rev, value] = a;
      if (!lock || !pointer || !snapshot || !token || !rev || !value) return 0;
      if (this.values.get(lock) !== token) return 0;
      const old = this.values.get(pointer);
      if (old && BigInt(old) > BigInt(rev)) return 0;
      this.values.set(snapshot, value);
      this.values.set(pointer, rev);
      return 1;
    }
    const [lock, token] = a;
    if (lock && this.values.get(lock) === token) {
      this.values.delete(lock);
      return 1;
    }
    return 0;
  }
}
test('cold hot-key requests coalesce across instances and a warm key avoids origin', async () => {
  const store = new Store(),
    a = new PublicCache(store, 'test'),
    b = new PublicCache(store, 'test');
  let calls = 0;
  const load = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 30));
    return { value: { title: 'A' }, revision: '1' };
  };
  const results = await Promise.all(
    Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).get('home', load)),
  );
  assert.equal(calls, 1);
  assert.equal(results.length, 60);
  await a.get('home', load);
  assert.equal(calls, 1);
});
test('a stale lock owner cannot delete another owner lock or roll revision backwards', async () => {
  const store = new Store(),
    cache = new PublicCache(store, 'test');
  const pending = cache.get('home', async () => {
    store.values.set('test:home:lock', 'new-owner');
    store.values.set('test:home:revision', '9007199254740994');
    return { value: 'old', revision: '9007199254740993' };
  });
  await assert.rejects(pending, BusyError);
  assert.equal(store.values.get('test:home:lock'), 'new-owner');
  assert.equal(store.values.get('test:home:revision'), '9007199254740994');
});
test('Redis outage keeps origin concurrency bounded at four and uses live local snapshots', async () => {
  const store = new Store(),
    cache = new PublicCache(store, 'test');
  await cache.get('warm', async () => ({ value: 'snapshot', revision: '1' }));
  store.offline = true;
  let running = 0,
    peak = 0;
  const result = await Promise.allSettled(
    Array.from({ length: 30 }, (_, i) =>
      cache.get('cold-' + i, async () => {
        peak = Math.max(peak, ++running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return { value: i, revision: '1' };
      }),
    ),
  );
  assert.equal(peak, 4);
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 4);
  assert.equal(
    await cache.get('warm', async () => {
      throw new Error('origin must not run');
    }),
    'snapshot',
  );
});

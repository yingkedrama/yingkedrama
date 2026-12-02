import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

interface CacheStore {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    expiry: 'PX',
    ttl: number,
    condition: 'NX',
  ): Promise<string | null>;
  eval(
    script: string,
    keyCount: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}
interface Snapshot<T> {
  value: T;
  revision: string;
  freshUntil: number;
  staleUntil: number;
}
export class BusyError extends Error {
  constructor() {
    super('系统繁忙，请稍后重试');
  }
}
const publish = `if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
local old=redis.call('GET',KEYS[2]);local new=ARGV[2]
if not old or string.len(new)>string.len(old) or (string.len(new)==string.len(old) and new>=old) then
redis.call('SET',KEYS[3],ARGV[3],'PX',ARGV[4]);redis.call('SET',KEYS[2],new,'PX',ARGV[4]);return 1 end;return 0`;
const release =
  "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0";
export async function advanceCacheRevision(
  store: Pick<CacheStore, 'eval'>,
  base: string,
  revision: string,
) {
  await store.eval(
    "local old=redis.call('GET',KEYS[1]);local new=ARGV[1];if not old or string.len(new)>string.len(old) or(string.len(new)==string.len(old) and new>old) then redis.call('SET',KEYS[1],new,'EX',300) end;return 1",
    1,
    base + ':revision',
    revision,
  );
}
export class PublicCache {
  private flights = new Map<string, Promise<unknown>>();
  private local = new Map<string, Snapshot<unknown>>();
  private concurrent = 0;
  private count = 0;
  private window = 0;
  constructor(
    private store: CacheStore,
    private namespace: string,
    private now: () => number = Date.now,
  ) {}
  private budget() {
    const now = this.now();
    if (now - this.window >= 1000) {
      this.window = now;
      this.count = 0;
    }
    if (this.concurrent >= 4 || this.count >= 20) throw new BusyError();
    this.count++;
    this.concurrent++;
  }
  private remember<T>(name: string, s: Snapshot<T>) {
    this.local.delete(name);
    this.local.set(name, s);
    while (this.local.size > 128) {
      const first = this.local.keys().next().value;
      if (first) this.local.delete(first);
    }
  }
  private async cached<T>(base: string): Promise<Snapshot<T> | null> {
    const rev = await this.store.get(base + ':revision');
    if (!rev) return null;
    const raw = await this.store.get(base + ':r' + rev);
    return raw ? (JSON.parse(raw) as Snapshot<T>) : null;
  }
  async get<T>(
    name: string,
    load: () => Promise<{ value: T; revision: string }>,
    ttl = 30000,
  ): Promise<T> {
    const base = this.namespace + ':' + name;
    let cached: Snapshot<T> | null = null;
    try {
      cached = await this.cached<T>(base);
    } catch {
      const local = this.local.get(base) as Snapshot<T> | undefined;
      if (local && local.staleUntil > this.now()) return local.value;
      return this.coalesce(base, () => this.offline(load, base, ttl));
    }
    if (cached && cached.staleUntil > this.now()) {
      this.remember(base, cached);
      if (cached.freshUntil <= this.now())
        void this.coalesce(base, () => this.rebuild(base, load, ttl)).catch(
          () => {},
        );
      return cached.value;
    }
    return this.coalesce(base, () => this.rebuild(base, load, ttl));
  }
  private coalesce<T>(name: string, work: () => Promise<T>): Promise<T> {
    const current = this.flights.get(name);
    if (current) return current as Promise<T>;
    const promise = work().finally(() => this.flights.delete(name));
    this.flights.set(name, promise);
    return promise;
  }
  private async offline<T>(
    load: () => Promise<{ value: T; revision: string }>,
    base: string,
    ttl: number,
  ) {
    this.budget();
    try {
      const r = await load();
      this.remember(base, this.snapshot(r, ttl));
      return r.value;
    } finally {
      this.concurrent--;
    }
  }
  private snapshot<T>(
    r: { value: T; revision: string },
    ttl: number,
  ): Snapshot<T> {
    const actual =
      r.value === null
        ? 5000 + Math.random() * 10000
        : ttl * (0.8 + Math.random() * 0.4);
    return {
      ...r,
      freshUntil: this.now() + actual,
      staleUntil: this.now() + actual + (r.value === null ? 0 : 60000),
    };
  }
  private async rebuild<T>(
    base: string,
    load: () => Promise<{ value: T; revision: string }>,
    ttl: number,
  ): Promise<T> {
    const token = randomUUID();
    let locked;
    try {
      // Include the bounded DB connection/query budgets and cross-region RTTs.
      locked = await this.store.set(base + ':lock', token, 'PX', 15000, 'NX');
    } catch {
      return this.offline(load, base, ttl);
    }
    if (!locked) {
      for (const ms of [50, 100, 200]) {
        await delay(ms + Math.random() * 20);
        const v = await this.cached<T>(base);
        if (v && v.staleUntil > this.now()) return v.value;
      }
      throw new BusyError();
    }
    try {
      const existing = await this.cached<T>(base);
      if (existing && existing.freshUntil > this.now()) return existing.value;
      this.budget();
      let result;
      try {
        result = await load();
      } finally {
        this.concurrent--;
      }
      const snapshot = this.snapshot(result, ttl);
      const written = await this.store.eval(
        publish,
        3,
        base + ':lock',
        base + ':revision',
        base + ':r' + result.revision,
        token,
        result.revision,
        JSON.stringify(snapshot),
        Math.max(1, Math.round(snapshot.staleUntil - this.now())),
      );
      if (Number(written) !== 1) throw new BusyError();
      this.remember(base, snapshot);
      return result.value;
    } finally {
      await this.store.eval(release, 1, base + ':lock', token).catch(() => {});
    }
  }
}

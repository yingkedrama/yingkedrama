import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  randomUUID,
} from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const folder = new URL('.local/data-migration/', root);
const Redis = createRequire(new URL('packages/runtime/package.json', root))(
  'ioredis',
).default;
const label = process.argv[4] ?? 'preparation';
assert.match(label, /^[a-z][a-z0-9-]{0,40}$/);
const source = new URL(
  (await readFile(new URL('.local/cloud/api/redis-url', root), 'utf8')).trim(),
);
assert.equal(source.protocol, 'rediss:');
const config = Object.fromEntries(
  JSON.parse(
    await readFile(
      new URL('.local/cloud/api/production-env.json', root),
      'utf8',
    ),
  ).map((x) => [x.key, x.value]),
);
const prefixes = [config.CACHE_NAMESPACE + ':', config.BULLMQ_PREFIX + ':'];
assert.ok(
  prefixes.every(
    (p) => p.startsWith('sv') && p.includes('production') && !p.includes('*'),
  ),
);
const command = process.argv[3];
const readValue =
  "local typ=redis.call('TYPE',KEYS[1]).ok; local val=false; if typ=='string' then val=redis.call('GET',KEYS[1]) elseif typ=='hash' then val=redis.call('HGETALL',KEYS[1]) elseif typ=='set' then val=redis.call('SMEMBERS',KEYS[1]) elseif typ=='zset' then val=redis.call('ZRANGE',KEYS[1],0,-1,'WITHSCORES') elseif typ=='list' then val=redis.call('LRANGE',KEYS[1],0,-1) elseif typ=='stream' then val=redis.call('XRANGE',KEYS[1],'-','+') elseif typ~='none' then return redis.error_reply('Unsupported migration type') end; ";
function semanticDigest(type, value) {
  const encode = (x) =>
    Buffer.isBuffer(x)
      ? x.toString('base64')
      : Array.isArray(x)
        ? x.map(encode)
        : x;
  let normalized = encode(value);
  if (type === 'hash') {
    const pairs = [];
    for (let i = 0; i < normalized.length; i += 2)
      pairs.push([normalized[i], normalized[i + 1]]);
    normalized = pairs.sort((a, b) => a[0].localeCompare(b[0]));
  }
  if (type === 'set') normalized.sort();
  return createHash('sha256')
    .update(JSON.stringify([type, normalized]))
    .digest('hex');
}
const url =
  command !== 'redis-restore'
    ? source
    : new URL(
        (
          await readFile(new URL('destination/api/redis-url', folder), 'utf8')
        ).trim(),
      );
assert.equal(url.protocol, 'rediss:');
if (command === 'redis-restore') assert.notEqual(url.host, source.host);
const redis = new Redis(url.href, {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 7000,
  commandTimeout: 7000,
  retryStrategy: null,
  connectionName: 'yingke-region-migration',
});
redis.on('error', () => {});
try {
  await redis.connect();
  const version = /^redis_version:(.+)$/m
    .exec(await redis.info('server'))?.[1]
    ?.trim();
  assert.equal(
    /^maxmemory_policy:(.+)$/m.exec(await redis.info('memory'))?.[1]?.trim(),
    'noeviction',
    'Redis queue instance must reject eviction',
  );
  if (command === 'redis-backup') {
    const keys = new Set();
    for (const prefix of prefixes) {
      let cursor = '0';
      do {
        const result = await redis.scan(
          cursor,
          'MATCH',
          prefix + '*',
          'COUNT',
          100,
        );
        cursor = result[0];
        for (const key of result[1]) keys.add(key);
        assert.ok(keys.size <= 10000, 'Too many migration keys');
        await delay(40);
      } while (cursor !== '0');
    }
    const entries = [];
    let bytes = 0;
    const script =
      "local d=redis.call('DUMP',KEYS[1]); if not d then return {false,-2,0} end; local t=redis.call('PTTL',KEYS[1]); local s=redis.call('TIME'); " +
      readValue +
      ' return {d,t,s[1]*1000+math.floor(s[2]/1000),typ,val}';
    for (const key of keys) {
      const [dump, ttl, now, type, value] = await redis.callBuffer(
        'EVAL',
        script,
        1,
        key,
      );
      if (!dump || Number(ttl) === -2) continue;
      bytes += dump.length;
      assert.ok(
        bytes < 25 * 1024 * 1024,
        'Redis backup exceeds free database budget',
      );
      entries.push({
        key,
        dump: dump.toString('base64'),
        expiresAt: Number(ttl) < 0 ? null : Number(now) + Number(ttl),
        semanticDigest: semanticDigest(type.toString(), value),
      });
      await delay(40);
    }
    const key = randomBytes(32),
      iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    const plain = Buffer.from(
      JSON.stringify({
        createdAt: new Date().toISOString(),
        version,
        prefixes,
        entries,
      }),
    );
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const verify = createDecipheriv('aes-256-gcm', key, iv);
    verify.setAuthTag(tag);
    assert.ok(
      Buffer.concat([verify.update(encrypted), verify.final()]).equals(plain),
      'Encrypted Redis backup verification failed',
    );
    await writeFile(new URL('redis-' + label + '.key', folder), key, {
      mode: 0o600,
      flag: 'wx',
    });
    await writeFile(
      new URL('redis-' + label + '.enc', folder),
      Buffer.concat([iv, tag, encrypted]),
      { mode: 0o600, flag: 'wx' },
    );
    const report = {
      checkedAt: new Date().toISOString(),
      version,
      keys: entries.length,
      bytes,
      encryptedVerified: true,
      liveBackup: true,
      productionCutover: false,
    };
    await writeFile(
      new URL('redis-' + label + '.json', folder),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    key.fill(0);
    plain.fill(0);
    console.log(JSON.stringify(report));
  } else {
    const key = await readFile(new URL('redis-' + label + '.key', folder));
    const encrypted = await readFile(
      new URL('redis-' + label + '.enc', folder),
    );
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      encrypted.subarray(0, 12),
    );
    decipher.setAuthTag(encrypted.subarray(12, 28));
    const snapshot = JSON.parse(
      Buffer.concat([
        decipher.update(encrypted.subarray(28)),
        decipher.final(),
      ]).toString('utf8'),
    );
    assert.deepEqual(snapshot.prefixes, prefixes);
    const rehearsal = command === 'redis-rehearse';
    let freeze;
    if (!rehearsal) {
      freeze = JSON.parse(
        await readFile(new URL('source-freeze.json', folder), 'utf8'),
      );
      assert.equal(freeze.frozen, true);
      assert.ok(
        Date.parse(snapshot.createdAt) >= Date.parse(freeze.at),
        'Final Redis backup must be taken after the source write freeze',
      );
    }
    if (!rehearsal)
      assert.equal(await redis.dbsize(), 0, 'Replacement Redis must be empty');
    const clock = await redis.time();
    const now = Number(clock[0]) * 1000 + Math.floor(Number(clock[1]) / 1000);
    let restored = 0,
      expired = 0;
    for (const entry of snapshot.entries) {
      assert.ok(prefixes.some((p) => entry.key.startsWith(p)));
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        expired++;
        continue;
      }
      const dump = Buffer.from(entry.dump, 'base64');
      const targetKey = rehearsal
        ? prefixes[0] + 'migration-restore-probe:' + randomUUID()
        : entry.key;
      const args = rehearsal
        ? [targetKey, 60000, dump]
        : entry.expiresAt === null
          ? [targetKey, 0, dump]
          : [targetKey, entry.expiresAt, dump, 'ABSTTL'];
      try {
        await redis.call('RESTORE', ...args);
        const [type, value, seconds, microseconds, ttl] =
          await redis.callBuffer(
            'EVAL',
            readValue +
              "local clock=redis.call('TIME'); return {typ,val,clock[1],clock[2],redis.call('PTTL',KEYS[1])}",
            1,
            targetKey,
          );
        if (type.toString() === 'none') {
          const checkedAt =
            Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
          assert.ok(
            !rehearsal &&
              entry.expiresAt !== null &&
              entry.expiresAt <= checkedAt,
            'Restored Redis key disappeared before its expiry',
          );
          expired++;
          continue;
        } else {
          assert.equal(
            semanticDigest(type.toString(), value),
            entry.semanticDigest,
            'Restored Redis value differs from atomic source snapshot',
          );
          if (!rehearsal)
            assert.ok(
              entry.expiresAt === null
                ? Number(ttl) === -1
                : Number(ttl) >= 0 &&
                    Math.abs(
                      Number(seconds) * 1000 +
                        Math.floor(Number(microseconds) / 1000) +
                        Number(ttl) -
                        entry.expiresAt,
                    ) <= 2,
              'Restored Redis expiry policy differs from source',
            );
        }
      } finally {
        if (rehearsal) await redis.del(targetKey);
      }
      restored++;
      await delay(40);
    }
    key.fill(0);
    const report = {
      checkedAt: new Date().toISOString(),
      version,
      restored,
      expired,
      expiryPreserved: !rehearsal,
      sourceUntouched: true,
      rehearsal,
      ...(!rehearsal ? { sourceFreezeAt: freeze.at, backupLabel: label } : {}),
    };
    await writeFile(
      new URL(
        rehearsal ? 'redis-rehearsal.json' : 'redis-restored.json',
        folder,
      ),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    console.log(JSON.stringify(report));
  }
} finally {
  await redis.quit().catch(() => redis.disconnect());
}

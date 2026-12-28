import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
} from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { parseEnv } from 'node:util';
import { Agent } from 'node:https';
import assert from 'node:assert/strict';

// Cloud operations are exposed only through this checkout's infra wrapper.
const root = new URL('../', import.meta.url);
const cloud = new URL('.local/cloud/', root);
const folder = new URL('.local/data-migration/', root);
const require = createRequire(new URL('packages/runtime/package.json', root));
const pg = createRequire(new URL('packages/database/package.json', root))('pg');
const s3 = require('@aws-sdk/client-s3');
await mkdir(folder, { recursive: true, mode: 0o700 });
await chmod(folder, 0o700);
const command = process.argv[3];
if (
  process.argv.slice(3).some((arg) => arg.startsWith('--brand')) &&
  !(
    process.argv.length === 6 &&
    process.argv[4] === '--brand' &&
    process.argv[5] === 'ouba' &&
    ['neon-login', 'neon-logout', 'neon-provision'].includes(command)
  )
)
  throw new Error('Unsupported brand or region operation');
if (
  ['prepare-cutover', 'source-freeze', 'apply-cutover-env'].includes(command)
) {
  await import('./cloud-region-cutover.mjs');
  process.exit(0);
}
if (['redis-backup', 'redis-restore', 'redis-rehearse'].includes(command)) {
  await import('./cloud-region-redis.mjs');
  process.exit(0);
}
if (command === 'prepare-object-copy') {
  await import('./cloud-region-copy-prepare.mjs');
  process.exit(0);
}
if (
  [
    'neon-provision',
    'neon-inventory',
    'neon-object-inventory',
    'neon-verify-final-objects',
    'neon-object-backup',
  ].includes(command)
) {
  await import('./cloud-region-neon.mjs');
  process.exit(0);
}
if (command === 'storage-probe') {
  const env = parseEnv(
    await readFile(new URL('api/upload-writer.env', cloud), 'utf8'),
  );
  for (const proxied of [false, true]) {
    const c = new s3.S3Client({
      endpoint: env.AWS_ENDPOINT_URL_S3,
      region: env.AWS_REGION,
      forcePathStyle: true,
      maxAttempts: 1,
      credentials: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      },
      requestHandler: {
        httpsAgent: new Agent(proxied ? { proxyEnv: process.env } : {}),
        connectionTimeout: 4000,
        requestTimeout: 8000,
      },
    });
    try {
      const result = await c.send(new s3.ListBucketsCommand({}), {
        abortSignal: AbortSignal.timeout(10000),
      });
      console.log({
        proxied,
        ok: true,
        buckets: result.Buckets?.map((b) => b.Name),
      });
    } catch (error) {
      console.log({
        proxied,
        ok: false,
        code: error.name,
        status: error.$metadata?.httpStatusCode,
        contentType: error.$response?.headers?.['content-type'],
        server: error.$response?.headers?.server,
      });
    } finally {
      c.destroy();
    }
  }
  process.exit(0);
}
if (
  ['restore-rehearsal', 'restore-final', 'neon-login', 'neon-logout'].includes(
    command,
  )
) {
  await import('./cloud-region-prepare.mjs');
  process.exit(0);
}
if (command === 'tools') {
  const child = spawn('/opt/homebrew/bin/brew', ['install', 'postgresql@18'], {
    cwd: root,
    env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' },
    stdio: 'inherit',
  });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  if (code !== 0) throw new Error('PostgreSQL client installation failed');
  process.exit(0);
}
if (command !== 'backup') throw new Error('Expected infra:cloud-region backup');
const run = new URL(
  new Date().toISOString().replace(/[:.]/g, '-') + '/',
  folder,
);
await mkdir(run, { mode: 0o700 });
const key = randomBytes(32);
await writeFile(new URL('backup.key', run), key, { mode: 0o600, flag: 'wx' });
async function encrypted(name, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const bytes = Buffer.from(JSON.stringify(data));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  const tag = cipher.getAuthTag();
  await writeFile(
    new URL(name + '.enc', run),
    Buffer.concat([iv, tag, ciphertext]),
    {
      mode: 0o600,
      flag: 'wx',
    },
  );
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  assert.ok(
    Buffer.concat([decipher.update(ciphertext), decipher.final()]).equals(
      bytes,
    ),
    'Encrypted backup verification failed',
  );
}
const ownerUrl = new URL(
  (await readFile(new URL('api/migration-database', cloud), 'utf8')).trim(),
);
const expected = parseEnv(
  await readFile(new URL('api/initialization.env', cloud), 'utf8'),
);
assert.equal(ownerUrl.hostname, expected.MIGRATION_PGHOST_UNPOOLED);
assert.equal(decodeURIComponent(ownerUrl.username), expected.MIGRATION_PGUSER);
assert.equal(ownerUrl.searchParams.get('sslmode'), 'verify-full');
assert.ok(ownerUrl.hostname.endsWith('.neon.tech'));
const client = new pg.Client({
  connectionString: ownerUrl.href,
  connectionTimeoutMillis: 10000,
  statement_timeout: 30000,
  application_name: 'yingke-region-backup',
});
const clients = [];
const report = {
  createdAt: new Date().toISOString(),
  scope: process.argv.includes('--database-only')
    ? 'database-and-configuration'
    : 'database-configuration-and-object-inventory',
  complete: false,
  cutover: false,
};
try {
  await client.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snapshot = (
    await client.query('SELECT pg_export_snapshot() AS snapshot')
  ).rows[0].snapshot;
  const tables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename",
    )
  ).rows;
  const manifest = {};
  for (const { tablename } of tables) {
    const result = await client.query(
      'SELECT row_to_json(t)::text AS row FROM app.' +
        pg.escapeIdentifier(tablename) +
        ' t',
    );
    const rows = result.rows.map((r) => r.row).sort();
    manifest[tablename] = {
      count: rows.length,
      sha256: createHash('sha256').update(rows.join('\n')).digest('hex'),
    };
  }
  const migrations = (
    await client.query(
      'SELECT name,sha256 FROM app.schema_migrations ORDER BY name',
    )
  ).rows;
  const sequences = (
    await client.query(
      "SELECT sequencename,last_value FROM pg_sequences WHERE schemaname='app'",
    )
  ).rows;
  await encrypted('database-manifest', {
    snapshot,
    manifest,
    migrations,
    sequences,
  });

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const hash = createHash('sha256');
  let bytes = 0;
  const measure = new Transform({
    transform(chunk, _, cb) {
      bytes += chunk.length;
      if (bytes > 1024 * 1024 * 1024)
        return cb(new Error('Backup exceeds 1 GiB safety budget'));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  const dump = spawn(
    '/opt/homebrew/opt/postgresql@18/bin/pg_dump',
    [
      '--format=custom',
      '--schema=app',
      '--no-owner',
      '--no-acl',
      '--snapshot=' + snapshot,
      '--lock-wait-timeout=10s',
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        PGHOST: ownerUrl.hostname,
        PGPORT: ownerUrl.port || '5432',
        PGUSER: decodeURIComponent(ownerUrl.username),
        PGPASSWORD: decodeURIComponent(ownerUrl.password),
        PGDATABASE: decodeURIComponent(ownerUrl.pathname.slice(1)),
        PGSSLMODE: 'verify-full',
        PGSSLROOTCERT: 'system',
        PGCONNECT_TIMEOUT: '10',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let diagnostic = '';
  dump.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-4096);
  });
  const exited = new Promise((resolve, reject) => {
    dump.on('error', reject);
    dump.on('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error('pg_dump failed; diagnostic retained privately')),
    );
  });
  await Promise.all([
    pipeline(
      dump.stdout,
      measure,
      cipher,
      createWriteStream(new URL('database.dump.enc', run), {
        mode: 0o600,
        flags: 'wx',
      }),
    ),
    exited.catch(async (error) => {
      await writeFile(new URL('dump-diagnostic.log', run), diagnostic, {
        mode: 0o600,
      });
      throw error;
    }),
  ]);
  await writeFile(
    new URL('dump-crypto.json', run),
    JSON.stringify({
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      bytes,
      sha256: hash.digest('hex'),
    }),
    { mode: 0o600 },
  );
  await writeFile(new URL('dump-diagnostic.log', run), diagnostic, {
    mode: 0o600,
  });
  await client.query('COMMIT');
  const crypto = JSON.parse(
    await readFile(new URL('dump-crypto.json', run), 'utf8'),
  );
  const verify = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(crypto.iv, 'hex'),
  );
  verify.setAuthTag(Buffer.from(crypto.tag, 'hex'));
  const verifiedHash = createHash('sha256');
  await pipeline(
    createReadStream(new URL('database.dump.enc', run)),
    verify,
    new Transform({
      transform(chunk, _, cb) {
        verifiedHash.update(chunk);
        cb();
      },
    }),
  );
  assert.equal(verifiedHash.digest('hex'), crypto.sha256);
  report.database = {
    tables: tables.length,
    migrations: migrations.length,
    dumpBytes: bytes,
    encryptedVerified: true,
  };
  await writeFile(
    new URL('database-counts.json', run),
    JSON.stringify(manifest, null, 2),
    { mode: 0o600 },
  );

  const rollback = {};
  for (const name of [
    'production-secrets.json',
    'storage-layout.json',
    'api/initialization.env',
    'api/migration-database',
    'api/database-identities.json',
    'api/api-database',
    'api/worker-database',
    'api/payments-database',
    'api/redis-url',
    'api/upload-writer.env',
    'api/media-reader.env',
    'media-worker/upload-reader.env',
    'media-worker/media-writer.env',
    ...['api', 'admin', 'creator', 'media-worker', 'payments', 'gateway'].map(
      (service) => service + '/production-env.json',
    ),
  ]) {
    rollback[name] = await readFile(new URL(name, cloud), 'utf8');
  }
  await encrypted('rollback-config', rollback);

  const layout = JSON.parse(rollback['storage-layout.json']);
  const objects = {};
  report.objects = {};
  if (!process.argv.includes('--database-only'))
    for (const [name, file, branch] of [
      ['uploads', 'api/upload-writer.env', layout.uploadBranch],
      ['media', 'media-worker/media-writer.env', layout.mediaBranch],
    ]) {
      const env = parseEnv(rollback[file]);
      const endpoint = new URL(env.AWS_ENDPOINT_URL_S3);
      assert.equal(endpoint.protocol, 'https:');
      assert.ok(endpoint.hostname.startsWith(branch + '.storage.'));
      assert.ok(endpoint.hostname.endsWith('.aws.neon.tech'));
      const c = new s3.S3Client({
        endpoint: endpoint.origin,
        region: env.AWS_REGION,
        forcePathStyle: true,
        maxAttempts: 2,
        requestHandler: {
          httpsAgent: new Agent({ proxyEnv: process.env }),
          connectionTimeout: 5000,
          requestTimeout: 15000,
        },
        credentials: {
          accessKeyId: env.AWS_ACCESS_KEY_ID,
          secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        },
      });
      clients.push(c);
      objects[name] = [];
      const buckets =
        (
          await c.send(new s3.ListBucketsCommand({}), {
            abortSignal: AbortSignal.timeout(20000),
          })
        ).Buckets ?? [];
      for (const bucket of buckets) {
        assert.ok(
          ['yingke-originals', 'yingke-media'].includes(bucket.Name),
          'Unexpected source bucket',
        );
        let token;
        do {
          const page = await c.send(
            new s3.ListObjectsV2Command({
              Bucket: bucket.Name,
              MaxKeys: 500,
              ...(token ? { ContinuationToken: token } : {}),
            }),
            { abortSignal: AbortSignal.timeout(20000) },
          );
          for (const o of page.Contents ?? [])
            objects[name].push({
              bucket: bucket.Name,
              key: o.Key,
              size: o.Size,
              etag: o.ETag,
              modified: o.LastModified,
            });
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
          assert.ok(!page.IsTruncated || token, 'Invalid listing pagination');
        } while (token);
      }
      report.objects[name] = {
        count: objects[name].length,
        bytes: objects[name].reduce((sum, o) => sum + o.size, 0),
      };
    }
  await encrypted('object-manifest', objects);
  report.complete = true;
  await writeFile(
    new URL('report.json', run),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
  await writeFile(
    new URL('latest-backup.json', folder),
    JSON.stringify({ directory: run.pathname, ...report }, null, 2),
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report));
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  await writeFile(
    new URL('report.json', run),
    JSON.stringify({ ...report, error: error.code ?? error.name }, null, 2),
    { mode: 0o600 },
  );
  throw new Error(
    'Region backup did not complete; production connections unchanged',
    { cause: error.code },
  );
} finally {
  await client.end();
  for (const c of clients) c.destroy();
  key.fill(0);
}

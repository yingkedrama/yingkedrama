import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createRequire } from 'node:module';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const folder = new URL('.local/data-migration/', root),
  cloud = new URL('.local/cloud/', root);
const destination = new URL('destination/', folder);
const plan = JSON.parse(await readFile(new URL('plan.json', folder), 'utf8'));
const command = process.argv[3];
if (command !== 'prepare-cutover') {
  const completed = await readFile(new URL('complete.json', folder), 'utf8')
    .then(JSON.parse)
    .catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  assert.ok(
    !completed?.localConfigurationPromoted,
    'Migration already completed; refusing to reuse the previous cutover',
  );
}
const run = promisify(execFile);
async function cli(service, args) {
  const { stdout, stderr } = await run(
    'pnpm',
    ['infra:cloud', '--service', service, ...args],
    { cwd: root, env: process.env, timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
  );
  await writeFile(
    new URL('cloud-' + service + '-private.log', folder),
    stdout + stderr,
    { mode: 0o600 },
  );
  for (const m of stdout.matchAll(/^\{/gm))
    try {
      return JSON.parse(stdout.slice(m.index).trim());
    } catch {}
  return null;
}
async function save(path, value) {
  await mkdir(new URL('./', path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(value, null, 2), { mode: 0o600 });
}
if (command === 'prepare-cutover') {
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
    ...['api', 'admin', 'creator', 'gateway', 'media-worker', 'payments'].map(
      (x) => x + '/production-env.json',
    ),
  ]) {
    const source = await readFile(new URL(name, cloud));
    const path = new URL('source/' + name, folder);
    await mkdir(new URL('./', path), { recursive: true, mode: 0o700 });
    try {
      await writeFile(path, source, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      assert.ok(
        (await readFile(path)).equals(source),
        'Source configuration changed after migration staging',
      );
    }
  }
  const env = {};
  for (const [service, db, upload, media] of [
    ['api', 'api', 'api/upload-writer.env', 'api/media-reader.env'],
    [
      'media-worker',
      'worker',
      'media-worker/upload-reader.env',
      'media-worker/media-writer.env',
    ],
  ]) {
    const u = parseEnv(await readFile(new URL(upload, destination), 'utf8')),
      m = parseEnv(await readFile(new URL(media, destination), 'utf8'));
    assert.ok(
      new URL(u.AWS_ENDPOINT_URL_S3).hostname.includes(
        '.storage.' + plan.destination.storageCell + '.ap-southeast-1.',
      ),
    );
    env[service] = {
      DATABASE_URL: (
        await readFile(new URL('api/' + db + '-database', destination), 'utf8')
      ).trim(),
      S3_REGION: 'ap-southeast-1',
      S3_ENDPOINT: u.AWS_ENDPOINT_URL_S3,
      S3_PUBLIC_ENDPOINT: u.AWS_ENDPOINT_URL_S3,
      S3_ACCESS_KEY_ID: u.AWS_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: u.AWS_SECRET_ACCESS_KEY,
      S3_MEDIA_ENDPOINT: m.AWS_ENDPOINT_URL_S3,
      S3_MEDIA_ACCESS_KEY_ID: m.AWS_ACCESS_KEY_ID,
      S3_MEDIA_SECRET_ACCESS_KEY: m.AWS_SECRET_ACCESS_KEY,
    };
  }
  env.payments = {
    DATABASE_URL: (
      await readFile(new URL('api/payments-database', destination), 'utf8')
    ).trim(),
  };
  env.admin = { ADMIN_UPLOAD_ORIGINS: 'https://media.hulaquan.tv' };
  await save(new URL('cutover-variables.json', folder), env);
  const deployments = [];
  for (const service of [
    'api',
    'admin',
    'creator',
    'gateway',
    'media-worker',
    'payments',
  ]) {
    const association = JSON.parse(
      await readFile(new URL(service + '/.vercel/project.json', cloud), 'utf8'),
    );
    const p = await cli(service, [
      'api',
      '/v9/projects/' + association.projectId,
    ]);
    assert.equal(p.id, association.projectId);
    deployments.push({
      service,
      projectId: p.id,
      productionId: p.targets.production.id,
      paused: p.paused ?? false,
    });
  }
  await save(new URL('before-cutover-deployments.json', folder), deployments);
  console.log({
    prepared: true,
    databaseRoles: 3,
    storageIdentities: 4,
    requiresRedisProvisioning: true,
    productionChanged: false,
  });
} else if (command === 'source-freeze') {
  const copied = JSON.parse(
    await readFile(new URL('copy-verification.json', folder), 'utf8'),
  );
  assert.equal(copied.complete?.event, 'REGION_OBJECT_COPY_COMPLETE');
  const context = JSON.parse(
    await readFile(new URL('copy-context.json', folder), 'utf8'),
  );
  assert.equal(copied.complete.sha256, context.sha256);
  assert.equal(
    JSON.parse(
      await readFile(new URL('copy-verification.json', folder), 'utf8'),
    ).isolated,
    true,
  );
  assert.equal(
    JSON.parse(await readFile(new URL('redis-rehearsal.json', folder), 'utf8'))
      .rehearsal,
    true,
  );
  const source = new URL(
    (
      await readFile(new URL('source/api/migration-database', folder), 'utf8')
    ).trim(),
  );
  assert.ok(source.hostname.endsWith('.us-east-1.aws.neon.tech'));
  const target = new URL(
    (
      await readFile(new URL('api/migration-database', destination), 'utf8')
    ).trim(),
  );
  assert.notEqual(source.hostname, target.hostname);
  const identities = JSON.parse(
    await readFile(
      new URL('source/api/database-identities.json', folder),
      'utf8',
    ),
  );
  const roles = ['api', 'worker', 'payments'].map((n) => {
    assert.equal(identities[n].role, 'yingke_' + n);
    return identities[n].role;
  });
  const apiAssociation = JSON.parse(
    await readFile(new URL('api/.vercel/project.json', cloud), 'utf8'),
  );
  const apiProject = await cli('api', [
    'api',
    '/v9/projects/' + apiAssociation.projectId,
  ]);
  assert.equal(
    apiProject.paused,
    true,
    'Pause API production traffic in Vercel before freezing database writers',
  );
  await save(new URL('traffic-paused.json', folder), {
    paused: true,
    at: new Date().toISOString(),
  });
  await delay(10000);
  const pg = createRequire(new URL('packages/database/package.json', root))(
    'pg',
  );
  const client = new pg.Client({
    connectionString: source.href,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  });
  let committed = false;
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='10s'");
    for (const role of roles)
      await client.query(
        'ALTER ROLE ' + pg.escapeIdentifier(role) + ' NOLOGIN',
      );
    const list = roles.map(pg.escapeIdentifier).join(',');
    await client.query(
      'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA app FROM ' + list,
    );
    await client.query(
      'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA app FROM ' + list,
    );
    await client.query('REVOKE USAGE ON SCHEMA app FROM ' + list);
    await client.query('COMMIT');
    committed = true;
    const rows = (
      await client.query(
        "SELECT rolname,rolcanlogin,has_schema_privilege(rolname,'app','USAGE') AS usage FROM pg_roles WHERE rolname=ANY($1)",
        [roles],
      )
    ).rows;
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => !r.rolcanlogin && !r.usage));
    await save(new URL('source-freeze.json', folder), {
      frozen: true,
      at: new Date().toISOString(),
      roles,
      sourceHostSha256: createHash('sha256')
        .update(source.hostname)
        .digest('hex'),
    });
    console.log({
      productionTrafficPaused: true,
      sourceDatabaseWritesBlocked: true,
      roles: 3,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    await save(new URL('source-freeze-failed.json', folder), {
      checkedAt: new Date().toISOString(),
      databaseFrozen: committed,
      trafficPaused: true,
      requiresConsoleRecovery: true,
    });
    throw new Error(
      'Source freeze failed; inspect private migration state (' +
        (error.code ?? error.name) +
        ')',
    );
  } finally {
    await client.end();
  }
} else if (command === 'apply-cutover-env') {
  const freeze = JSON.parse(
    await readFile(new URL('source-freeze.json', folder), 'utf8'),
  );
  for (const name of [
    'final-restore.json',
    'redis-restored.json',
    'source-objects-final.json',
  ]) {
    const report = JSON.parse(await readFile(new URL(name, folder), 'utf8'));
    assert.equal(
      report.sourceFreezeAt,
      freeze.at,
      'Cutover report belongs to a different write freeze',
    );
  }
  assert.equal(
    JSON.parse(await readFile(new URL('source-freeze.json', folder), 'utf8'))
      .frozen,
    true,
  );
  assert.equal(
    JSON.parse(await readFile(new URL('final-restore.json', folder), 'utf8'))
      .allRowDigestsMatched,
    true,
  );
  const redis = (
    await readFile(new URL('destination/api/redis-url', folder), 'utf8')
  ).trim();
  assert.equal(new URL(redis).protocol, 'rediss:');
  const redisTarget = JSON.parse(
    await readFile(new URL('redis-destination-verified.json', folder), 'utf8'),
  );
  assert.equal(redisTarget.region, 'ap-southeast-1');
  assert.equal(redisTarget.plan, 'free');
  assert.equal(redisTarget.tls, true);
  assert.equal(redisTarget.evictionPolicy, 'noeviction');
  assert.equal(
    redisTarget.endpointSha256,
    createHash('sha256').update(new URL(redis).host).digest('hex'),
    'Redis verification does not match the staged target',
  );
  assert.equal(
    JSON.parse(await readFile(new URL('redis-restored.json', folder), 'utf8'))
      .sourceUntouched,
    true,
  );
  const env = JSON.parse(
    await readFile(new URL('cutover-variables.json', folder), 'utf8'),
  );
  env.api.REDIS_URL = redis;
  env['media-worker'].REDIS_URL = redis;
  await save(new URL('env-applied.json', folder), {
    startedAt: new Date().toISOString(),
    complete: false,
  });
  for (const [service, values] of Object.entries(env))
    for (const [key, value] of Object.entries(values)) {
      const r = spawnSync(
        'pnpm',
        [
          'infra:cloud',
          '--service',
          service,
          'env',
          'add',
          key,
          '--environment',
          'production',
          '--sensitive',
          '--force',
          '--yes',
        ],
        {
          cwd: root,
          env: process.env,
          input: value,
          encoding: 'utf8',
          timeout: 60000,
        },
      );
      if (r.status !== 0)
        throw new Error('Could not configure ' + service + ':' + key);
      console.log('Configured ' + service + ':' + key);
    }
  const workerAssociation = JSON.parse(
    await readFile(new URL('media-worker/.vercel/project.json', cloud), 'utf8'),
  );
  const workerProject = await cli('media-worker', [
    'api',
    '/v9/projects/' + workerAssociation.projectId,
  ]);
  if (workerProject.env.some((entry) => entry.key === 'REGION_COPY_TARGETS'))
    await cli('media-worker', [
      'env',
      'rm',
      'REGION_COPY_TARGETS',
      '--environment',
      'production',
      '--confirm-name',
      'REGION_COPY_TARGETS',
    ]);
  await save(new URL('env-applied.json', folder), {
    completedAt: new Date().toISOString(),
    complete: true,
  });
} else throw new Error('Unknown cutover command');

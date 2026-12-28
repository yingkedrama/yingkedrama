import { readFile, writeFile, realpath } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { createDecipheriv, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const ouba =
  process.argv.length === 6 &&
  process.argv[4] === '--brand' &&
  process.argv[5] === 'ouba';
if (ouba && !['neon-login', 'neon-logout'].includes(process.argv[3]))
  throw new Error('Invalid brand operation');
const folder = new URL(
  ouba ? '.local/cloud/ouba/' : '.local/data-migration/',
  root,
);
const destination = new URL('destination/', folder);
const command = process.argv[3];
const plan = JSON.parse(await readFile(new URL('plan.json', folder), 'utf8'));
if (command === 'neon-login' || command === 'neon-logout') {
  const logout = command === 'neon-logout';
  const authFile = new URL('neon-auth/credentials.json', folder);
  const previous = logout ? JSON.parse(await readFile(authFile, 'utf8')) : null;
  const child = spawn(
    'pnpm',
    [
      'dlx',
      'neon@9.11.4',
      ...(logout ? ['profile', 'remove', 'DEFAULT', '--yes'] : ['login']),
      '--config-dir',
      new URL('neon-auth/', folder).pathname,
    ],
    {
      cwd: root,
      env: process.env,
      stdio: logout ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    },
  );
  let diagnostic = '';
  if (logout)
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        diagnostic = (diagnostic + chunk).slice(-65536);
      });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  if (logout)
    await writeFile(new URL('neon-logout-private.log', folder), diagnostic, {
      mode: 0o600,
    });
  if (code !== 0) throw new Error('Neon CLI authentication incomplete');
  if (logout) {
    assert.ok(
      diagnostic.includes('Revoked the OAuth token'),
      'Neon did not confirm remote OAuth revocation',
    );
    const removed = await readFile(authFile).then(
      () => false,
      (error) => {
        if (error.code !== 'ENOENT') throw error;
        return true;
      },
    );
    assert.equal(removed, true);
    const response = await fetch(
      'https://console.neon.tech/api/v2/projects/' + plan.destination.project,
      {
        headers: { authorization: 'Bearer ' + previous.access_token },
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      },
    );
    await response.body?.cancel();
    assert.ok(
      [401, 403].includes(response.status),
      'Previous temporary access token remains usable',
    );
    const report = {
      checkedAt: new Date().toISOString(),
      remoteOAuthRevoked: true,
      localCredentialsRemoved: true,
      previousAccessRejected: true,
    };
    await writeFile(
      new URL('neon-logout.json', folder),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    console.log(JSON.stringify(report));
  }
} else if (command === 'restore-rehearsal' || command === 'restore-final') {
  const final = command === 'restore-final';
  const completed = await readFile(new URL('complete.json', folder), 'utf8')
    .then(JSON.parse)
    .catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  assert.ok(
    !completed?.localConfigurationPromoted,
    'Migration already completed; refusing to overwrite an active destination',
  );
  if (final) {
    assert.equal(
      JSON.parse(await readFile(new URL('source-freeze.json', folder), 'utf8'))
        .frozen,
      true,
    );
    assert.equal(
      JSON.parse(await readFile(new URL('rehearsal.json', folder), 'utf8'))
        .allRowDigestsMatched,
      true,
    );
  }
  const name = process.argv[4];
  assert.match(name ?? '', /^\d{4}-\d{2}-\d{2}T[\d-]+Z$/);
  const run = new URL(name + '/', folder);
  assert.equal(await realpath(run), run.pathname.slice(0, -1));
  const report = JSON.parse(
    await readFile(new URL('report.json', run), 'utf8'),
  );
  assert.equal(report.database?.encryptedVerified, true);
  let freeze;
  if (final) {
    freeze = JSON.parse(
      await readFile(new URL('source-freeze.json', folder), 'utf8'),
    );
    assert.equal(report.complete, true);
    assert.ok(
      Date.parse(report.createdAt) >= Date.parse(freeze.at),
      'Final database backup must be taken after the source write freeze',
    );
  }
  const key = await readFile(new URL('backup.key', run));
  const crypto = JSON.parse(
    await readFile(new URL('dump-crypto.json', run), 'utf8'),
  );
  const target = new URL(
    (
      await readFile(new URL('api/migration-database', destination), 'utf8')
    ).trim(),
  );
  assert.ok(target.hostname.endsWith('.ap-southeast-1.aws.neon.tech'));
  assert.equal(target.searchParams.get('sslmode'), 'verify-full');
  const source = new URL(
    (
      await readFile(
        new URL('.local/cloud/api/migration-database', root),
        'utf8',
      )
    ).trim(),
  );
  assert.notEqual(target.hostname, source.hostname);
  const pg = createRequire(new URL('packages/database/package.json', root))(
    'pg',
  );
  const client = new pg.Client({
    connectionString: target.href,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  });
  try {
    await client.connect();
    const existing = await client.query(
      "SELECT 1 FROM pg_namespace WHERE nspname='app'",
    );
    if (!final)
      assert.equal(
        existing.rowCount,
        0,
        'Destination already contains app schema; refusing overwrite',
      );
    const env = {
      ...process.env,
      PGHOST: target.hostname,
      PGPORT: target.port || '5432',
      PGUSER: decodeURIComponent(target.username),
      PGPASSWORD: decodeURIComponent(target.password),
      PGDATABASE: decodeURIComponent(target.pathname.slice(1)),
      PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: 'system',
      PGCONNECT_TIMEOUT: '10',
    };
    const child = spawn(
      '/opt/homebrew/opt/postgresql@18/bin/pg_restore',
      [
        '--dbname=' + decodeURIComponent(target.pathname.slice(1)),
        ...(final ? ['--clean', '--if-exists'] : []),
        '--no-owner',
        '--no-acl',
        '--single-transaction',
        '--exit-on-error',
      ],
      { cwd: root, env, stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let diagnostic = '';
    child.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-8192);
    });
    const exited = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) =>
        code === 0
          ? resolve()
          : reject(new Error('Restore failed; private diagnostic saved')),
      );
    });
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(crypto.iv, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(crypto.tag, 'hex'));
    try {
      await Promise.all([
        pipeline(
          createReadStream(new URL('database.dump.enc', run)),
          decipher,
          child.stdin,
        ),
        exited,
      ]);
    } finally {
      await writeFile(new URL('restore-diagnostic.log', run), diagnostic, {
        mode: 0o600,
      });
    }
    const encrypted = await readFile(new URL('database-manifest.enc', run));
    const verify = createDecipheriv(
      'aes-256-gcm',
      key,
      encrypted.subarray(0, 12),
    );
    verify.setAuthTag(encrypted.subarray(12, 28));
    const expected = JSON.parse(
      Buffer.concat([
        verify.update(encrypted.subarray(28)),
        verify.final(),
      ]).toString('utf8'),
    );
    await client.query("SET TIME ZONE 'UTC'");
    for (const [table, entry] of Object.entries(expected.manifest)) {
      const { rows } = await client.query(
        'SELECT row_to_json(t)::text AS row FROM app.' +
          pg.escapeIdentifier(table) +
          ' t',
      );
      assert.equal(rows.length, entry.count, 'Row count mismatch: ' + table);
      assert.equal(
        createHash('sha256')
          .update(
            rows
              .map((r) => r.row)
              .sort()
              .join('\n'),
          )
          .digest('hex'),
        entry.sha256,
        'Row digest mismatch: ' + table,
      );
    }
    const result = {
      checkedAt: new Date().toISOString(),
      destinationProject: plan.destination.project,
      region: 'ap-southeast-1',
      restoredTables: Object.keys(expected.manifest).length,
      migrations: expected.migrations.length,
      allRowDigestsMatched: true,
      ...(final ? { sourceFreezeAt: freeze.at, backupDirectory: name } : {}),
      productionCutover: false,
    };
    await writeFile(
      new URL(final ? 'final-restore.json' : 'rehearsal.json', folder),
      JSON.stringify(result, null, 2),
      { mode: 0o600 },
    );
    console.log(JSON.stringify(result));
  } finally {
    key.fill(0);
    await client.end();
  }
} else throw new Error('Unsupported preparation command');

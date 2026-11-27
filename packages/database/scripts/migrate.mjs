import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { requireEnv, verifyMigrationTarget } from './environment.mjs';

verifyMigrationTarget();

const client = new pg.Client({
  connectionString: requireEnv('DATABASE_URL'),
  connectionTimeoutMillis: 5_000,
  application_name: 'shortvideo-migrate',
});
let connected = false;
let locked = false;
let transaction = false;
let phase = 'connect';

try {
  await client.connect();
  connected = true;
  phase = 'migration lock';
  await client.query("SET lock_timeout = '5s'");
  await client.query("SET statement_timeout = '60s'");
  await client.query('SELECT pg_advisory_lock($1::bigint)', ['7040215901']);
  locked = true;
  phase = 'schema setup';
  const schema = await client.query(
    "SELECT 1 FROM pg_namespace WHERE nspname = 'app'",
  );
  if (schema.rowCount === 0) await client.query('CREATE SCHEMA app');
  await client.query(`CREATE TABLE IF NOT EXISTS app.schema_migrations (
    name text PRIMARY KEY,
    sha256 char(64) NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const directory = new URL('../migrations/', import.meta.url);
  const files = (await readdir(directory))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (
    !files.length ||
    files.some((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name))
  ) {
    throw new Error('Invalid migration filenames.');
  }
  if (new Set(files.map((name) => name.slice(0, 4))).size !== files.length) {
    throw new Error('Duplicate migration sequence.');
  }
  const applied = await client.query(
    'SELECT name, sha256 FROM app.schema_migrations',
  );
  const byName = new Map(applied.rows.map((row) => [row.name, row.sha256]));
  for (const name of byName.keys()) {
    if (!files.includes(name))
      throw new Error(`Missing applied migration ${name}.`);
  }
  for (const name of files) {
    phase = name;
    const sql = await readFile(new URL(name, directory), 'utf8');
    const digest = createHash('sha256').update(sql).digest('hex');
    if (byName.has(name)) {
      if (byName.get(name) !== digest)
        throw new Error(`Applied migration changed: ${name}.`);
      console.log(`Verified ${name}`);
      continue;
    }
    if ([...byName.keys()].some((appliedName) => appliedName > name)) {
      throw new Error(`Out-of-order migration: ${name}.`);
    }
    await client.query('BEGIN');
    transaction = true;
    await client.query('SET LOCAL search_path TO app, public');
    await client.query(sql);
    await client.query(
      'INSERT INTO app.schema_migrations(name, sha256) VALUES ($1, $2)',
      [name, digest],
    );
    await client.query('COMMIT');
    transaction = false;
    byName.set(name, digest);
    console.log(`Applied ${name}`);
  }
} catch (error) {
  if (transaction) await client.query('ROLLBACK').catch(() => {});
  console.error(
    `Migration failed during ${phase} (${error.code ?? 'validation'}). No credentials were printed.`,
  );
  if (!error.code && error instanceof Error) console.error(error.message);
  process.exitCode = 1;
} finally {
  if (locked)
    await client
      .query('SELECT pg_advisory_unlock($1::bigint)', ['7040215901'])
      .catch(() => {});
  if (connected) await client.end();
}

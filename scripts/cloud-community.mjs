import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';

// A logical data snapshot for additive migrations. Never serialize a connection URL.
export async function snapshot(db, folder, pg) {
  const destination = new URL('snapshot-' + Date.now() + '/', folder);
  await mkdir(destination, { mode: 0o700 });
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const hash = createHash('sha256');
  const path = new URL('rows.ndjson.gcm', destination);
  const file = await open(path, 'wx', 0o600);
  let tables = 0,
    rows = 0;
  async function append(record) {
    const data = JSON.stringify(record) + '\n';
    hash.update(data);
    await file.writeFile(cipher.update(data));
  }
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const list = await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY tablename",
    );
    if (!list.rows.some((r) => r.tablename === 'schema_migrations'))
      throw new Error('Missing app schema');
    for (const { tablename } of list.rows) {
      tables++;
      await append({ table: tablename });
      await db.query(
        'DECLARE snapshot_page NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS data FROM app.' +
          pg.escapeIdentifier(tablename) +
          ' t',
      );
      for (;;) {
        const batch = await db.query('FETCH 256 FROM snapshot_page');
        if (!batch.rowCount) break;
        rows += batch.rowCount;
        await append({ data: batch.rows.map((r) => r.data) });
      }
      await db.query('CLOSE snapshot_page');
    }
    const sequences = await db.query(
      "SELECT sequencename,last_value::text FROM pg_sequences WHERE schemaname='app' ORDER BY sequencename",
    );
    await append({ sequences: sequences.rows });
    await db.query('COMMIT');
    await file.writeFile(cipher.final());
    await file.sync();
  } finally {
    await file.close();
  }
  const tag = cipher.getAuthTag();
  await writeFile(
    new URL('snapshot.key', destination),
    Buffer.concat([key, iv, tag]),
    { mode: 0o600, flag: 'wx' },
  );
  const verify = createDecipheriv('aes-256-gcm', key, iv);
  verify.setAuthTag(tag);
  const actual = createHash('sha256');
  for await (const chunk of createReadStream(path))
    actual.update(verify.update(chunk));
  actual.update(verify.final());
  const sha256 = hash.digest('hex');
  if (actual.digest('hex') !== sha256)
    throw new Error('Snapshot verification failed');
  await writeFile(
    new URL('verified.json', destination),
    JSON.stringify({ tables, rows, sha256 }),
    { mode: 0o600, flag: 'wx' },
  );
  console.log('Verified encrypted snapshot, tables:', tables);
}

export async function communityGrants(db) {
  await db.query(
    'REVOKE ALL ON app.rainbow_circle_gifts,app.drama_ratings FROM yingke_api',
  );
  await db.query(
    'GRANT SELECT,INSERT ON app.rainbow_circle_gifts TO yingke_api',
  );
  await db.query(
    'GRANT SELECT,INSERT,UPDATE,DELETE ON app.drama_ratings TO yingke_api',
  );
  await db.query('REVOKE ALL ON app.creator_play_totals FROM yingke_api');
  await db.query(
    'GRANT SELECT,INSERT,UPDATE ON app.creator_play_totals TO yingke_api',
  );
  const { rows } = await db.query(`SELECT r.role,t.name,
    has_table_privilege(r.role,t.name,'SELECT') AS readable,
    has_table_privilege(r.role,t.name,'INSERT') AS writable,
    has_table_privilege(r.role,t.name,'UPDATE') AS editable,
    has_table_privilege(r.role,t.name,'DELETE') AS removable
    FROM (VALUES('yingke_api'),('yingke_payments'),('yingke_worker')) r(role)
    CROSS JOIN (VALUES('app.rainbow_circle_gifts'),('app.drama_ratings'),('app.creator_play_totals')) t(name)`);
  for (const row of rows) {
    const api = row.role === 'yingke_api';
    const edit = api && row.name === 'app.drama_ratings';
    if (
      row.readable !== api ||
      row.writable !== api ||
      row.editable !== (api && row.name !== 'app.rainbow_circle_gifts') ||
      row.removable !== edit
    )
      throw new Error('Community grant check failed');
  }
}

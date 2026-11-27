import pg from 'pg';
import { readFileSync } from 'node:fs';
const max = Number(
  process.env.DB_POOL_MAX ??
    (['worker', 'payments'].includes(process.env.SERVICE_ROLE ?? '') ? 3 : 10),
);
const instances = Number(process.env.SERVICE_MAX_INSTANCES ?? 1),
  allocation = Number(process.env.DB_CONNECTION_ALLOCATION ?? 40);
if (
  !Number.isInteger(max) ||
  max < 1 ||
  max > 40 ||
  !Number.isInteger(instances) ||
  instances < 1 ||
  !Number.isSafeInteger(allocation) ||
  allocation < 1 ||
  allocation > 10000 ||
  max * instances > allocation
)
  throw new Error('Invalid database connection budget');
import type { PoolClient, QueryResultRow } from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL_FILE
    ? readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim()
    : process.env.DATABASE_URL,
  max,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 30000,
  statement_timeout: 5000,
  options:
    '-c search_path=app,public -c timezone=UTC -c lock_timeout=3000 -c idle_in_transaction_session_timeout=10000',
  application_name: 'shortvideo-' + (process.env.SERVICE_ROLE ?? 'api'),
});
pool.on('error', () => console.error('Database idle connection failed.'));
export type Db = Pick<PoolClient, 'query'>;
export async function query<T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
  values: unknown[] = [],
  db: Db = pool,
): Promise<T[]> {
  return (await db.query<T>(sql, values)).rows;
}
export async function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
export async function changed(db: Db, domain: string, entityKey: string) {
  const [g] = await query<{ revision: string }>(
    `INSERT INTO cache_generations(domain,entity_key) VALUES($1,$2) ON CONFLICT(domain,entity_key) DO UPDATE SET revision=cache_generations.revision+1,updated_at=now() RETURNING revision::text`,
    [domain, entityKey],
    db,
  );
  if (!g) throw new Error('Generation missing');
  await db.query(
    `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,aggregate_revision,payload) VALUES('cache.invalidate',$1,$2,$3,$4)`,
    [domain, entityKey, g.revision, JSON.stringify({ domain, entityKey })],
  );
}

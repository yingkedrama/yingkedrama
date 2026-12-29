import pg from 'pg';
import { readFileSync } from 'node:fs';
const max = Number(
  process.env.DB_POOL_MAX ??
    (['worker', 'payments'].includes(process.env.SERVICE_ROLE ?? '') ? 3 : 10),
);
const poolMode = process.env.DB_POOL_MODE ?? 'direct';
if (!['direct', 'transaction'].includes(poolMode))
  throw new Error('Invalid database pooling mode');
const transactionPooling = poolMode === 'transaction';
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
  query_timeout: 8000,
  ...(transactionPooling
    ? {}
    : {
        statement_timeout: 5000,
        options:
          '-c search_path=app,public -c timezone=UTC -c lock_timeout=3000 -c idle_in_transaction_session_timeout=10000',
      }),
  application_name: 'shortvideo-' + (process.env.SERVICE_ROLE ?? 'api'),
});
pool.on('error', () => console.error('Database idle connection failed.'));
export type Db = Pick<PoolClient, 'query'>;
// Used by the media worker's poll and the API's claim, where t is the transition.
export const paidMediaJobsFinished = `(
  EXISTS (SELECT 1 FROM paid_media_transition_episodes a
          JOIN transcode_jobs j ON j.media_version_id=a.new_version
          WHERE a.transition_id=t.id AND j.status IN ('failed','cancelled'))
  OR NOT EXISTS (SELECT 1 FROM paid_media_transition_episodes a
                 JOIN transcode_jobs j ON j.media_version_id=a.new_version
                 WHERE a.transition_id=t.id AND j.status<>'succeeded')
)`;

export async function query<T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
  values: unknown[] = [],
  db: Db = pool,
): Promise<T[]> {
  // Transaction poolers reject startup options and may change backend between queries.
  // Keep schema/timeouts scoped to the same transaction as the protected statement.
  if (transactionPooling && db === pool)
    return transaction((client) => query<T>(sql, values, client));
  return (await db.query<T>(sql, values)).rows;
}
export async function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    // Constant setup SQL can share one protocol round trip. Business parameters
    // stay in their own parameterized statement after all local settings apply.
    await db.query(
      transactionPooling
        ? "BEGIN; SET LOCAL search_path TO app,public; SET LOCAL timezone TO 'UTC'; SET LOCAL statement_timeout=5000; SET LOCAL lock_timeout=3000; SET LOCAL idle_in_transaction_session_timeout=10000"
        : 'BEGIN',
    );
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
  await enqueueCacheInvalidation(db, domain, entityKey, g.revision);
  return g.revision;
}
export async function enqueueCacheInvalidation(
  db: Db,
  domain: string,
  entityKey: string,
  revision: string,
) {
  await db.query(
    `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,aggregate_revision,payload) VALUES('cache.invalidate',$1,$2,$3,$4)`,
    [domain, entityKey, revision, JSON.stringify({ domain, entityKey })],
  );
}

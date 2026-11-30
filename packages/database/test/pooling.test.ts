import { test } from 'node:test';
import assert from 'node:assert/strict';

test('transaction pooling scopes schema and server limits to every statement and rolls back failed work', async () => {
  process.env.DB_POOL_MODE = 'transaction';
  const { query, transaction, pool } = await import('../src/index');
  try {
    const settings = await query<{
      schema: string;
      timeout: string;
      lock_timeout: string;
      idle: string;
      timezone: string;
    }>(
      "SELECT current_setting('search_path') AS schema,current_setting('statement_timeout') AS timeout,current_setting('lock_timeout') AS lock_timeout,current_setting('idle_in_transaction_session_timeout') AS idle,current_setting('timezone') AS timezone",
    );
    assert.deepEqual(settings[0], {
      schema: 'app, public',
      timeout: '5s',
      lock_timeout: '3s',
      idle: '10s',
      timezone: 'UTC',
    });
    await assert.rejects(
      transaction(async (client) => {
        await client.query('SET LOCAL statement_timeout=50');
        await client.query('SELECT pg_sleep(0.2)');
      }),
      (error: unknown) =>
        error instanceof Error && Reflect.get(error, 'code') === '57014',
    );
    assert.equal((await query<{ ok: number }>('SELECT 1 AS ok'))[0]?.ok, 1);
    const client = await pool.connect();
    try {
      // SET LOCAL must not leak to the backend after COMMIT/ROLLBACK.
      assert.notEqual(
        (await client.query('SHOW statement_timeout')).rows[0]
          ?.statement_timeout,
        '50ms',
      );
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
    delete process.env.DB_POOL_MODE;
  }
});

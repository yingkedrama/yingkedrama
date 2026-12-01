import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import {
  storage,
  redis,
  key,
  connectRuntime,
  closeRuntime,
} from '@shortvideo/runtime';
import { createApp } from '../src/app';
import { cleanupExpiredUploads } from '../src/services/upload-cleanup';

test('maintenance rejects untrusted requests and retries failed aborts without losing durable upload state', async (t) => {
  await connectRuntime();
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const fragmentUpload = randomUUID();
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = randomUUID() + randomUUID();
  const counter = key('rate:maintenance:uploads');
  await redis.del(counter);
  const abort = t.mock.method(
    storage,
    'abort',
    async (_bucket: string, _path: string, upload: string) => {
      if (upload === ids[1]) {
        const error = new Error('NoSuchUpload');
        error.name = 'NoSuchUpload';
        throw error;
      }
      if (upload === ids[2]) throw new Error('Network failure');
      return {};
    },
  );
  try {
    for (let i = 0; i < ids.length; i++)
      await query(
        "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,created_at,expires_at,multipart_upload_id) VALUES($1::uuid,'video','test',$1::text,1,'test',now()-interval '2 days',now()-interval '1 day',$2)",
        [ids[i], i === 3 ? null : ids[i]],
      );
    const app = createApp();
    const target = '/internal/maintenance/uploads';
    assert.equal((await app.request(target)).status, 403);
    assert.equal(
      (
        await app.request(target, {
          headers: { authorization: 'Bearer invalid' },
        })
      ).status,
      403,
    );
    assert.equal(abort.mock.callCount(), 0);
    const headers = { authorization: 'Bearer ' + process.env.CRON_SECRET };
    const report = await app.request(target, { headers });
    assert.equal(report.status, 503);
    const statuses = await query<{ id: string; status: string }>(
      'SELECT id,status FROM upload_sessions WHERE id=ANY($1::uuid[])',
      [ids],
    );
    for (const row of statuses)
      assert.equal(row.status, row.id === ids[2] ? 'uploading' : 'expired');
    assert.equal((await app.request(target, { headers })).status, 429);
    await redis.del(counter);
    abort.mock.mockImplementation(async () => ({}));
    assert.equal((await app.request(target, { headers })).status, 200);
    assert.equal(
      (
        await query<{ status: string }>(
          'SELECT status FROM upload_sessions WHERE id=$1',
          [ids[2]],
        )
      )[0]?.status,
      'expired',
    );
    await query(
      `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,created_at,expires_at,transport,chunk_bytes)
      VALUES($1::uuid,'video','test',$1::text,7340032,'test',now()-interval '3 days',now()-interval '2 days','objects',3145728)`,
      [fragmentUpload],
    );
    const deleted: string[] = [];
    const remove = t.mock.method(
      storage,
      'remove',
      async (_bucket: string, path: string) => {
        if (path.endsWith('/2')) throw new Error('Transient deletion failure');
        deleted.push(path);
        return {};
      },
    );
    try {
      assert.equal((await cleanupExpiredUploads()).pending, 1);
      const [partial] = await query<{ status: string; cleanup_part: number }>(
        'SELECT status,cleanup_part FROM upload_sessions WHERE id=$1',
        [fragmentUpload],
      );
      assert.equal(partial?.status, 'uploading');
      assert.equal(partial.cleanup_part, 1);
      remove.mock.mockImplementation(async (_bucket: string, path: string) => {
        deleted.push(path);
        return {};
      });
      assert.equal((await cleanupExpiredUploads()).pending, 0);
      const [done] = await query<{ status: string; cleanup_part: number }>(
        'SELECT status,cleanup_part FROM upload_sessions WHERE id=$1',
        [fragmentUpload],
      );
      assert.equal(done?.status, 'expired');
      assert.equal(done.cleanup_part, 3);
      assert.deepEqual(
        deleted,
        [1, 2, 3].map((n) => fragmentUpload + '/parts/' + n),
      );
    } finally {
      remove.mock.restore();
    }
  } finally {
    abort.mock.restore();
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      [...ids, fragmentUpload],
    ]);
    await redis.del(counter);
    await closeRuntime();
    await pool.end();
  }
});

test('storage maintenance authenticates before changing CORS and accepts only the configured administrator origin', async (t) => {
  await connectRuntime();
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = randomUUID() + randomUUID();
  const counter = key('rate:maintenance:storage');
  const calls: string[] = [];
  const configure = t.mock.method(
    storage,
    'configureUploadCors',
    async (origin: string) => {
      calls.push(origin);
    },
  );
  try {
    await redis.del(counter);
    const app = createApp();
    const target = '/internal/maintenance/storage/cors';
    assert.equal((await app.request(target, { method: 'POST' })).status, 403);
    assert.deepEqual(calls, []);
    const headers = { authorization: 'Bearer ' + process.env.CRON_SECRET };
    assert.equal(
      (
        await app.request(target, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            origin: 'https://attacker.invalid',
            bucket: 'other',
          }),
        })
      ).status,
      200,
    );
    assert.deepEqual(calls, [process.env.ADMIN_ORIGIN]);
    assert.equal(
      (await app.request(target, { method: 'POST', headers })).status,
      429,
    );
  } finally {
    configure.mock.restore();
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
    await redis.del(counter);
    await closeRuntime();
    // The preceding test closes the shared pg pool; this handler performs no database work.
  }
});

test('storage diagnostics require maintenance authentication and a bounded rate', async (t) => {
  await connectRuntime();
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = randomUUID() + randomUUID();
  const counter = key('rate:maintenance:storage:status');
  const status = {
    list: { ok: true, code: 'OK' },
    listed: true,
    head: { ok: true, code: 'OK' },
    cors: { ok: false, code: 'NoSuchCORSConfiguration' },
  };
  const value = {
    originals: status,
    assets: status,
    media: status,
    uploadOriginsMatch: true,
  };
  const inspect = t.mock.method(storage, 'inspect', async () => value);
  try {
    await redis.del(counter);
    const app = createApp();
    const target = '/internal/maintenance/storage/status';
    assert.equal((await app.request(target)).status, 403);
    assert.equal(inspect.mock.callCount(), 0);
    const headers = { authorization: 'Bearer ' + process.env.CRON_SECRET };
    const response = await app.request(
      target + '?bucket=attacker&url=http://attacker.invalid',
      { headers },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), value);
    assert.deepEqual(inspect.mock.calls[0]?.arguments, []);
    assert.equal((await app.request(target, { headers })).status, 429);
    assert.equal(inspect.mock.callCount(), 1);
  } finally {
    inspect.mock.restore();
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
    await redis.del(counter);
    await closeRuntime();
  }
});

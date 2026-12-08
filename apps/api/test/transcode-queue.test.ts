import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import {
  connectRuntime,
  closeRuntime,
  env,
  redis,
  transcodes,
} from '@shortvideo/runtime';
import type { TranscodeQueueSnapshot } from '@shortvideo/contracts';
import { createApp } from '../src/app';
import {
  initializeAuth,
  login,
  logout,
  hashPassword,
} from '../src/services/auth';
import { readTranscodeQueue } from '../src/services/transcode-queue';

test('live queue uses FIFO deliveries and durable tasks, rejects unauthorized access, and survives missing dispatch data', async () => {
  await connectRuntime();
  await initializeAuth();
  const drama = randomUUID();
  const operator = randomUUID();
  const password = randomUUID();
  const fixtures = [
    { status: 'queued', attempts: 0 },
    { status: 'queued', attempts: 1 },
    { status: 'pending', attempts: 0 },
    { status: 'running', attempts: 1 },
    { status: 'running', attempts: 1 },
    { status: 'failed', attempts: 3 },
    { status: 'succeeded', attempts: 1 },
    { status: 'pending', attempts: 0 },
  ].map((item, index) => ({
    ...item,
    id: randomUUID(),
    episode: randomUUID(),
    asset: randomUUID(),
    upload: randomUUID(),
    version: randomUUID(),
    no: index + 1,
  }));
  const [
    first,
    second,
    pending,
    running,
    expired,
    failed,
    completed,
    unlinked,
  ] = fixtures;
  assert.ok(
    first &&
      second &&
      pending &&
      running &&
      expired &&
      failed &&
      completed &&
      unlinked,
  );
  const accounts: string[] = [];
  const app = createApp();
  const request = (token?: string, search = '') =>
    app.request('/admin/api/v1/jobs/queue' + search, {
      headers: { cookie: token ? 'yk_admin=' + token : '' },
    });
  try {
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO dramas(id,title) VALUES($1,'queue fixture')",
        [drama],
      );
      for (const item of fixtures) {
        await db.query(
          'INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,$3,$4)',
          [item.episode, drama, item.no, 'queue episode ' + item.no],
        );
        await db.query(
          `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,episode_id)
          VALUES($1::uuid,'video','private-bucket',$1::text,1,'queue-test',now()+interval '1 hour',$2)`,
          [item.upload, item.id === unlinked.id ? null : item.episode],
        );
        await db.query(
          'INSERT INTO media_assets(id,upload_session_id) VALUES($1,$2)',
          [item.asset, item.upload],
        );
        await db.query(
          "INSERT INTO media_versions(id,media_asset_id,version_no,template_version) VALUES($1,$2,1,'queue-test')",
          [item.version, item.asset],
        );
        await db.query(
          `INSERT INTO transcode_jobs(id,media_version_id,status,attempts,attempt_token,locked_until,progress)
          VALUES($1,$2,$3,$4,$5,CASE WHEN $3='running' THEN now()+$6::int*interval '1 second' ELSE NULL END,$7)`,
          [
            item.id,
            item.version,
            item.status,
            item.attempts,
            item.status === 'running' ? randomUUID() : null,
            item.id === expired.id ? -60 : 60,
            item.status === 'running'
              ? 25
              : item.status === 'succeeded'
                ? 100
                : 0,
          ],
        );
      }
      await db.query(
        'INSERT INTO admin_users(id,username,password_hash) VALUES($1,$2,$3)',
        [operator, 'queue-' + operator, await hashPassword(password)],
      );
      await db.query(
        "INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,'commerce:write')",
        [operator],
      );
    });
    assert.equal((await request()).status, 401);
    const account = await login(
      env.ADMIN_USERNAME,
      env.ADMIN_PASSWORD,
      'queue-test',
    );
    accounts.push(account.token);
    const restricted = await login(
      'queue-' + operator,
      password,
      'queue-test-operator',
    );
    accounts.push(restricted.token);
    assert.equal((await request(restricted.token)).status, 403);
    assert.equal((await request(account.token, '?limit=101')).status, 400);
    assert.equal((await request(account.token, '?cursor=invalid')).status, 400);

    // Deliberately enqueue out of episode order, with a stale previous attempt.
    for (const delivery of [
      second.id + '-0',
      second.id + '-1',
      first.id + '-0',
    ])
      await transcodes.add(
        'transcode',
        { schemaVersion: 1, taskId: delivery.slice(0, 36) },
        { jobId: delivery },
      );
    const response = await request(account.token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const snapshot = (await response.json()) as TranscodeQueueSnapshot;
    const own = snapshot.items.filter((item) => item.dramaId === drama);
    assert.equal(snapshot.dispatch, 'available');
    assert.equal(
      snapshot.items.find((item) => item.id === unlinked.id)?.episodeId,
      null,
    );
    assert.equal(
      snapshot.items.find((item) => item.id === unlinked.id)?.dramaId,
      null,
    );
    assert.equal(own.find((item) => item.id === second.id)?.queuePosition, 2);
    assert.equal(own.find((item) => item.id === first.id)?.queuePosition, 3);
    assert.equal(
      own.find((item) => item.id === pending.id)?.queuePosition,
      null,
    );
    assert.equal(
      own.find((item) => item.id === expired.id)?.leaseExpired,
      true,
    );
    assert.equal(
      own.find((item) => item.id === running.id)?.leaseExpired,
      false,
    );
    assert.ok(
      own.findIndex((item) => item.id === second.id) <
        own.findIndex((item) => item.id === first.id),
    );
    assert.ok(!JSON.stringify(snapshot).includes('private-bucket'));
    assert.ok(!JSON.stringify(snapshot).includes('object_key'));

    const page = await readTranscodeQueue({ view: 'active', limit: 1 });
    assert.equal(page.items.length, 1);
    assert.equal(page.nextCursor, page.items[0]?.id);
    assert.ok(page.nextCursor);
    const next = await readTranscodeQueue({
      view: 'active',
      limit: 1,
      cursor: page.nextCursor,
    });
    assert.notEqual(next.items[0]?.id, page.items[0]?.id);
    const reset = await readTranscodeQueue({
      view: 'active',
      limit: 1,
      cursor: randomUUID(),
    });
    assert.equal(reset.cursorReset, true);
    assert.equal(reset.items[0]?.id, page.items[0]?.id);

    await query(
      "UPDATE transcode_jobs SET status='succeeded',locked_until=NULL,progress=100 WHERE id=$1",
      [running.id],
    );
    const updated = await readTranscodeQueue({ view: 'active', limit: 100 });
    assert.equal(updated.counts.running, snapshot.counts.running - 1);
    assert.ok(!updated.items.some((item) => item.id === running.id));
    const success = await readTranscodeQueue({ view: 'completed', limit: 100 });
    assert.ok(success.items.some((item) => item.id === running.id));
    assert.ok(success.items.some((item) => item.id === completed.id));
    assert.ok(
      (await readTranscodeQueue({ view: 'failed', limit: 100 })).items.some(
        (item) => item.id === failed.id,
      ),
    );
    await transcodes.pause();
    const paused = await readTranscodeQueue({ view: 'active', limit: 100 });
    assert.equal(paused.dispatch, 'paused');
    assert.ok(paused.items.every((item) => item.queuePosition === null));
    await transcodes.resume();
    redis.disconnect();
    try {
      const fallback = await readTranscodeQueue({ view: 'active', limit: 100 });
      assert.equal(fallback.dispatch, 'unavailable');
      assert.ok(fallback.items.some((item) => item.id === pending.id));
      assert.ok(fallback.items.every((item) => item.queuePosition === null));
    } finally {
      await redis.connect();
    }
  } finally {
    for (const token of accounts) await logout(token);
    await transcodes.obliterate({ force: true }); // run.mjs gives this test its own queue prefix.
    await transaction(async (db) => {
      const ids = fixtures.map((item) => item.id);
      await db.query('DELETE FROM transcode_jobs WHERE id=ANY($1::uuid[])', [
        ids,
      ]);
      await db.query('DELETE FROM media_versions WHERE id=ANY($1::uuid[])', [
        fixtures.map((item) => item.version),
      ]);
      await db.query('DELETE FROM media_assets WHERE id=ANY($1::uuid[])', [
        fixtures.map((item) => item.asset),
      ]);
      await db.query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
        fixtures.map((item) => item.upload),
      ]);
      await db.query('DELETE FROM episodes WHERE drama_id=$1', [drama]);
      await db.query('DELETE FROM dramas WHERE id=$1', [drama]);
      await db.query(
        'DELETE FROM admin_user_permissions WHERE admin_user_id=$1',
        [operator],
      );
      await db.query('DELETE FROM admin_users WHERE id=$1', [operator]);
    });
    await closeRuntime();
    await pool.end();
  }
});

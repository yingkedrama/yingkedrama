import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import { permissions } from '@shortvideo/contracts';
import type { Actor } from '@shortvideo/contracts';
import { publishRelease } from '../src/services/app-releases';
import {
  dispatchReleaseNotifications,
  retryReleaseNotification,
} from '../src/services/app-release-notifications';
import {
  enqueueReleaseNotification,
  claimReleaseNotification,
  settleReleaseNotification,
  latestReleaseNotification,
} from '../src/repositories/app-release-notifications';
import { findRelease } from '../src/repositories/app-releases';
const actor: Actor = {
  id: 'system_admin',
  username: 'test',
  role: 'system_admin',
  permissions: [...permissions],
};
test('publication has durable, bounded, leased notification recovery without duplicate broadcasts', async (t) => {
  const fields = [
    'GETUI_APP_ID',
    'GETUI_APP_KEY',
    'GETUI_MASTER_SECRET',
    'APP_ANDROID_CERT_SHA256',
  ];
  const old = new Map(fields.map((key) => [key, process.env[key]])),
    originalFetch = globalThis.fetch;
  const ids: string[] = [],
    cert = 'a'.repeat(64),
    packageName = 'com.test.notifications.x' + randomUUID().replaceAll('-', '');
  delete process.env.GETUI_APP_ID;
  delete process.env.GETUI_APP_KEY;
  delete process.env.GETUI_MASTER_SECRET;
  process.env.APP_ANDROID_CERT_SHA256 = cert;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await query('DELETE FROM app_releases WHERE id=ANY($1::uuid[])', [ids]);
    await query(
      "DELETE FROM admin_audit_logs WHERE resource_type='app-release' AND resource_id=ANY($1::text[])",
      [ids],
    );
    await pool.end();
  });
  async function ready(code: number) {
    const id = randomUUID();
    ids.push(id);
    await query(
      `INSERT INTO app_releases(id,package_name,version_code,version_name,size_bytes,sha256,
      certificate_sha256,min_sdk,bucket,object_key,status) VALUES($1,$2,$3,$4,100,$5,$5,23,'test',$6,'ready')`,
      [id, packageName, code, '0.1.' + code, cert, 'test/' + id],
    );
    return id;
  }
  const id = await ready(123);
  await assert.rejects(
    query(
      `INSERT INTO app_release_notifications(release_id,release_revision,lease_token)
    VALUES($1,100,$2)`,
      [id, randomUUID()],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    publishRelease({ ...actor, role: 'operator' }, randomUUID(), id, {
      rowVersion: '1',
      status: 'published',
      notes: 'test',
      minSupportedVersionCode: 1,
    }),
    { status: 403 },
  );
  await assert.rejects(
    publishRelease(actor, randomUUID(), id, {
      rowVersion: '2',
      status: 'published',
      notes: 'test',
      minSupportedVersionCode: 1,
    }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.equal(await latestReleaseNotification(id), null);
  const initial = await publishRelease(actor, randomUUID(), id, {
    rowVersion: '1',
    status: 'published',
    notes: '发布测试',
    minSupportedVersionCode: 1,
  });
  assert.equal(initial.notification?.status, 'pending');
  let count = 0;
  const countJobs = async () =>
    Number(
      (
        await query<{ count: string }>(
          'SELECT count(*) FROM app_release_notifications WHERE release_id=$1',
          [id],
        )
      )[0]?.count,
    );
  assert.equal(await countJobs(), 1);
  const saved = await publishRelease(actor, randomUUID(), id, {
    rowVersion: initial.rowVersion,
    status: 'published',
    notes: '仅修改说明',
    minSupportedVersionCode: 1,
  });
  assert.equal(await countJobs(), 1);
  await assert.rejects(
    retryReleaseNotification(actor, randomUUID(), id, saved.rowVersion),
    { code: 'UPDATE_PUSH_NOT_CONFIGURED' },
  );
  process.env.GETUI_APP_ID = 'test_getui_application';
  process.env.GETUI_APP_KEY = 'test_getui_app_key';
  process.env.GETUI_MASTER_SECRET = 'test_getui_master_secret';
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/auth'))
      return Response.json({
        code: 0,
        data: { token: 'test_token', expire_time: Date.now() + 3600000 },
      });
    assert.equal(
      String(url),
      'https://restapi.getui.com/v2/test_getui_application/push/all',
    );
    assert.equal(options?.method, 'POST');
    count++;
    return Response.json({ code: 0, data: { taskid: 'RASA_test_123' } });
  };
  await assert.rejects(
    retryReleaseNotification(
      { ...actor, role: 'operator' },
      randomUUID(),
      id,
      saved.rowVersion,
    ),
    { status: 403 },
  );
  await assert.rejects(retryReleaseNotification(actor, randomUUID(), id, '1'), {
    code: 'VERSION_CONFLICT',
  });
  await Promise.all([
    retryReleaseNotification(actor, randomUUID(), id, saved.rowVersion),
    retryReleaseNotification(actor, randomUUID(), id, saved.rowVersion),
  ]);
  assert.equal(count, 1);
  assert.equal((await latestReleaseNotification(id))?.status, 'sent');
  await retryReleaseNotification(actor, randomUUID(), id, saved.rowVersion);
  assert.equal(count, 1);
  assert.equal(await countJobs(), 1);
  // Increasing the minimum creates a distinct policy notification; failure never rolls back publication.
  globalThis.fetch = async () => {
    count++;
    throw new Error('provider unavailable');
  };
  const policy = await publishRelease(actor, randomUUID(), id, {
    rowVersion: saved.rowVersion,
    status: 'published',
    notes: '必须更新',
    minSupportedVersionCode: 120,
  });
  assert.equal(policy.status, 'published');
  assert.equal(policy.notification?.status, 'failed');
  assert.equal(await countJobs(), 2);
  const attempts = policy.notification?.attempts;
  await dispatchReleaseNotifications(id);
  assert.equal((await latestReleaseNotification(id))?.attempts, attempts);
  // A notification claim can only be settled by its current lease owner.
  await query(
    "UPDATE app_release_notifications SET next_attempt_at=now() WHERE release_id=$1 AND status='failed'",
    [id],
  );
  const firstToken = randomUUID(),
    secondToken = randomUUID();
  const claims = await Promise.all([
    claimReleaseNotification(firstToken, id),
    claimReleaseNotification(secondToken, id),
  ]);
  const job = claims[0] ?? claims[1];
  assert.ok(job);
  assert.equal(claims.filter(Boolean).length, 1);
  const owner = claims[0] ? firstToken : secondToken;
  await settleReleaseNotification(job.id, randomUUID(), 'sent', 'wrong', null);
  assert.equal((await latestReleaseNotification(id))?.status, 'sending');
  await query(
    "UPDATE app_release_notifications SET lease_until=now()-interval '1 second' WHERE id=$1",
    [job.id],
  );
  const recoveredToken = randomUUID(),
    recovered = await claimReleaseNotification(recoveredToken, id);
  assert.equal(recovered?.id, job.id);
  await settleReleaseNotification(job.id, owner, 'sent', 'stale', null);
  assert.equal((await latestReleaseNotification(id))?.status, 'sending');
  await settleReleaseNotification(
    job.id,
    recoveredToken,
    'failed',
    null,
    'delivery_failed',
  );
  // New publication invalidates the earlier release and pending jobs are suppressed.
  delete process.env.GETUI_APP_ID;
  const newerId = await ready(124);
  await publishRelease(actor, randomUUID(), newerId, {
    rowVersion: '1',
    status: 'published',
    notes: '新版本',
    minSupportedVersionCode: 1,
  });
  process.env.GETUI_APP_ID = 'test_getui_application';
  const before = count;
  await query(
    "UPDATE app_release_notifications SET next_attempt_at=now() WHERE release_id=$1 AND status='failed'",
    [id],
  );
  await dispatchReleaseNotifications(id);
  assert.equal(count, before);
  assert.equal((await latestReleaseNotification(id))?.status, 'skipped');
  await assert.rejects(
    retryReleaseNotification(actor, randomUUID(), id, policy.rowVersion),
    { code: 'VERSION_CONFLICT' },
  );
  // Enqueue rolls back together with the transaction.
  await assert.rejects(
    transaction(async (db) => {
      await enqueueReleaseNotification(db, newerId, '500');
      throw new Error('rollback');
    }),
  );
  assert.equal(
    (
      await query(
        'SELECT id FROM app_release_notifications WHERE release_id=$1 AND release_revision=500',
        [newerId],
      )
    ).length,
    0,
  );
  await query(
    "UPDATE app_release_notifications SET attempts=8,status='failed' WHERE release_id=$1",
    [newerId],
  );
  await assert.rejects(
    retryReleaseNotification(actor, randomUUID(), newerId, '2'),
    { code: 'UPDATE_PUSH_EXHAUSTED' },
  );
  await query(
    "UPDATE app_release_notifications SET created_at=now()-interval '4 days' WHERE release_id=$1",
    [newerId],
  );
  await dispatchReleaseNotifications(newerId);
  assert.equal((await latestReleaseNotification(newerId))?.status, 'skipped');
  assert.equal((await latestReleaseNotification(newerId))?.error, 'expired');
});

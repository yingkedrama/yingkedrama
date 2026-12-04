import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import {
  env,
  storage,
  closeRuntime,
  connectRuntime,
} from '@shortvideo/runtime';
import { permissions } from '@shortvideo/contracts';
import type { Actor } from '@shortvideo/contracts';
import { signedApk } from './helpers/apk-fixture';
import {
  createRelease,
  releaseUploadTarget,
  completeRelease,
  publishRelease,
  checkUpdate,
  authorizeReleaseDownload,
  cancelRelease,
} from '../src/services/app-releases';
import { listReleases, findRelease } from '../src/repositories/app-releases';
import { initializeAuth, login } from '../src/services/auth';
import {
  uploadRelayUrl,
  authorizeUploadRelay,
} from '../src/services/upload-relay';
import { cleanupAppReleases } from '../src/services/app-release-cleanup';
import { createApp } from '../src/app';

test('release publication verifies immutable APKs, permissions, anti downgrade and revocable private downloads', async (t) => {
  const requireLatest = process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST;
  delete process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST;
  t.after(() => {
    if (requireLatest === undefined)
      delete process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST;
    else process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST = requireLatest;
  });
  const actor: Actor = {
    id: 'system_admin',
    username: env.ADMIN_USERNAME,
    role: 'system_admin',
    permissions: [...permissions],
  };
  const fields = [
    'APP_ANDROID_CERT_SHA256',
    'MEDIA_PUBLIC_BASE_URL',
    'UPLOAD_RELAY_PUBLIC_BASE_URL',
  ];
  const previous = new Map(fields.map((f) => [f, process.env[f]]));
  const ids: string[] = [];
  const objects: { bucket: string; key: string }[] = [];
  const fixture = signedApk(102),
    input = {
      versionName: '0.1.2',
      versionCode: 102,
      sizeBytes: fixture.bytes.length,
      sha256: createHash('sha256').update(fixture.bytes).digest('hex'),
      notes: '更新测试',
    };
  try {
    await connectRuntime();
    process.env.APP_ANDROID_CERT_SHA256 = fixture.certificate;
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://gateway.example.test';
    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = 'https://gateway.example.test';
    const app = createApp();
    assert.equal((await app.request('/admin/api/v1/app-releases')).status, 401);
    await assert.rejects(
      createRelease(
        { ...actor, role: 'operator' },
        randomUUID(),
        randomUUID(),
        input,
      ),
      { status: 403 },
    );
    const key = randomUUID(),
      ticket = await createRelease(actor, randomUUID(), key, input);
    ids.push(ticket.id);
    assert.deepEqual(
      await createRelease(actor, randomUUID(), key, input),
      ticket,
    );
    await assert.rejects(
      publishRelease(actor, randomUUID(), ticket.id, {
        rowVersion: '1',
        status: 'published',
        minSupportedVersionCode: 1,
        notes: 'test',
      }),
      { code: 'APK_NOT_READY' },
    );
    const target = await releaseUploadTarget(actor, ticket.id, 1);
    assert.equal(target.sizeBytes, input.sizeBytes);
    const part = `app-releases/${ticket.id}/parts/1`;
    objects.push({ bucket: env.S3_BUCKET_ORIGINALS, key: part });
    await storage.put(
      env.S3_BUCKET_ORIGINALS,
      part,
      fixture.bytes,
      'application/octet-stream',
    );
    await initializeAuth();
    const auth = await login(
      env.ADMIN_USERNAME,
      env.ADMIN_PASSWORD,
      'app-release-' + randomUUID(),
    );
    const relay = await uploadRelayUrl(auth.token, ticket.id, 1, 'app');
    assert.ok(relay);
    assert.doesNotMatch(relay, /X-Amz|bucket|parts/);
    const token = relay.split('/').at(-1) ?? '';
    await assert.rejects(
      authorizeUploadRelay(
        token,
        String(input.sizeBytes),
        'https://evil.example',
      ),
      { status: 403 },
    );
    await assert.rejects(
      authorizeUploadRelay(
        token,
        String(input.sizeBytes + 1),
        env.ADMIN_ORIGIN,
      ),
      { status: 400 },
    );
    assert.equal(
      (
        await authorizeUploadRelay(
          token,
          String(input.sizeBytes),
          env.ADMIN_ORIGIN,
        )
      ).sizeBytes,
      input.sizeBytes,
    );
    // A claimed old process cannot keep writing after the verification lease has changed.
    const claim = randomUUID();
    await query(
      "UPDATE app_releases SET status='verifying',verification_token=$2,verification_until=now()+interval '2 minutes' WHERE id=$1",
      [ticket.id, claim],
    );
    await assert.rejects(completeRelease(actor, randomUUID(), ticket.id), {
      code: 'VERIFY_IN_PROGRESS',
    });
    await query(
      "UPDATE app_releases SET verification_until=now()-interval '1 second' WHERE id=$1",
      [ticket.id],
    );
    const ready = await completeRelease(actor, randomUUID(), ticket.id);
    assert.equal(ready.status, 'ready');
    assert.equal(ready.certificateSha256, fixture.certificate);
    const stored = await findRelease(ticket.id);
    assert.ok(stored?.objectKey);
    objects.push({ bucket: stored.bucket, key: stored.objectKey });
    assert.deepEqual(
      await completeRelease(actor, randomUUID(), ticket.id),
      ready,
    );
    await assert.rejects(
      authorizeUploadRelay(token, String(input.sizeBytes), env.ADMIN_ORIGIN),
      { status: 409 },
    );
    await assert.rejects(
      query('UPDATE app_releases SET sha256=$2 WHERE id=$1', [
        ticket.id,
        '0'.repeat(64),
      ]),
      { code: '23514' },
    );
    await assert.rejects(
      query("UPDATE app_releases SET status='cancelled' WHERE id=$1", [
        ticket.id,
      ]),
      { code: '23514' },
    );
    const published = await publishRelease(actor, randomUUID(), ticket.id, {
      rowVersion: ready.rowVersion,
      status: 'published',
      minSupportedVersionCode: 101,
      notes: '强制更新',
    });
    assert.equal(published.minSupportedVersionCode, 101);
    assert.equal((await checkUpdate(102, 36)).update, null);
    assert.equal((await checkUpdate(100, 22)).update, null);
    const compatible = (await checkUpdate(101, 36)).update,
      required = (await checkUpdate(100, 36)).update;
    assert.ok(compatible);
    assert.equal(compatible.required, false);
    assert.equal(required?.required, true);
    process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST = 'true';
    assert.equal((await checkUpdate(101, 36)).update?.required, true);
    assert.equal((await checkUpdate(102, 36)).update, null);
    delete process.env.UPDATE_DIRECT_ANDROID_REQUIRE_LATEST;
    assert.doesNotMatch(compatible.downloadUrl, /X-Amz|originals|\.apk|bucket/);
    const path = new URL(compatible.downloadUrl).pathname;
    assert.equal(
      (await authorizeReleaseDownload(path)).resource,
      `apk:v1:${ticket.id}:${input.sha256}`,
    );
    assert.equal(
      (await authorizeReleaseDownload(path)).mimeType,
      'application/vnd.android.package-archive',
    );
    await assert.rejects(
      authorizeReleaseDownload(path + '?url=https://evil.example'),
      { status: 403 },
    );
    await assert.rejects(
      authorizeReleaseDownload(path.replace(ticket.id, randomUUID())),
      { status: 403 },
    );
    const check = await app.request(
      '/api/v1/app-updates/check?versionCode=101&sdk=36&channel=direct_android',
    );
    assert.equal(check.status, 200);
    assert.equal(
      (
        await app.request(
          '/api/v1/app-updates/check?versionCode=101&sdk=36&channel=google_play',
        )
      ).status,
      400,
    );
    await assert.rejects(
      publishRelease(actor, randomUUID(), ticket.id, {
        rowVersion: ready.rowVersion,
        status: 'revoked',
        minSupportedVersionCode: 1,
        notes: 'stale',
      }),
      { code: 'VERSION_CONFLICT' },
    );
    await publishRelease(actor, randomUUID(), ticket.id, {
      rowVersion: published.rowVersion,
      status: 'revoked',
      minSupportedVersionCode: 1,
      notes: '停止分发',
    });
    await assert.rejects(authorizeReleaseDownload(path), { status: 403 });
    assert.equal((await checkUpdate(100, 36)).update, null);
    const old = signedApk(101);
    process.env.APP_ANDROID_CERT_SHA256 = old.certificate;
    const oldTicket = await createRelease(actor, randomUUID(), randomUUID(), {
      ...input,
      versionCode: 101,
      sizeBytes: old.bytes.length,
      sha256: createHash('sha256').update(old.bytes).digest('hex'),
    });
    ids.push(oldTicket.id);
    const oldPart = `app-releases/${oldTicket.id}/parts/1`;
    objects.push({ bucket: env.S3_BUCKET_ORIGINALS, key: oldPart });
    await storage.put(
      env.S3_BUCKET_ORIGINALS,
      oldPart,
      old.bytes,
      'application/octet-stream',
    );
    const oldReady = await completeRelease(actor, randomUUID(), oldTicket.id);
    const oldStored = await findRelease(oldTicket.id);
    if (oldStored?.objectKey)
      objects.push({ bucket: oldStored.bucket, key: oldStored.objectKey });
    await assert.rejects(
      publishRelease(actor, randomUUID(), oldTicket.id, {
        rowVersion: oldReady.rowVersion,
        status: 'published',
        minSupportedVersionCode: 1,
        notes: 'downgrade',
      }),
      { code: 'VERSION_DOWNGRADE' },
    );
    const invalid = await createRelease(actor, randomUUID(), randomUUID(), {
      ...input,
      versionCode: 103,
      sha256: '0'.repeat(64),
    });
    ids.push(invalid.id);
    const badPart = `app-releases/${invalid.id}/parts/1`;
    objects.push({ bucket: env.S3_BUCKET_ORIGINALS, key: badPart });
    await storage.put(
      env.S3_BUCKET_ORIGINALS,
      badPart,
      fixture.bytes,
      'application/octet-stream',
    );
    await assert.rejects(completeRelease(actor, randomUUID(), invalid.id), {
      code: 'APK_MISMATCH',
    });
    await cancelRelease(actor, randomUUID(), invalid.id, '1');
    assert.equal(
      (await listReleases()).find((r) => r.id === invalid.id)?.status,
      'cancelled',
    );
    await query(
      "UPDATE app_releases SET expires_at=now()-interval '6 minutes' WHERE id=$1",
      [invalid.id],
    );
    const retry = await createRelease(actor, randomUUID(), randomUUID(), {
      ...input,
      versionCode: 103,
      sha256: '0'.repeat(64),
    });
    ids.push(retry.id);
    assert.notEqual(retry.id, invalid.id);
    await cancelRelease(actor, randomUUID(), retry.id, '1');
    await cleanupAppReleases();
    assert.equal(
      (
        await query<{ cleaned: boolean }>(
          'SELECT parts_cleaned_at IS NOT NULL AS cleaned FROM app_releases WHERE id=$1',
          [invalid.id],
        )
      )[0]?.cleaned,
      true,
    );
  } finally {
    for (const item of objects)
      await storage.remove(item.bucket, item.key).catch(() => {});
    await query('DELETE FROM app_releases WHERE id=ANY($1::uuid[])', [ids]);
    await query(
      "DELETE FROM admin_audit_logs WHERE resource_type='app-release' AND resource_id=ANY($1::text[])",
      [ids],
    );
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await closeRuntime();
    await pool.end();
  }
});

test('store update is channel scoped and only requires a confirmed higher version', async (t) => {
  const { checkStoreUpdate } = await import('../src/services/app-releases');
  const before = {
    UPDATE_APP_STORE_VERSION_CODE: process.env.UPDATE_APP_STORE_VERSION_CODE,
    UPDATE_APP_STORE_ID: process.env.UPDATE_APP_STORE_ID,
    UPDATE_GOOGLE_PLAY_VERSION_CODE:
      process.env.UPDATE_GOOGLE_PLAY_VERSION_CODE,
    APP_ANDROID_PACKAGE_NAME: process.env.APP_ANDROID_PACKAGE_NAME,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  process.env.UPDATE_APP_STORE_VERSION_CODE = '120';
  process.env.UPDATE_APP_STORE_ID = '123456789';
  process.env.APP_ANDROID_PACKAGE_NAME = 'com.example.hulahool';
  delete process.env.UPDATE_GOOGLE_PLAY_VERSION_CODE;
  assert.deepEqual(checkStoreUpdate('app_store', 119), {
    update: {
      versionCode: 120,
      required: true,
      url: 'https://apps.apple.com/app/id123456789',
    },
  });
  assert.deepEqual(checkStoreUpdate('app_store', 120), { update: null });
  assert.deepEqual(checkStoreUpdate('google_play', 119), { update: null });
  process.env.UPDATE_GOOGLE_PLAY_VERSION_CODE = '121';
  assert.equal(checkStoreUpdate('google_play', 120).update?.required, true);
  process.env.UPDATE_APP_STORE_ID = 'https://invalid.example';
  assert.deepEqual(checkStoreUpdate('app_store', 119), { update: null });
});

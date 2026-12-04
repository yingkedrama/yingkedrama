import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, query } from '@shortvideo/database';
import {
  closeRuntime,
  connectRuntime,
  env,
  storage,
} from '@shortvideo/runtime';
import type { UploadTicket } from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth, login, logout } from '../src/services/auth';
import { revokeFileGrant } from '../src/services/upload-file-grants';

test('one upload grant streams numbered parts and is revoked by completion, account changes and logout', async (t) => {
  await connectRuntime();
  await initializeAuth();
  const settings = {
    UPLOAD_RELAY_PUBLIC_BASE_URL: 'https://gateway.example.test',
    UPLOAD_RELAY_CHUNK_BYTES: '3145728',
    UPLOAD_RELAY_FILE_GRANT_ENABLED: 'true',
    GATEWAY_AUTH_SECRET: 'test-' + 'x'.repeat(64),
    GATEWAY_AUTH_SECRET_FILE: undefined,
  };
  const previous = Object.keys(settings).map(
    (k) => [k, process.env[k]] as const,
  );
  for (const [k, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[k];
    else process.env[k] = value;
  }
  const app = createApp();
  const creator = randomUUID();
  const drama = randomUUID();
  const episode = randomUUID();
  const uploaded = new Set<string>();
  const objects = new Set<string>();
  const sessions: string[] = [];
  let operator: string | undefined;

  type Login = Awaited<ReturnType<typeof login>>;
  const post = (
    path: string,
    account: Login,
    body: unknown,
    idempotency = randomUUID(),
    method = 'POST',
  ) =>
    app.request('/admin/api/v1' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `yk_admin=${account.token}`,
        Origin: env.ADMIN_ORIGIN,
        'x-csrf-token': account.session.csrfToken,
        'idempotency-key': idempotency,
      },
      body: JSON.stringify(body),
    });
  const open = async (account: Login, key: ReturnType<typeof randomUUID>) => {
    const res = await post(
      '/uploads?fileGrant=1',
      account,
      {
        kind: 'video',
        name: 'sample.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 3145731,
        episodeId: episode,
      },
      key,
    );
    assert.equal(res.status, 201);
    const ticket = (await res.json()) as UploadTicket;
    uploaded.add(ticket.id);
    assert.ok(ticket.fileGrant);
    assert.equal(ticket.partCount, 2);
    return { id: ticket.id, grant: ticket.fileGrant.url };
  };
  const requestPart = (
    grant: string,
    part: number,
    size: number,
    origin = env.ADMIN_ORIGIN,
    tail = '',
  ) => {
    const url = new URL(grant);
    return app.request('/internal/uploads/authorize', {
      headers: {
        'x-gateway-secret': settings.GATEWAY_AUTH_SECRET,
        'x-original-uri': url.pathname + url.search + '&part=' + part + tail,
        'x-upload-origin': origin,
        'x-upload-length': String(size),
      },
    });
  };

  try {
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true)",
      [creator],
    );
    await query(
      "INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES($1,'upload grant fixture',$2,now())",
      [drama, creator],
    );
    await query(
      "INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,1,'upload grant fixture')",
      [episode, drama],
    );
    const admin = await login(
      env.ADMIN_USERNAME,
      env.ADMIN_PASSWORD,
      randomUUID(),
    );
    sessions.push(admin.token);
    const username = 'grant-' + randomUUID();
    const password = randomUUID();
    const created = await post('/operators', admin, {
      username,
      password,
      permissions: ['media:upload'],
    });
    assert.equal(created.status, 201);
    operator = ((await created.json()) as { id: string }).id;
    const account = await login(username, password, randomUUID());
    sessions.push(account.token);

    const idempotency = randomUUID();
    const first = await open(account, idempotency);
    const active = await open(account, idempotency);
    assert.equal(active.id, first.id);
    assert.equal((await requestPart(first.grant, 1, 3145728)).status, 401);
    assert.equal((await requestPart(active.grant, 2, 3145728)).status, 403);
    assert.equal((await requestPart(active.grant, 3, 1)).status, 403);
    assert.equal(
      (await requestPart(active.grant, 2, 3, 'https://another.example')).status,
      403,
    );
    assert.equal(
      (await requestPart(active.grant, 2, 3, env.ADMIN_ORIGIN, '&x=other'))
        .status,
      403,
    );
    assert.equal(
      (await requestPart(active.grant.replace(active.id, randomUUID()), 2, 3))
        .status,
      401,
    );
    const noQuery = t.mock.method(pool, 'query', () => {
      throw new Error('Unexpected database query');
    });
    const noConnect = t.mock.method(pool, 'connect', () => {
      throw new Error('Unexpected database connection');
    });
    try {
      assert.equal((await requestPart(active.grant, 2, 3)).status, 204);
      assert.equal(noQuery.mock.callCount(), 0);
      assert.equal(noConnect.mock.callCount(), 0);
    } finally {
      noQuery.mock.restore();
      noConnect.mock.restore();
    }

    const parts = await Promise.all(
      [
        [1, 3145728],
        [2, 3],
      ].map(async ([partNumber, size]) => {
        assert.ok(partNumber && size);
        const auth = await requestPart(active.grant, partNumber, size);
        assert.equal(auth.status, 204);
        const target = auth.headers.get('x-upload-upstream');
        const contentType = auth.headers.get('x-upload-content-type');
        assert.ok(target && contentType);
        const object = `originals/${active.id}/source/parts/${partNumber}`;
        assert.ok(new URL(target).pathname.endsWith('/' + object));
        objects.add(object);
        const result = await fetch(target, {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: new Uint8Array(size),
        });
        assert.equal(result.status, 200);
        const etag = result.headers.get('etag');
        assert.ok(etag);
        return { partNumber, etag };
      }),
    );
    assert.equal(
      (await post(`/uploads/${active.id}/complete`, account, { parts })).status,
      200,
    );
    assert.equal((await requestPart(active.grant, 2, 3)).status, 401);

    const pending = await open(account, randomUUID());
    const system = await open(admin, randomUUID());
    assert.equal((await requestPart(pending.grant, 2, 3)).status, 204);
    assert.equal(
      (
        await post(
          '/operators/' + operator,
          admin,
          { rowVersion: '1', status: 'disabled', permissions: [] },
          randomUUID(),
          'PATCH',
        )
      ).status,
      200,
    );
    assert.equal((await requestPart(pending.grant, 2, 3)).status, 401);
    await logout(admin.token);
    assert.equal((await requestPart(system.grant, 2, 3)).status, 401);
  } finally {
    for (const token of sessions) await logout(token);
    const ids = [...uploaded];
    for (const id of ids) await revokeFileGrant(id);
    for (const object of objects)
      await storage.remove(env.S3_BUCKET_ORIGINALS, object);
    await query('UPDATE episodes SET pending_media_asset_id=NULL WHERE id=$1', [
      episode,
    ]);
    await query(
      'DELETE FROM transcode_jobs WHERE media_version_id IN (SELECT v.id FROM media_versions v JOIN media_assets m ON m.id=v.media_asset_id WHERE m.upload_session_id=ANY($1::uuid[]))',
      [ids],
    );
    await query(
      'DELETE FROM media_versions WHERE media_asset_id IN (SELECT id FROM media_assets WHERE upload_session_id=ANY($1::uuid[]))',
      [ids],
    );
    await query(
      'DELETE FROM media_assets WHERE upload_session_id=ANY($1::uuid[])',
      [ids],
    );
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [ids]);
    await query('DELETE FROM episodes WHERE id=$1', [episode]);
    await query('DELETE FROM dramas WHERE id=$1', [drama]);
    await query('DELETE FROM users WHERE id=$1', [creator]);
    if (operator) {
      await query(
        'DELETE FROM admin_audit_logs WHERE admin_user_id=$1 OR resource_id=$1::uuid::text',
        [operator],
      );
      await query('DELETE FROM admin_users WHERE id=$1', [operator]);
    }
    for (const [k, value] of previous) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    await closeRuntime();
    await pool.end();
  }
});

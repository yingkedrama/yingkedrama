import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { permissions } from '@shortvideo/contracts';
import { query, pool } from '@shortvideo/database';
import { ticket, renewBlobMultipart } from '../src/services/uploads';

test('large originals use multipart only when supported and retries keep the original transport', async (t) => {
  const actor = {
    id: 'system_admin',
    username: 'test',
    role: 'system_admin' as const,
    permissions: [...permissions],
  };
  // Run the real SDK against a local token issuer. No request may leave loopback.
  const issuer = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/signed-token') {
      res.writeHead(400).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        clientSigningToken: 'test-only',
        delegationToken: Buffer.from(body).toString('base64url') + '.fixture',
      }),
    );
  });
  issuer.listen(0, '127.0.0.1');
  await once(issuer, 'listening');
  t.after(() => {
    issuer.close();
  });
  const address = issuer.address();
  assert.ok(address && typeof address !== 'string');
  const settings = {
    DIRECT_VIDEO_UPLOAD: 'both',
    UPLOAD_BLOB_STORE_ID: 'store_fixture',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_fixture_localtest',
    VERCEL_BLOB_API_URL: 'http://127.0.0.1:' + address.port,
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous == null) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const user = randomUUID(),
    drama = randomUUID(),
    episode = randomUUID();
  const keys: string[] = [];
  const create = (
    sizeBytes: number,
    multipart: boolean,
    key = randomUUID(),
  ) => {
    keys.push(key);
    return ticket(
      actor,
      randomUUID(),
      key,
      {
        kind: 'video',
        mimeType: 'video/mp4',
        name: '02.mp4',
        sizeBytes,
        episodeId: episode,
      },
      true,
      true,
      multipart,
    );
  };
  try {
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true)",
      [user],
    );
    await query(
      "INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES($1,'blob upload test',$2,now())",
      [drama, user],
    );
    await query(
      "INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,2,'test')",
      [episode, drama],
    );
    const key = randomUUID();
    const large = await create(557_618_404, true, key);
    assert.equal(large.method, 'MULTIPART');
    assert.equal(large.chunkBytes, 10 * 1024 * 1024);
    assert.equal(large.partCount, 54);
    assert.ok(large.blobMultipart);
    const target = new URL(large.blobMultipart.url);
    assert.equal(target.pathname, '/mpu');
    assert.equal(
      target.searchParams.get('pathname'),
      'originals/' + large.id + '/source',
    );
    const renewed = await renewBlobMultipart(actor, large.id);
    assert.equal(
      new URL(renewed.url).searchParams.get('pathname'),
      target.searchParams.get('pathname'),
    );
    const resumed = await create(557_618_404, false, key);
    assert.equal(resumed.id, large.id);
    assert.ok(resumed.blobMultipart);
    assert.ok((await create(100_000_001, true)).blobMultipart);
    assert.equal((await create(100_000_000, true)).directFile, true);
    const legacy = await create(557_618_404, false);
    assert.equal(legacy.directFile, true);
    await assert.rejects(renewBlobMultipart(actor, legacy.id), {
      code: 'UPLOAD_FINISHED',
    });
  } finally {
    await query(
      "DELETE FROM idempotency_records WHERE actor=$1 AND scope='upload.create' AND key=ANY($2::uuid[])",
      [actor.id, keys],
    );
    await query('DELETE FROM upload_sessions WHERE episode_id=$1', [episode]);
    await query('DELETE FROM episodes WHERE id=$1', [episode]);
    await query('DELETE FROM dramas WHERE id=$1', [drama]);
    await query('DELETE FROM users WHERE id=$1', [user]);
    await pool.end();
  }
});

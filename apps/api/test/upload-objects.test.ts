import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import { env, connectRuntime, closeRuntime } from '@shortvideo/runtime';
import { permissions } from '@shortvideo/contracts';
import { ticket, relayTarget, complete } from '../src/services/uploads';

test('free relay persists independent object transport and idempotent bounded manifests without granting ready media', async () => {
  await connectRuntime();
  const user = randomUUID(),
    drama = randomUUID(),
    episode = randomUUID();
  const fields = ['UPLOAD_RELAY_PUBLIC_BASE_URL', 'UPLOAD_RELAY_CHUNK_BYTES'];
  const previous = new Map(fields.map((field) => [field, process.env[field]]));
  const actor = {
    id: 'system_admin',
    username: env.ADMIN_USERNAME,
    role: 'system_admin' as const,
    permissions: [...permissions],
  };
  let upload = '';
  try {
    process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = 'https://gateway.example.test';
    process.env.UPLOAD_RELAY_CHUNK_BYTES = '3145728';
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true)",
      [user],
    );
    await query(
      "INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES($1,'object upload test',$2,now())",
      [drama, user],
    );
    await query(
      "INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,1,'test')",
      [episode, drama],
    );
    const result = await ticket(actor, randomUUID(), randomUUID(), {
      kind: 'video',
      name: 'test.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 3145730,
      episodeId: episode,
    });
    upload = result.id;
    assert.equal(result.partCount, 2);
    const [row] = await query<{
      transport: string;
      multipart_upload_id: string | null;
    }>(
      'SELECT transport,multipart_upload_id FROM upload_sessions WHERE id=$1',
      [upload],
    );
    assert.equal(row?.transport, 'objects');
    assert.equal(row.multipart_upload_id, null);
    const target = await relayTarget(actor, upload, 2);
    assert.equal(target.sizeBytes, 2);
    assert.equal(new URL(target.url).origin, new URL(env.S3_ENDPOINT).origin);
    assert.ok(new URL(target.url).pathname.endsWith('/parts/2'));
    const etag = '"' + 'a'.repeat(32) + '"';
    await assert.rejects(
      complete(actor, randomUUID(), upload, randomUUID(), {
        parts: [{ partNumber: 1, etag }],
      }),
      { code: 'INCOMPLETE_UPLOAD' },
    );
    await assert.rejects(
      complete(actor, randomUUID(), upload, randomUUID(), {
        parts: [
          { partNumber: 1, etag },
          { partNumber: 2, etag: 'bad\r\nheader' },
        ],
      }),
    );
    const input = {
      parts: [
        { partNumber: 1, etag },
        { partNumber: 2, etag },
      ],
    };
    const first = await complete(
      actor,
      randomUUID(),
      upload,
      randomUUID(),
      input,
    );
    assert.deepEqual(
      await complete(actor, randomUUID(), upload, randomUUID(), input),
      first,
    );
    const rows = await query<{
      actual_bytes: string | null;
      source_etags: string[];
      status: string;
    }>(
      `SELECT u.actual_bytes::text,u.source_etags,v.status FROM upload_sessions u JOIN media_assets m ON m.upload_session_id=u.id JOIN media_versions v ON v.media_asset_id=m.id WHERE u.id=$1`,
      [upload],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.actual_bytes, null);
    assert.deepEqual(rows[0]?.source_etags, [etag, etag]);
    assert.equal(rows[0]?.status, 'pending');
    await assert.rejects(relayTarget(actor, upload, 1), {
      code: 'UPLOAD_FINISHED',
    });
  } finally {
    await query('UPDATE episodes SET pending_media_asset_id=NULL WHERE id=$1', [
      episode,
    ]);
    await query(
      'DELETE FROM transcode_jobs WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=$1)',
      [upload || null],
    );
    await query(
      'DELETE FROM media_versions WHERE media_asset_id IN(SELECT id FROM media_assets WHERE upload_session_id=$1)',
      [upload || null],
    );
    await query('DELETE FROM media_assets WHERE upload_session_id=$1', [
      upload || null,
    ]);
    await query('DELETE FROM upload_sessions WHERE id=$1', [upload || null]);
    await query('DELETE FROM episodes WHERE id=$1', [episode]);
    await query('DELETE FROM dramas WHERE id=$1', [drama]);
    await query('DELETE FROM users WHERE id=$1', [user]);
    for (const [field, value] of previous) {
      if (value === undefined) delete process.env[field];
      else process.env[field] = value;
    }
    await closeRuntime();
    await pool.end();
  }
});

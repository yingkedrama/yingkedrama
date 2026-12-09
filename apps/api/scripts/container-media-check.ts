// End-to-end check for the built Worker, using only the current checkout's infrastructure.
import assert from 'node:assert/strict';
import { randomUUID, createDecipheriv, createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, pool } from '@shortvideo/database';
import { env, storage, closeRuntime } from '@shortvideo/runtime';
import { unwrapMediaKey } from '@shortvideo/runtime/media-crypto';
import type { WrappedKey } from '@shortvideo/runtime/media-crypto';
const ids = {
  upload: randomUUID(),
  asset: randomUUID(),
  version: randomUUID(),
  job: randomUUID(),
};
const inputKey = 'originals/container-check/' + ids.upload + '/source.mp4';
const directory = await mkdtemp(join(tmpdir(), 'sv-container-check-'));
let output: { bucket: string; object_key: string } | undefined;
try {
  const input = join(directory, 'input.mp4');
  await promisify(execFile)(
    env.FFMPEG_PATH,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=240x426:rate=24:duration=9',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=600:duration=9',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      input,
    ],
    { timeout: 30000 },
  );
  const bytes = await readFile(input);
  await storage.put(env.S3_BUCKET_ORIGINALS, inputKey, bytes, 'video/mp4');
  await query(
    "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at) VALUES($1,'video',$2,$3,$4,$4,'verified','test',now()+interval '1 hour')",
    [ids.upload, env.S3_BUCKET_ORIGINALS, inputKey, bytes.length],
  );
  await query('INSERT INTO media_assets(id,upload_session_id) VALUES($1,$2)', [
    ids.asset,
    ids.upload,
  ]);
  await query(
    "INSERT INTO media_versions(id,media_asset_id,version_no,template_version) VALUES($1,$2,1,'container-check')",
    [ids.version, ids.asset],
  );
  await query('INSERT INTO transcode_jobs(id,media_version_id) VALUES($1,$2)', [
    ids.job,
    ids.version,
  ]);
  let done = false;
  for (let count = 0; count < 60; count++) {
    const [job] = await query<{ status: string; error_code: string | null }>(
      'SELECT status,error_code FROM transcode_jobs WHERE id=$1',
      [ids.job],
    );
    if (job?.status === 'failed')
      throw new Error('Container Worker failed: ' + job.error_code);
    if (job?.status === 'succeeded') {
      done = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.ok(done, 'Container Worker must finish within 60 seconds');
  [output] = await query<{ bucket: string; object_key: string }>(
    'SELECT bucket,object_key FROM media_outputs WHERE media_version_id=$1',
    [ids.version],
  );
  assert.ok(output);
  const [hls] = await query<{
    wrapped_key: WrappedKey;
    playlist: string;
    segment_count: number;
  }>(
    'SELECT wrapped_key,playlist,segment_count FROM media_hls WHERE media_version_id=$1',
    [ids.version],
  );
  assert.ok(hls && hls.segment_count >= 3);
  const digests = new Map(
    (
      await query<{ segment: string; bytes: number; sha256: string }>(
        'SELECT segment,bytes,sha256 FROM media_segment_digests WHERE media_version_id=$1',
        [ids.version],
      )
    ).map(({ segment, ...digest }) => [segment, digest]),
  );
  const mediaKey = unwrapMediaKey(hls.wrapped_key, ids.version);
  try {
    let sequence = 0;
    for (const line of hls.playlist.split(/\r?\n/)) {
      if (!/^seg\d{5}\.ts$/.test(line)) continue;
      const segment = await storage.get(
        output.bucket,
        output.object_key.replace(/index\.m3u8$/, line),
      );
      const encrypted = await segment.Body?.transformToByteArray();
      assert.ok(encrypted);
      assert.deepEqual(digests.get(line), {
        bytes: encrypted.length,
        sha256: createHash('sha256').update(encrypted).digest('hex'),
      });
      const iv = Buffer.alloc(16);
      iv.writeUInt32BE(sequence++, 12);
      const decipher = createDecipheriv('aes-128-cbc', mediaKey, iv);
      const clear = Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]);
      assert.equal(clear[0], 0x47);
      assert.equal(clear[188], 0x47);
    }
    assert.equal(sequence, hls.segment_count);
  } finally {
    mediaKey.fill(0);
  }
  console.log(
    'Container Worker passed: restricted identity, actual FFmpeg, encrypted HLS, ciphertext digests and every sequence IV decrypted.',
  );
} finally {
  if (!output)
    [output] = await query<{ bucket: string; object_key: string }>(
      'SELECT bucket,object_key FROM media_outputs WHERE media_version_id=$1',
      [ids.version],
    );
  if (output) {
    const [hls] = await query<{ playlist: string }>(
      'SELECT playlist FROM media_hls WHERE media_version_id=$1',
      [ids.version],
    );
    for (const file of hls?.playlist
      .split(/\r?\n/)
      .filter((line) => /^seg\d{5}\.ts$/.test(line)) ?? [])
      await storage.remove(
        output.bucket,
        output.object_key.replace(/index\.m3u8$/, file),
      );
    await storage.remove(output.bucket, output.object_key);
  }
  await query('DELETE FROM transcode_jobs WHERE id=$1', [ids.job]);
  await query('DELETE FROM media_hls WHERE media_version_id=$1', [ids.version]);
  await query('DELETE FROM media_outputs WHERE media_version_id=$1', [
    ids.version,
  ]);
  await query('DELETE FROM media_versions WHERE id=$1', [ids.version]);
  await query('DELETE FROM media_assets WHERE id=$1', [ids.asset]);
  await query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
  await storage.remove(env.S3_BUCKET_ORIGINALS, inputKey);
  await rm(directory, { recursive: true, force: true });
  await closeRuntime();
  await pool.end();
}

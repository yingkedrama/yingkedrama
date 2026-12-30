import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unwrapMediaKey } from '@shortvideo/runtime/media-crypto';
import type { WrappedKey } from '@shortvideo/runtime/media-crypto';
import { createDecipheriv } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, pool } from '@shortvideo/database';
import {
  connectRuntime,
  closeRuntime,
  storage,
  env,
  s3,
} from '@shortvideo/runtime';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { command, probe, MediaError } from '../src/process';
import { buildNextTrial } from '../src/trials';
import { processTask } from '../src/pipeline';
import { fragmentKey } from '@shortvideo/runtime/upload-source';
test('real transcode, duplicate delivery, lease recovery and permanent damaged-file failure', async (t) => {
  await connectRuntime();
  const dir = await mkdtemp(join(tmpdir(), 'yingke-worker-test-'));
  const uploads: string[] = [],
    jobs: string[] = [],
    objects: { bucket: string; key: string }[] = [];
  async function fixture(bytes: Uint8Array, fragments = false) {
    const id = randomUUID(),
      objectKey = 'test/worker/' + id;
    await storage.put(env.S3_BUCKET_ORIGINALS, objectKey, bytes, 'video/mp4');
    objects.push({ bucket: env.S3_BUCKET_ORIGINALS, key: objectKey });
    await query(
      `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at) VALUES($1,'video',$2,$3,$4,$4,'verified','test',now()+interval '1 hour')`,
      [id, env.S3_BUCKET_ORIGINALS, objectKey, bytes.length],
    );
    if (fragments) {
      const etags: string[] = [];
      for (let offset = 0; offset < bytes.length; offset += 3145728) {
        const path = fragmentKey(objectKey, etags.length + 1);
        const result = await storage.put(
          env.S3_BUCKET_ORIGINALS,
          path,
          bytes.subarray(offset, offset + 3145728),
          'application/octet-stream',
        );
        assert.ok(result.ETag);
        etags.push(result.ETag);
        objects.push({ bucket: env.S3_BUCKET_ORIGINALS, key: path });
      }
      await query(
        "UPDATE upload_sessions SET transport='objects',chunk_bytes=3145728,source_etags=$2::jsonb,actual_bytes=NULL WHERE id=$1",
        [id, JSON.stringify(etags)],
      );
    }
    uploads.push(id);
    const [a] = await query<{ id: string }>(
      'INSERT INTO media_assets(upload_session_id) VALUES($1) RETURNING id',
      [id],
    );
    assert.ok(a);
    const [v] = await query<{ id: string }>(
      `INSERT INTO media_versions(media_asset_id,version_no,template_version) VALUES($1,1,'test') RETURNING id`,
      [a.id],
    );
    assert.ok(v);
    const [j] = await query<{ id: string }>(
      'INSERT INTO transcode_jobs(media_version_id) VALUES($1) RETURNING id',
      [v.id],
    );
    assert.ok(j);
    jobs.push(j.id);
    return { jobId: j.id, versionId: v.id, uploadId: id, objectKey };
  }
  async function job(id: string) {
    return (
      await query<{
        status: string;
        attempts: number;
        error_code: string | null;
        attempt_token: string;
      }>(
        'SELECT status,attempts,error_code,attempt_token FROM transcode_jobs WHERE id=$1',
        [id],
      )
    )[0];
  }
  async function complete(id: string) {
    for (let i = 0; i < 100; i++) {
      const j = await job(id);
      if (j?.status === 'succeeded' || j?.status === 'failed') return j;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Test transcode timeout');
  }
  try {
    const input = join(dir, 'source.mp4');
    await command(env.FFMPEG_PATH, [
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
    ]);
    const bytes = await readFile(input);
    await t.test(
      'four independent tasks finish concurrently with isolated encrypted outputs',
      async () => {
        const fixtures = await Promise.all(
          Array.from({ length: 4 }, () => fixture(bytes)),
        );
        await Promise.all(fixtures.map((f) => processTask(f.jobId)));
        const keys = new Set<string>();
        for (const f of fixtures) {
          const j = await complete(f.jobId);
          assert.equal(j.status, 'succeeded');
          assert.equal(j.attempts, 1);
          const [out] = await query<{
            bucket: string;
            object_key: string;
            playlist: string;
          }>(
            'SELECT o.bucket,o.object_key,h.playlist FROM media_outputs o JOIN media_hls h USING(media_version_id) WHERE o.media_version_id=$1',
            [f.versionId],
          );
          assert.ok(out);
          assert.ok(!keys.has(out.object_key));
          keys.add(out.object_key);
          objects.push({ bucket: out.bucket, key: out.object_key });
          for (const segment of out.playlist
            .split(/\r?\n/)
            .filter((line) => /^seg\d{5}\.ts$/.test(line)))
            objects.push({
              bucket: out.bucket,
              key: out.object_key.replace(/index\.m3u8$/, segment),
            });
        }
      },
    );
    await t.test(
      'two simultaneous deliveries produce one success and a playable H264 output',
      async () => {
        const f = await fixture(bytes);
        await Promise.all([processTask(f.jobId), processTask(f.jobId)]);
        const j = await complete(f.jobId);
        assert.equal(j.status, 'succeeded');
        assert.equal(j.attempts, 1);
        const out = await query<{
          bucket: string;
          object_key: string;
          width: number;
          height: number;
          video_codec: string;
        }>('SELECT * FROM media_outputs WHERE media_version_id=$1', [
          f.versionId,
        ]);
        assert.equal(out.length, 1);
        const o = out[0];
        assert.ok(o);
        objects.push({ bucket: o.bucket, key: o.object_key });
        assert.equal(o.video_codec, 'h264');
        assert.ok(o.width <= 240 && o.height <= 426);
        const head = await storage.head(o.bucket, o.object_key);
        assert.ok((head.ContentLength ?? 0) > 0);
        const [hls] = await query<{
          wrapped_key: WrappedKey;
          playlist: string;
          segment_count: number;
        }>('SELECT * FROM media_hls WHERE media_version_id=$1', [f.versionId]);
        assert.ok(hls && hls.segment_count >= 3);
        const key = unwrapMediaKey(hls.wrapped_key, f.versionId);
        const lines = hls.playlist.split(/\r?\n/);
        let sequence = 0;
        let iv = Buffer.alloc(16);
        for (const line of lines) {
          if (line.startsWith('#EXT-X-KEY:')) {
            assert.match(line, /METHOD=AES-128,URI="key"/);
            const match = /IV=0x([a-f0-9]{32})/i.exec(line);
            if (match) iv = Buffer.from(match[1] ?? '', 'hex');
          }
          if (!/^seg\d{5}\.ts$/.test(line)) continue;
          const expected = Buffer.alloc(16);
          expected.writeUInt32BE(sequence, 12);
          assert.deepEqual(
            iv,
            expected,
            'each segment must use its sequence IV',
          );
          const path = o.object_key.replace(/index\.m3u8$/, line);
          objects.push({ bucket: o.bucket, key: path });
          const segment = await storage.get(o.bucket, path);
          const bytes = await segment.Body?.transformToByteArray();
          assert.ok(bytes);
          const decipher = createDecipheriv('aes-128-cbc', key, expected);
          const clear = Buffer.concat([
            decipher.update(bytes),
            decipher.final(),
          ]);
          assert.equal(clear[0], 0x47);
          assert.equal(clear[188], 0x47);
          sequence++;
        }
        key.fill(0);
        await processTask(f.jobId);
        assert.equal((await job(f.jobId))?.attempts, 1);
      },
    );
    await t.test(
      '720p and 480p use distinct IVs and decode at different resolutions',
      async (subtest) => {
        const hd = join(dir, 'hd.mp4');
        await command(env.FFMPEG_PATH, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1280x720:rate=24:duration=5',
          '-c:v',
          'libx264',
          '-threads',
          '1',
          hd,
        ]);
        const f = await fixture(await readFile(hd));
        await processTask(f.jobId);
        assert.equal((await complete(f.jobId)).status, 'succeeded');
        const [out] = await query<{
          bucket: string;
          object_key: string;
          width: number;
          height: number;
        }>(
          'SELECT bucket,object_key,width,height FROM media_outputs WHERE media_version_id=$1',
          [f.versionId],
        );
        assert.ok(out);
        assert.equal(out.width, 1280);
        assert.equal(out.height, 720);
        const [index] = await query<{
          wrapped_key: WrappedKey;
          playlist: string;
          low_playlist: string;
          variant_rates: number[];
        }>(
          'SELECT wrapped_key,playlist,low_playlist,variant_rates FROM media_hls WHERE media_version_id=$1',
          [f.versionId],
        );
        assert.ok(index?.low_playlist);
        await subtest.test(
          'a paid preview is a separate encrypted clip with no duplicate publication',
          async () => {
            const drama = randomUUID(),
              episode = randomUUID();
            try {
              await query(
                "INSERT INTO dramas(id,title) VALUES($1,'付费试看')",
                [drama],
              );
              await query(
                `INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy,trial_seconds)
              SELECT $1,$2,1,'短片',media_asset_id,id,'published',now(),'paid',2 FROM media_versions WHERE id=$3`,
                [episode, drama, f.versionId],
              );
              const results = await Promise.all([
                buildNextTrial(episode),
                buildNextTrial(episode),
              ]);
              assert.equal(results.filter(Boolean).length, 1);
              const [clip] = await query<{
                id: string;
                bucket: string;
                object_key: string;
                playlist: string;
                wrapped_key: WrappedKey;
              }>('SELECT * FROM episode_trial_clips WHERE version_id=$1', [
                f.versionId,
              ]);
              assert.ok(clip);
              objects.push({ bucket: clip.bucket, key: clip.object_key });
              for (const name of clip.playlist
                .split('\n')
                .filter((name) => name.endsWith('.ts')))
                objects.push({
                  bucket: clip.bucket,
                  key: clip.object_key.replace('index.m3u8', name),
                });
              assert.notEqual(clip.id, f.versionId);
              assert.match(clip.playlist, /#EXTINF:2(\.0+)?,/);
              assert.equal(clip.playlist.includes('seg00001.ts'), false);
              assert.notDeepEqual(
                unwrapMediaKey(clip.wrapped_key, clip.id),
                unwrapMediaKey(index.wrapped_key, f.versionId),
              );
              assert.equal(await buildNextTrial(episode), false);
            } finally {
              await query(
                'DELETE FROM episode_trial_clips WHERE version_id=$1',
                [f.versionId],
              );
              await query('DELETE FROM episodes WHERE id=$1', [episode]);
              await query('DELETE FROM dramas WHERE id=$1', [drama]);
            }
          },
        );
        assert.ok(index.variant_rates?.length === 4);
        assert.ok(
          (index.variant_rates[0] ?? 0) > (index.variant_rates[2] ?? 0),
        );
        const prefix = out.object_key.replace(/index\.m3u8$/, '');
        const key = unwrapMediaKey(index.wrapped_key, f.versionId);
        try {
          for (const [file, list, start, height] of [
            ['index.m3u8', index.playlist, 0, 720],
            ['480p.m3u8', index.low_playlist, 10000, 480],
          ] as const) {
            objects.push({ bucket: out.bucket, key: prefix + file });
            assert.match(list, new RegExp('#EXT-X-MEDIA-SEQUENCE:' + start));
            const segments = list
              .split('\n')
              .filter((name) => /^seg\d{5}\.ts$/.test(name));
            assert.ok(segments.length >= 2);
            for (const [i, segment] of segments.entries()) {
              const path = prefix + segment;
              objects.push({ bucket: out.bucket, key: path });
              const encrypted = await storage.get(out.bucket, path);
              const bytes = await encrypted.Body?.transformToByteArray();
              assert.ok(bytes);
              const iv = Buffer.alloc(16);
              iv.writeUInt32BE(start + i, 12);
              const decoder = createDecipheriv('aes-128-cbc', key, iv);
              const decoded = Buffer.concat([
                decoder.update(bytes),
                decoder.final(),
              ]);
              assert.equal(decoded[0], 0x47);
              if (i === 0) {
                const sample = join(dir, file + '.ts');
                await writeFile(sample, decoded);
                const actual = await command(env.FFPROBE_PATH, [
                  '-v',
                  'error',
                  '-select_streams',
                  'v:0',
                  '-show_entries',
                  'stream=height',
                  '-of',
                  'csv=p=0',
                  sample,
                ]);
                assert.equal(
                  actual.trim().split(/\s+/)[0]?.replace(/,$/, ''),
                  String(height),
                );
              }
            }
          }
        } finally {
          key.fill(0);
        }
      },
    );
    await t.test(
      'an expired attempt is recovered with a new lease and cannot be claimed again',
      async () => {
        const f = await fixture(bytes);
        await query(
          `UPDATE transcode_jobs SET status='running',attempts=1,attempt_token=$2,locked_until=now()-interval '1 minute' WHERE id=$1 AND status='pending'`,
          [f.jobId, randomUUID()],
        );
        await processTask(f.jobId);
        const j = await complete(f.jobId);
        assert.equal(j.status, 'succeeded');
        assert.equal(j.attempts, 2);
        const outs = await query<{ bucket: string; object_key: string }>(
          'SELECT bucket,object_key FROM media_outputs WHERE media_version_id=$1',
          [f.versionId],
        );
        objects.push(
          ...outs.map((o) => ({ bucket: o.bucket, key: o.object_key })),
        );
      },
    );
    await t.test(
      'independent source objects stream in order and reject changed/missing fragments',
      async () => {
        const padded = Buffer.concat([bytes, Buffer.alloc(3145728)]);
        const good = await fixture(padded, true);
        await processTask(good.jobId);
        assert.equal((await complete(good.jobId)).status, 'succeeded');
        const [uploaded] = await query<{ actual_bytes: string }>(
          'SELECT actual_bytes::text FROM upload_sessions WHERE id=$1',
          [good.uploadId],
        );
        assert.equal(Number(uploaded?.actual_bytes), padded.length);
        const outputs = await query<{ bucket: string; object_key: string }>(
          'SELECT bucket,object_key FROM media_outputs WHERE media_version_id=$1',
          [good.versionId],
        );
        for (const output of outputs) {
          objects.push({ bucket: output.bucket, key: output.object_key });
          const [hls] = await query<{ playlist: string }>(
            'SELECT playlist FROM media_hls WHERE media_version_id=$1',
            [good.versionId],
          );
          for (const segment of hls?.playlist.match(/^seg\d{5}\.ts$/gm) ?? [])
            objects.push({
              bucket: output.bucket,
              key: output.object_key.replace(/index\.m3u8$/, segment),
            });
        }
        for (const missing of [false, true]) {
          const bad = await fixture(padded, true);
          const path = fragmentKey(bad.objectKey, 1);
          if (missing) await storage.remove(env.S3_BUCKET_ORIGINALS, path);
          else
            await storage.put(
              env.S3_BUCKET_ORIGINALS,
              path,
              Buffer.from('replacement'),
              'application/octet-stream',
            );
          await processTask(bad.jobId);
          const result = await complete(bad.jobId);
          assert.equal(result.status, 'failed');
          assert.equal(result.error_code, 'SOURCE_CHANGED');
          assert.equal(result.attempts, 1);
        }
      },
    );
    await t.test(
      'damaged input fails permanently without automatic repeated attempts',
      async () => {
        const f = await fixture(Buffer.from('not a valid video'));
        await processTask(f.jobId);
        const j = await complete(f.jobId);
        assert.equal(j.status, 'failed');
        assert.equal(j.attempts, 1);
        assert.equal(j.error_code, 'INVALID_MEDIA');
        await processTask(f.jobId);
        assert.equal((await job(f.jobId))?.attempts, 1);
      },
    );
    await t.test(
      'tool timeout terminates the owned subprocess and surfaces a stable error',
      async () => {
        await assert.rejects(
          command(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], 20),
          (e: unknown) => e instanceof MediaError && e.code === 'MEDIA_TIMEOUT',
        );
        await assert.rejects(
          probe(env.FFPROBE_PATH, join(dir, 'missing')),
          MediaError,
        );
      },
    );
  } finally {
    await query('DELETE FROM transcode_jobs WHERE id=ANY($1::uuid[])', [jobs]);
    await query(
      `DELETE FROM media_hls WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[]))`,
      [uploads],
    );
    await query(
      `DELETE FROM media_outputs WHERE media_version_id IN(SELECT v.id FROM media_versions v JOIN media_assets a ON a.id=v.media_asset_id WHERE a.upload_session_id=ANY($1::uuid[]))`,
      [uploads],
    );
    await query(
      `DELETE FROM media_versions WHERE media_asset_id IN(SELECT id FROM media_assets WHERE upload_session_id=ANY($1::uuid[]))`,
      [uploads],
    );
    await query(
      'DELETE FROM media_assets WHERE upload_session_id=ANY($1::uuid[])',
      [uploads],
    );
    await query('DELETE FROM upload_sessions WHERE id=ANY($1::uuid[])', [
      uploads,
    ]);
    for (const o of objects)
      await s3.send(new DeleteObjectCommand({ Bucket: o.bucket, Key: o.key }));
    await rm(dir, { recursive: true, force: true });
    await closeRuntime();
    await pool.end();
  }
});

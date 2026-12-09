import { randomUUID, createHash, randomBytes } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  rm,
  stat,
  writeFile,
  readFile,
} from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { query, transaction } from '@shortvideo/database';
import { storage, env } from '@shortvideo/runtime';
import {
  fragmentKey,
  sourceEtags,
  sourceSha256,
} from '@shortvideo/runtime/upload-source';
import { isBlobUpload, readBlobPart } from '@shortvideo/runtime/upload-blob';
import { wrapMediaKey } from '@shortvideo/runtime/media-crypto';
import { hlsVariantRates } from '@shortvideo/runtime/hls';
import { MediaError, command, probe, transcodeArgs, hlsArgs } from './process';

export async function processTask(taskId: string) {
  const attemptToken = randomUUID();
  const task = await transaction(async (db) => {
    const [job] = await query<{
      id: string;
      media_version_id: string;
      attempts: number;
    }>(
      `UPDATE transcode_jobs SET status='running',attempts=attempts+1,attempt_token=$2,locked_until=now()+interval '60 seconds',progress=5,updated_at=now() WHERE id=$1 AND attempts<max_attempts AND next_attempt_at<=now() AND (status IN ('pending','queued') OR (status='running' AND locked_until<now())) RETURNING id,media_version_id,attempts`,
      [taskId, attemptToken],
      db,
    );
    if (!job) return null;
    const [source] = await query<{
      bucket: string;
      object_key: string;
      expected_bytes: string;
      media_asset_id: string;
      upload_id: string;
      transport: 'multipart' | 'objects' | 'blob-multipart' | 'blob-put';
      chunk_bytes: number;
      source_etags: unknown;
      source_blob_etag: string | null;
    }>(
      `SELECT u.id AS upload_id,u.bucket,u.object_key,u.expected_bytes::text,u.transport,u.chunk_bytes,u.source_etags,u.source_blob_etag,v.media_asset_id FROM media_versions v JOIN media_assets m ON m.id=v.media_asset_id JOIN upload_sessions u ON u.id=m.upload_session_id WHERE v.id=$1 AND u.status='verified'`,
      [job.media_version_id],
      db,
    );
    if (!source) throw new Error('Missing media source');
    await db.query(
      `UPDATE media_versions SET status='processing',updated_at=now() WHERE id=$1`,
      [job.media_version_id],
    );
    return { ...job, ...source };
  });
  if (!task) return;
  let lost = false;
  const controller = new AbortController();
  let progressWrite: Promise<void> | null = null;
  let progressAt = 0;
  function reportProgress(value: number, force = false) {
    if (lost || progressWrite || (!force && Date.now() - progressAt < 5000))
      return;
    progressAt = Date.now();
    progressWrite = query(
      `UPDATE transcode_jobs SET progress=GREATEST(progress,$3),updated_at=now() WHERE id=$1 AND status='running' AND attempt_token=$2 AND locked_until>now() RETURNING id`,
      [taskId, attemptToken, Math.max(5, Math.min(99, Math.floor(value)))],
    )
      .then((rows) => {
        if (!rows.length) {
          lost = true;
          controller.abort();
        }
      })
      .catch(() => {
        lost = true;
        controller.abort();
      })
      .finally(() => {
        progressWrite = null;
      });
  }
  async function stageProgress(value: number) {
    await progressWrite;
    reportProgress(value, true);
    await progressWrite;
    if (lost) throw new Error('Lease lost');
  }
  const heartbeat = setInterval(() => {
    void query(
      `UPDATE transcode_jobs SET locked_until=now()+interval '60 seconds',updated_at=now() WHERE id=$1 AND status='running' AND attempt_token=$2 RETURNING id`,
      [taskId, attemptToken],
    )
      .then((rows) => {
        if (!rows.length) {
          lost = true;
          controller.abort();
        }
      })
      .catch(() => {
        lost = true;
        controller.abort();
      });
  }, 15000);
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'yingke-media-'));
    const input = join(dir, 'source'),
      output = join(dir, 'main.mp4');
    let bytes = 0;
    const sha = createHash('sha256');
    async function* sourceBytes(sourceTask: NonNullable<typeof task>) {
      const blob = isBlobUpload(sourceTask.bucket);
      const parts =
        sourceTask.transport === 'objects'
          ? (blob ? sourceSha256 : sourceEtags).parse(sourceTask.source_etags)
          : [undefined];
      if (
        sourceTask.transport === 'objects' &&
        parts.length !==
          Math.ceil(Number(sourceTask.expected_bytes) / sourceTask.chunk_bytes)
      )
        throw new MediaError('SOURCE_MANIFEST', true, '原片分块记录无效');
      for (let i = 0; i < parts.length; i++) {
        const checksum = parts[i];
        const path = checksum
          ? fragmentKey(sourceTask.object_key, i + 1)
          : sourceTask.object_key;
        const partHash = blob && checksum ? createHash('sha256') : null;
        let source;
        try {
          source = blob
            ? await readBlobPart(sourceTask.bucket, path, controller.signal)
            : await storage.get(
                sourceTask.bucket,
                path,
                checksum,
                controller.signal,
              );
        } catch (error) {
          if (
            error instanceof Error &&
            [
              'PreconditionFailed',
              'NoSuchKey',
              'NotFound',
              'BlobNotFoundError',
            ].includes(error.name)
          )
            throw new MediaError(
              'SOURCE_CHANGED',
              true,
              '原片分块缺失或已更改，请重新上传',
            );
          throw error;
        }
        if (!(source.Body instanceof Readable))
          throw new Error('Streaming body unavailable');
        const expected = checksum
          ? Math.min(
              sourceTask.chunk_bytes,
              Number(sourceTask.expected_bytes) - i * sourceTask.chunk_bytes,
            )
          : Number(sourceTask.expected_bytes);
        if (
          ((!blob || source.ContentLength !== undefined) &&
            source.ContentLength !== expected) ||
          (!blob && checksum && source.ETag !== checksum) ||
          (blob &&
            sourceTask.transport !== 'objects' &&
            // Blob metadata omits the weak validator prefix used on CDN responses.
            source.ETag?.replace(/^W\//, '') !== sourceTask.source_blob_etag)
        ) {
          source.Body.destroy();
          throw new MediaError('SOURCE_CHANGED', true, '原片分块校验失败');
        }
        let received = 0;
        try {
          for await (const chunk of source.Body) {
            if (!(chunk instanceof Buffer))
              throw new Error('Invalid source bytes');
            received += chunk.length;
            if (received > expected)
              throw new MediaError('SIZE_MISMATCH', true, '原片大小校验失败');
            partHash?.update(chunk);
            yield chunk;
          }
          if (received !== expected)
            throw new MediaError('SIZE_MISMATCH', true, '原片大小校验失败');
          if (partHash && partHash.digest('hex') !== checksum)
            throw new MediaError('SOURCE_CHANGED', true, '原片分块校验失败');
        } finally {
          source.Body.destroy();
        }
      }
    }
    await pipeline(
      Readable.from(sourceBytes(task)),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          sha.update(chunk);
          callback(
            bytes > Number(task.expected_bytes)
              ? new MediaError('SIZE_MISMATCH', true, '原片大小校验失败')
              : null,
            chunk,
          );
        },
      }),
      createWriteStream(input),
      { signal: controller.signal },
    );
    if (bytes !== Number(task.expected_bytes))
      throw new MediaError('SIZE_MISMATCH', true, '原片大小校验失败');
    const original = await probe(env.FFPROBE_PATH, input);
    await stageProgress(25);
    await command(
      env.FFMPEG_PATH,
      transcodeArgs(input, output),
      1200000,
      controller.signal,
      (elapsedMs) =>
        reportProgress(25 + 35 * Math.min(1, elapsedMs / original.durationMs)),
    );
    if (lost) throw new Error('Lease lost');
    const result = await probe(env.FFPROBE_PATH, output);
    await stageProgress(60);
    const info = await stat(output);
    if (info.size > 2_147_483_648)
      throw new MediaError('OUTPUT_TOO_LARGE', true, '成片过大，请检查原片');
    const contentKey = randomBytes(16);
    const wrappedKey = wrapMediaKey(contentKey, task.media_version_id);
    const keyFile = join(dir, 'content.key');
    const keyInfo = join(dir, 'keyinfo');
    await writeFile(keyFile, contentKey, { mode: 0o600 });
    contentKey.fill(0);
    await writeFile(keyInfo, 'key\n' + keyFile + '\n', { mode: 0o600 });
    const prefix = `videos/${task.media_asset_id}/${task.media_version_id}/${attemptToken}`;
    const main = await makeRendition(output, 'index.m3u8', 0);
    const lowFolder = join(dir, '480p');
    const lowOutput = join(lowFolder, '480p.mp4');
    let low: Awaited<ReturnType<typeof makeRendition>> | null = null;
    if (
      Math.min(result.width, result.height) > 480 ||
      Math.max(result.width, result.height) > 854
    ) {
      await mkdir(lowFolder);
      await command(
        env.FFMPEG_PATH,
        transcodeArgs(input, lowOutput, 'economy'),
        1200000,
        controller.signal,
        (elapsedMs) =>
          reportProgress(
            60 + 19 * Math.min(1, elapsedMs / original.durationMs),
          ),
      );
      // Separate media sequences keep AES-CBC IVs distinct under the shared key.
      low = await makeRendition(lowOutput, '480p.m3u8', 10000);
    }
    const objectKey = prefix + '/' + main.name;
    let totalBytes = 0;
    let mainBytes = 0;
    await stageProgress(80);
    const segmentCount = main.segments.length + (low?.segments.length ?? 0);
    let uploadedSegments = 0;
    const digests: { segment: string; bytes: number; sha256: string }[] = [];
    for (const rendition of low ? [main, low] : [main]) {
      for (const name of rendition.segments) {
        if (lost) throw new Error('Lease lost');
        const path = join(rendition.folder, name);
        const size = (await stat(path)).size;
        rendition.sizes.push(size);
        totalBytes += size;
        if (rendition === main) mainBytes += size;
        if (totalBytes > 2_147_483_648)
          throw new MediaError('OUTPUT_TOO_LARGE', true, '成片过大');
        const hash = createHash('sha256');
        let hashedBytes = 0;
        const input = createReadStream(path);
        const ciphertext = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            hashedBytes += chunk.byteLength;
            hash.update(chunk);
            done(null, chunk);
          },
        });
        input.once('error', (error) => ciphertext.destroy(error));
        input.pipe(ciphertext);
        try {
          await storage.putStream(
            env.S3_BUCKET_MEDIA,
            prefix + '/' + name,
            ciphertext,
            size,
            'video/mp2t',
          );
        } finally {
          input.destroy();
          ciphertext.destroy();
        }
        if (hashedBytes !== size)
          throw new Error('Incomplete ciphertext upload');
        await storage.head(env.S3_BUCKET_MEDIA, prefix + '/' + name);
        digests.push({
          segment: name,
          bytes: size,
          sha256: hash.digest('hex'),
        });
        reportProgress(80 + (19 * ++uploadedSegments) / segmentCount);
      }
      // Store only encrypted segments and relative playlists in S3.
      await storage.put(
        env.S3_BUCKET_MEDIA,
        prefix + '/' + rendition.name,
        Buffer.from(rendition.playlist),
        'application/vnd.apple.mpegurl',
      );
    }

    async function makeRendition(mp4: string, name: string, start: number) {
      const folder = dirname(mp4);
      const playlistFile = join(folder, name);
      await command(
        env.FFMPEG_PATH,
        hlsArgs(mp4, playlistFile, keyInfo, join(folder, 'seg%05d.ts'), start),
        1200000,
        controller.signal,
      );
      const playlist = await readFile(playlistFile, 'utf8');
      const segments = playlist
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith('#'));
      if (
        !segments.length ||
        segments.length > 1000 ||
        Buffer.byteLength(playlist) > 262144 ||
        segments.some(
          (file, index) =>
            file !== `seg${String(start + index).padStart(5, '0')}.ts`,
        )
      )
        throw new MediaError('INVALID_HLS', true, '分片输出无效');
      const sizes: number[] = [];
      return { folder, name, playlist, segments, sizes };
    }
    const variantRates = low
      ? hlsVariantRates(main.playlist, low.playlist, main.sizes, low.sizes)
      : null;
    await stageProgress(99);
    await transaction(async (db) => {
      const [job] = await query(
        `UPDATE transcode_jobs SET status='succeeded',progress=100,locked_until=NULL,error_code=NULL,error_summary=NULL,updated_at=now() WHERE id=$1 AND attempt_token=$2 AND status='running' AND locked_until>now() RETURNING id`,
        [taskId, attemptToken],
        db,
      );
      if (!job) throw new Error('Stale attempt');
      await db.query(
        'UPDATE upload_sessions SET actual_bytes=$2,updated_at=now() WHERE id=$1',
        [task.upload_id, bytes],
      );
      await db.query(
        `INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec,audio_codec) VALUES($1,'720p-hls','hls',$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(media_version_id,profile) DO UPDATE SET bucket=EXCLUDED.bucket,object_key=EXCLUDED.object_key,size_bytes=EXCLUDED.size_bytes,duration_ms=EXCLUDED.duration_ms,width=EXCLUDED.width,height=EXCLUDED.height,video_codec=EXCLUDED.video_codec,audio_codec=EXCLUDED.audio_codec`,
        [
          task.media_version_id,
          env.S3_BUCKET_MEDIA,
          objectKey,
          mainBytes,
          result.durationMs,
          result.width,
          result.height,
          result.videoCodec,
          result.audioCodec,
        ],
      );
      await db.query(
        `INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count,low_playlist,low_segment_count,variant_rates)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(media_version_id) DO UPDATE SET wrapped_key=EXCLUDED.wrapped_key,
           playlist=EXCLUDED.playlist,segment_count=EXCLUDED.segment_count,
           low_playlist=EXCLUDED.low_playlist,low_segment_count=EXCLUDED.low_segment_count,variant_rates=EXCLUDED.variant_rates`,
        [
          task.media_version_id,
          JSON.stringify(wrappedKey),
          main.playlist,
          main.segments.length,
          low?.playlist ?? null,
          low?.segments.length ?? null,
          variantRates,
        ],
      );
      await db.query(
        'DELETE FROM media_segment_digests WHERE media_version_id=$1',
        [task.media_version_id],
      );
      await db.query(
        `INSERT INTO media_segment_digests(media_version_id,segment,bytes,sha256)
         SELECT $1,d.segment,d.bytes,d.sha256
         FROM jsonb_to_recordset($2::jsonb) AS d(segment text,bytes integer,sha256 text)`,
        [task.media_version_id, JSON.stringify(digests)],
      );
      await db.query(
        `UPDATE media_assets SET status='validated',duration_ms=$2,width=$3,height=$4,sha256=$5,updated_at=now() WHERE id=$1`,
        [
          task.media_asset_id,
          original.durationMs,
          original.width,
          original.height,
          sha.digest('hex'),
        ],
      );
      await db.query(
        `UPDATE media_versions SET status='ready',updated_at=now() WHERE id=$1`,
        [task.media_version_id],
      );
      await db.query(
        `UPDATE episodes SET status=CASE WHEN status='draft' THEN 'review' ELSE status END,row_version=row_version+1,updated_at=now() WHERE pending_media_asset_id=$1 AND deleted_at IS NULL`,
        [task.media_asset_id],
      );
    });
  } catch (error) {
    lost = true;
    controller.abort();
    await progressWrite;
    const permanent = error instanceof MediaError && error.permanent;
    const code =
      error instanceof MediaError ? error.code : 'PROCESSING_INTERRUPTED';
    const message =
      error instanceof MediaError
        ? error.message
        : '处理暂时中断，系统将有限重试';
    await transaction(async (db) => {
      const [job] = await query<{ status: string }>(
        `UPDATE transcode_jobs SET status=CASE WHEN $3 OR attempts>=max_attempts THEN 'failed' ELSE 'pending' END,progress=0,error_code=$4,error_summary=$5,next_attempt_at=now()+interval '10 seconds',locked_until=NULL,updated_at=now() WHERE id=$1 AND attempt_token=$2 AND status='running' RETURNING status`,
        [taskId, attemptToken, permanent, code, message],
        db,
      );
      if (job)
        await db.query(
          `UPDATE media_versions SET status=$2,updated_at=now() WHERE id=$1`,
          [
            task.media_version_id,
            job.status === 'failed' ? 'failed' : 'pending',
          ],
        );
    });
  } finally {
    clearInterval(heartbeat);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

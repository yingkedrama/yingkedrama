import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { query, transaction, changed } from '@shortvideo/database';
import { storage, env } from '@shortvideo/runtime';
import {
  wrapMediaKey,
  unwrapMediaKey,
  type WrappedKey,
} from '@shortvideo/runtime/media-crypto';
import { command, ffmpegThreads, hlsArgs } from './process';

interface TrialJob {
  episode: string;
  drama: string;
  version: string;
  seconds: number;
  bucket: string;
  objectKey: string;
  playlist: string;
  wrappedKey: WrappedKey;
}

// Reconstruct only the validated local prefix. Never pass arbitrary playlist
// directives, remote URLs or the paid rendition's key to the preview player.
async function stageSource(job: TrialJob, dir: string) {
  const prefix = job.objectKey.slice(0, job.objectKey.lastIndexOf('/') + 1);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:30',
    '#EXT-X-MEDIA-SEQUENCE:0',
  ];
  const key = unwrapMediaKey(job.wrappedKey, job.version);
  try {
    await writeFile(join(dir, 'source.key'), key, { mode: 0o600 });
  } finally {
    key.fill(0);
  }
  let elapsed = 0,
    count = 0,
    duration = 0,
    hasKey = false;
  for (const line of job.playlist.split(/\r?\n/)) {
    if (
      /^#EXT-X-KEY:METHOD=AES-128,URI="key"(,IV=0x[0-9a-f]{32})?$/i.test(line)
    ) {
      lines.push(line.replace('"key"', '"source.key"'));
      hasKey = true;
    } else if (/^#EXTINF:\d+(\.\d+)?,/.test(line)) {
      duration = Number(line.slice(8).split(',')[0]);
    } else if (line && !line.startsWith('#')) {
      if (
        !hasKey ||
        line !== 'seg' + String(count).padStart(5, '0') + '.ts' ||
        !(duration > 0) ||
        count >= 320
      )
        throw Error('Invalid source segment');
      const file = await storage.get(job.bucket, prefix + line);
      if (!file.Body || !file.ContentLength || file.ContentLength > 32000000)
        throw Error('Invalid segment length');
      const local = 'source' + count + '.ts';
      await writeFile(join(dir, local), await file.Body.transformToByteArray());
      lines.push('#EXTINF:' + duration + ',', local);
      count++;
      elapsed += duration;
      duration = 0;
      if (elapsed >= job.seconds) break;
    }
  }
  if (elapsed < job.seconds) throw Error('Incomplete trial source');
  lines.push('#EXT-X-ENDLIST', '');
  await writeFile(join(dir, 'source.m3u8'), lines.join('\n'));
}

export async function buildNextTrial(episodeId?: string) {
  const id = randomUUID();
  const [job] = await query<TrialJob>(
    `WITH candidate AS (
 SELECT e.id FROM episodes e JOIN media_outputs o ON o.media_version_id=e.active_media_version_id AND o.format='hls'
 JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
 WHERE ($2::uuid IS NULL OR e.id=$2) AND e.deleted_at IS NULL AND e.access_policy='paid' AND e.status='published' AND e.trial_seconds>0
 AND (e.trial_retry_at IS NULL OR e.trial_retry_at<=now()) AND (e.trial_seconds+1)*1000<=o.duration_ms
 AND NOT EXISTS(SELECT FROM episode_trial_clips t WHERE t.version_id=e.active_media_version_id AND t.seconds=e.trial_seconds)
 ORDER BY e.trial_retry_at NULLS FIRST,e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
 ), claimed AS (
 UPDATE episodes e SET trial_attempt=$1,trial_retry_at=now()+interval '10 minutes'
 FROM candidate c WHERE c.id=e.id RETURNING e.*
 )
 SELECT e.id AS episode,e.drama_id AS drama,e.trial_seconds AS seconds,e.active_media_version_id AS version,
 o.bucket,o.object_key AS "objectKey",h.playlist,h.wrapped_key AS "wrappedKey" FROM claimed e
 JOIN media_outputs o ON o.media_version_id=e.active_media_version_id AND o.format='hls'
 JOIN media_hls h ON h.media_version_id=e.active_media_version_id`,
    [id, episodeId ?? null],
  );
  if (!job) return false;
  const dir = await mkdtemp(join(tmpdir(), 'episode-trial-'));
  const prefix = 'videos/trials/' + id + '/';
  const bucket = env.S3_BUCKET_MEDIA;
  try {
    await stageSource(job, dir);
    const video = join(dir, 'clip.mp4');
    await command(
      env.FFMPEG_PATH,
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file,crypto',
        '-allowed_extensions',
        'ALL',
        '-i',
        join(dir, 'source.m3u8'),
        '-t',
        String(job.seconds),
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'libx264',
        '-threads',
        ffmpegThreads(),
        '-preset',
        'veryfast',
        '-force_key_frames',
        'expr:gte(t,n_forced*4)',
        '-c:a',
        'aac',
        video,
      ],
      300000,
    );
    const key = randomBytes(16);
    const wrapped = wrapMediaKey(key, id);
    const info = join(dir, 'info');
    try {
      await writeFile(join(dir, 'key'), key, { mode: 0o600 });
    } finally {
      key.fill(0);
    }
    await writeFile(info, 'key\n' + join(dir, 'key') + '\n');
    const index = join(dir, 'index.m3u8');
    await command(
      env.FFMPEG_PATH,
      hlsArgs(video, index, info, join(dir, 'seg%05d.ts')),
      60000,
    );
    const playlist = await readFile(index, 'utf8');
    const files = playlist
      .split(/\r?\n/)
      .filter((line) => /^seg\d{5}\.ts$/.test(line));
    if (
      !files.length ||
      !playlist.includes('#EXT-X-ENDLIST') ||
      !playlist.includes('#EXT-X-KEY:METHOD=AES-128')
    )
      throw Error('Incomplete trial output');
    for (const file of files)
      await storage.put(
        bucket,
        prefix + file,
        await readFile(join(dir, file)),
        'video/mp2t',
      );
    await storage.put(
      bucket,
      prefix + 'index.m3u8',
      Buffer.from(playlist),
      'application/vnd.apple.mpegurl',
    );
    await transaction(async (db) => {
      const [current] = await query(
        `UPDATE episodes SET trial_attempt=NULL,trial_retry_at=NULL WHERE id=$1 AND trial_attempt=$2 AND active_media_version_id=$3 AND trial_seconds=$4 AND deleted_at IS NULL RETURNING id`,
        [job.episode, id, job.version, job.seconds],
        db,
      );
      if (!current) return;
      await db.query(
        'INSERT INTO episode_trial_clips(id,version_id,seconds,bucket,object_key,playlist,wrapped_key) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(version_id,seconds) DO NOTHING',
        [
          id,
          job.version,
          job.seconds,
          bucket,
          prefix + 'index.m3u8',
          playlist,
          JSON.stringify(wrapped),
        ],
      );
      await changed(db, 'episodes', job.drama);
    });
    return true;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  command,
  hlsArgs,
  probe,
  transcodeArgs,
} from '../apps/media-worker/src/process';

const input = process.argv[2];
if (!input || process.argv.length !== 3)
  throw new Error(
    'Usage: pnpm exec tsx scripts/compare-hls.mts /path/to/local-episode.mp4',
  );
const source = resolve(input);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
const temporary = await mkdtemp(join(tmpdir(), 'hulahoop-hls-'));
try {
  for (const profile of ['baseline', 'economy']) {
    process.env.FFMPEG_PROFILE = profile;
    const directory = join(temporary, profile);
    await mkdir(directory);
    const output = join(directory, 'transcoded.mp4');
    const playlist = join(directory, 'index.m3u8');
    const key = join(directory, 'content.key');
    const keyInfo = join(directory, 'key-info');
    await writeFile(key, randomBytes(16), { mode: 0o600 });
    await writeFile(keyInfo, 'key\n' + key + '\n', { mode: 0o600 });
    const start = performance.now();
    await command(ffmpeg, transcodeArgs(source, output));
    await command(
      ffmpeg,
      hlsArgs(output, playlist, keyInfo, join(directory, 'seg%05d.ts')),
    );
    const { durationMs, width, height } = await probe(ffprobe, output);
    const sizes = [];
    for (const file of await readdir(directory))
      if (/^seg\d{5}\.ts$/.test(file))
        sizes.push((await stat(join(directory, file))).size);
    const bytes = sizes.reduce(
      (total, size) => total + size,
      (await stat(playlist)).size,
    );
    console.log(
      JSON.stringify({
        profile,
        width,
        height,
        durationMs,
        segments: sizes.length,
        firstSegmentBytes: sizes[0],
        bytes,
        mbps: Math.round((bytes * 8) / durationMs) / 1000,
        encodeSeconds: Number(((performance.now() - start) / 1000).toFixed(2)),
      }),
    );
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}

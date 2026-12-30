import { spawn } from 'node:child_process';
import { z } from 'zod';

export class MediaError extends Error {
  constructor(
    public code: string,
    public permanent: boolean,
    message: string,
  ) {
    super(message);
  }
}
export async function command(
  program: string,
  args: string[],
  timeout = 1200000,
  signal?: AbortSignal,
  onProgress?: (elapsedMs: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      ...(signal ? { signal, killSignal: 'SIGKILL' as const } : {}),
    });
    let output = '',
      pendingLine = '',
      tooLarge = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new MediaError('MEDIA_TIMEOUT', true, '处理超时，请检查原片时长'));
    }, timeout);
    child.stdout.on('data', (chunk: Buffer) => {
      if (onProgress) {
        pendingLine += chunk.toString();
        const lines = pendingLine.split('\n');
        pendingLine = lines.pop() ?? '';
        if (pendingLine.length > 4096) {
          tooLarge = true;
          child.kill('SIGKILL');
          return;
        }
        for (const line of lines) {
          const match = /^out_time_us=(\d+)\r?$/.exec(line);
          const microseconds = Number(match?.[1]);
          if (Number.isSafeInteger(microseconds) && microseconds >= 0)
            onProgress(microseconds / 1000);
        }
        return;
      }
      output += chunk.toString();
      if (output.length > 1_000_000) {
        tooLarge = true;
        child.kill('SIGKILL');
      }
    });
    child.stderr.resume();
    child.on('error', () => {
      clearTimeout(timer);
      reject(
        new MediaError(
          'TOOL_UNAVAILABLE',
          false,
          '处理工具不可用，请联系管理员',
        ),
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !tooLarge) resolve(output);
      else
        reject(
          new MediaError(
            'INVALID_MEDIA',
            true,
            '原片无法处理，请检查文件是否损坏',
          ),
        );
    });
  });
}
const metadata = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ),
  format: z.object({ duration: z.coerce.number().positive().max(1800) }),
});
export async function probe(program: string, path: string) {
  const raw = await command(
    program,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-format_whitelist',
      'mov',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      path,
    ],
    30000,
  );
  const result = metadata.safeParse(JSON.parse(raw));
  if (!result.success)
    throw new MediaError(
      'UNSUPPORTED_MEDIA',
      true,
      '视频时长或格式不受支持，单集最长 30 分钟',
    );
  const video = result.data.streams.find((s) => s.codec_type === 'video');
  if (!video?.width || !video.height)
    throw new MediaError('NO_VIDEO', true, '文件中没有有效视频画面');
  return {
    width: video.width,
    height: video.height,
    durationMs: Math.round(result.data.format.duration * 1000),
    videoCodec: video.codec_name ?? 'unknown',
    audioCodec:
      result.data.streams.find((s) => s.codec_type === 'audio')?.codec_name ??
      null,
  };
}
export const transcodeProfile = z
  .enum(['baseline', 'economy'])
  .default('baseline');
export const ffmpegThreads = () =>
  String(
    z.coerce
      .number()
      .int()
      .min(1)
      .max(8)
      .default(2)
      .parse(process.env.FFMPEG_THREADS),
  );
export const transcodeArgs = (
  input: string,
  output: string,
  profile = transcodeProfile.parse(process.env.FFMPEG_PROFILE),
) => {
  const economy = profile === 'economy';
  const width = economy ? 480 : 720;
  const longEdge = economy ? 854 : 1280;
  const threads = ffmpegThreads();
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-progress',
    'pipe:1',
    '-nostats',
    '-y',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    'mov',
    '-threads',
    threads,
    '-filter_threads',
    threads,
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    `scale=w='min(if(gte(iw,ih),${longEdge},${width}),iw)':h='min(if(gte(iw,ih),${width},${longEdge}),ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    ...(economy ? ['-maxrate', '520k', '-bufsize', '1040k'] : []),
    '-force_key_frames',
    'expr:gte(t,n_forced*4)',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    economy ? '80k' : '128k',
    '-movflags',
    '+faststart',
    '-threads',
    threads,
    output,
  ];
};

export const hlsArgs = (
  input: string,
  output: string,
  keyInfo: string,
  segments: string,
  startNumber = 0,
) => [
  '-hide_banner',
  '-loglevel',
  'error',
  '-nostdin',
  '-y',
  '-protocol_whitelist',
  'file',
  '-i',
  input,
  '-map',
  '0:v:0',
  '-map',
  '0:a:0?',
  '-c',
  'copy',
  '-hls_time',
  '4',
  '-start_number',
  String(startNumber),
  '-hls_playlist_type',
  'vod',
  '-hls_flags',
  'periodic_rekey',
  '-hls_key_info_file',
  keyInfo,
  '-hls_segment_filename',
  segments,
  output,
];

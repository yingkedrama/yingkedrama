import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { uuid } from '@shortvideo/contracts';
import { revalidateProtectedPlayback } from '../services/protected-playback';
import { rateLimit, RateLimitError } from '@shortvideo/runtime';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import {
  authorizeMedia,
  mediaKey,
  mediaPlaylist,
  segmentUpstream,
} from '../services/media';
import { ApiError } from '../errors';
import type { Variables } from './admin';

const contentType = 'application/vnd.apple.mpegurl';
export const mediaRoutes = new Hono<{ Variables: Variables }>();
mediaRoutes.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
  await next();
});
mediaRoutes.get('/:token/:file', async (c) =>
  budget('media', 4, async () => {
    const media = await authorizeMedia(c.req.param('token')),
      file = c.req.param('file');
    if (file === 'master.m3u8') {
      c.header('Content-Type', contentType);
      return c.body(
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000\nindex.m3u8\n',
      );
    }
    if (file === 'index.m3u8' || file === '480p.m3u8') {
      const playlist =
        file === 'index.m3u8' ? media.playlist : media.lowPlaylist;
      if (!playlist) throw new ApiError(404, 'NOT_FOUND', '该清晰度暂不可用');
      c.header('Content-Type', contentType);
      return c.body(mediaPlaylist(playlist));
    }
    if (file === 'key') {
      await rateLimit('media:key:' + media.id, 30, 60);
      c.header('Content-Type', 'application/octet-stream');
      const secret = mediaKey(media);
      const bytes = new Uint8Array(secret);
      secret.fill(0);
      return c.body(bytes);
    }
    throw new ApiError(404, 'NOT_FOUND', '资源不存在');
  }),
);

export const internalMedia = new Hono<{ Variables: Variables }>();
const gatewayAuthenticated = (value: string) => {
  const secret = process.env.GATEWAY_AUTH_SECRET_FILE
    ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
    : process.env.GATEWAY_AUTH_SECRET;
  if (!secret || !secretEqual(value, secret))
    throw new ApiError(403, 'FORBIDDEN', '访问被拒绝');
};
internalMedia.get('/device-revalidate', async (c) => {
  gatewayAuthenticated(c.req.header('x-gateway-secret') ?? '');
  const id = uuid.parse(c.req.query('session'));
  const version = uuid.parse(c.req.query('version'));
  await budget('media:protected', 4, () =>
    revalidateProtectedPlayback(id, version),
  );
  return c.body(null, 204, { 'Cache-Control': 'no-store' });
});
internalMedia.get('/authorize', async (c) => {
  try {
    return await budget('media', 4, async () => {
      const started = performance.now();
      gatewayAuthenticated(c.req.header('x-gateway-secret') ?? '');
      const path = c.req.header('x-original-uri') ?? '';
      const match = /^\/media\/([a-f0-9]{64})\/(seg\d{5}\.ts)$/.exec(path);
      if (!match) throw new ApiError(403, 'FORBIDDEN', '访问被拒绝');
      const file = match[2] ?? '';
      const media = await authorizeMedia(match[1] ?? '', file);
      await rateLimit(
        'media:segment:' + media.id,
        Number(process.env.MEDIA_SEGMENTS_PER_MINUTE ?? 240),
        60,
      );
      c.header('X-Media-Upstream', await segmentUpstream(media, file));
      c.header('X-Media-Resource', media.versionId + '/' + file);
      c.header('X-Media-Auth-Ms', (performance.now() - started).toFixed(1));
      return c.body(null, 204);
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      c.header('X-Media-Deny', '429');
      c.header('X-Media-Retry', String(error.retryAfter));
      return c.body(null, 401);
    }
    throw error;
  }
});

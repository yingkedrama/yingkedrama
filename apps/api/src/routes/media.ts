import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { uuid } from '@shortvideo/contracts';
import { revalidateProtectedPlayback } from '../services/protected-playback';
import { rateLimit, RateLimitError } from '@shortvideo/runtime';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import { hlsMaster, hlsStartSegment } from '@shortvideo/runtime/hls';
import {
  authorizeMedia,
  mediaKey,
  mediaPlaylist,
  nextEpisodeWarm,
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
    if (file === 'master.m3u8' || file === 'master-low.m3u8') {
      c.header('Content-Type', contentType);
      return c.body(hlsMaster(media.variantRates, file === 'master-low.m3u8'));
    }
    if (file === 'index.m3u8' || file === '480p.m3u8') {
      const playlist =
        file === 'index.m3u8' ? media.playlist : media.lowPlaylist;
      if (!playlist) throw new ApiError(404, 'NOT_FOUND', '该清晰度暂不可用');
      const body = mediaPlaylist(playlist);
      const warming =
        media.userId !== null &&
        c.req.header('x-media-warm') === '1' &&
        trustedGateway(c.req.header('x-gateway-secret') ?? '');
      const start = warming ? hlsStartSegment(body, media.positionMs) : null;
      if (start) {
        const upstream = await segmentUpstream(media, start).catch(() => null);
        if (upstream) {
          c.header('X-Media-Next-Upstream', upstream);
          c.header('X-Media-Next-Resource', media.versionId + '/' + start);
        }
      }
      c.header('Content-Type', contentType);
      return c.body(body);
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

mediaRoutes.get('/:token/prepare/:quality/:episode', async (c) =>
  budget('media:prepare', 1, async () => {
    gatewayAuthenticated(c.req.header('x-gateway-secret') ?? '');
    const quality = c.req.param('quality');
    if (quality !== '480p' && quality !== '720p') return c.body(null, 404);
    const expected = uuid.parse(c.req.param('episode'));
    const media = await authorizeMedia(c.req.param('token'));
    if (!media.userId) return c.body(null, 403);
    await rateLimit('media:prepare:' + media.id, 3, 60);
    const target = await nextEpisodeWarm(media, quality === '480p', expected);
    if (target) {
      c.header('X-Media-Next-Upstream', target.upstream);
      c.header('X-Media-Next-Resource', target.resource);
    }
    return c.body(null, 204);
  }),
);

export const internalMedia = new Hono<{ Variables: Variables }>();
function trustedGateway(value: string) {
  const secret = process.env.GATEWAY_AUTH_SECRET_FILE
    ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
    : process.env.GATEWAY_AUTH_SECRET;
  return !!secret && secretEqual(value, secret);
}
const gatewayAuthenticated = (value: string) => {
  if (!trustedGateway(value))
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
      const next =
        c.req.header('x-media-warm') === '1' ? media.nextSegment : null;
      const [upstream, nextUpstream] = await Promise.all([
        segmentUpstream(media, file),
        next ? segmentUpstream(media, next).catch(() => null) : null,
      ]);
      c.header('X-Media-Upstream', upstream);
      c.header('X-Media-Resource', media.versionId + '/' + file);
      if (next && nextUpstream) {
        c.header('X-Media-Next-Upstream', nextUpstream);
        c.header('X-Media-Next-Resource', media.versionId + '/' + next);
      }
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

import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  appReleaseInput,
  appReleasePublishInput,
  uuid,
} from '@shortvideo/contracts';
import { digest, rateLimit } from '@shortvideo/runtime';
import type { Variables } from './admin';
import * as release from '../services/app-releases';
import { listReleases } from '../repositories/app-releases';
import { uploadRelayUrl } from '../services/upload-relay';
import { ApiError } from '../errors';
import { retryReleaseNotification } from '../services/app-release-notifications';
import { updatePushConfiguration } from '../adapters/update-push';
export const adminAppReleases = new Hono<{ Variables: Variables }>();
adminAppReleases.use('*', async (c, next) => {
  release.requireReleaseAdmin(c.get('session').actor);
  await next();
});
adminAppReleases.get('/', async (c) => c.json(await listReleases()));
adminAppReleases.get('/notifications/configuration', (c) =>
  c.json({ configured: updatePushConfiguration() !== null }),
);
adminAppReleases.post('/:id/notifications/retry', async (c) => {
  await rateLimit('release:notification:' + c.get('session').actor.id, 5, 60);
  const input = z
    .object({ rowVersion: z.string().regex(/^[1-9]\d{0,17}$/) })
    .strict()
    .parse(await c.req.json());
  return c.json(
    await retryReleaseNotification(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      input.rowVersion,
    ),
  );
});
adminAppReleases.post('/', async (c) => {
  await rateLimit('release:create:' + c.get('session').actor.id, 5, 3600);
  return c.json(
    await release.createRelease(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.header('idempotency-key')),
      appReleaseInput.parse(await c.req.json()),
    ),
    201,
  );
});
adminAppReleases.get('/:id/parts/:part', async (c) => {
  const id = uuid.parse(c.req.param('id')),
    part = z.coerce.number().int().min(1).max(22).parse(c.req.param('part'));
  await release.releaseUploadTarget(c.get('session').actor, id, part);
  const url = await uploadRelayUrl(
    getCookie(c, 'yk_admin') ?? '',
    id,
    part,
    'app',
  );
  if (!url)
    throw new ApiError(503, 'UPLOAD_RELAY_REQUIRED', '请先配置统一上传网关');
  return c.json({ url });
});
adminAppReleases.post('/:id/complete', async (c) =>
  c.json(
    await release.completeRelease(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
    ),
  ),
);
adminAppReleases.patch('/:id', async (c) =>
  c.json(
    await release.publishRelease(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      appReleasePublishInput.parse(await c.req.json()),
    ),
  ),
);
export const appUpdateRoutes = new Hono<{ Variables: Variables }>();
appUpdateRoutes.get('/check', async (c) => {
  c.header('Cache-Control', 'no-store');
  await rateLimit('app-update:ip:' + digest(c.get('remote')), 30, 60);
  const input = z
    .object({
      versionCode: z.coerce.number().int().min(1).max(2147483647),
      sdk: z.coerce.number().int().min(23).max(100),
      channel: z.literal('direct_android'),
    })
    .strict()
    .parse(c.req.query());
  return c.json(await release.checkUpdate(input.versionCode, input.sdk));
});
appUpdateRoutes.get('/store', async (c) => {
  c.header('Cache-Control', 'no-store');
  await rateLimit('app-update:ip:' + digest(c.get('remote')), 30, 60);
  const { channel, versionCode } = z
    .object({
      channel: z.enum(['app_store', 'google_play']),
      versionCode: z.coerce.number().int().min(1).max(2147483647),
    })
    .strict()
    .parse(c.req.query());
  return c.json(release.checkStoreUpdate(channel, versionCode));
});

adminAppReleases.delete('/:id', async (c) =>
  c.json(
    await release.cancelRelease(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      z
        .object({ rowVersion: z.string().regex(/^[1-9]\d{0,17}$/) })
        .strict()
        .parse(await c.req.json()).rowVersion,
    ),
  ),
);

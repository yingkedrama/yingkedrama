import { publishDueEpisodes } from '../services/content';
import { Hono } from 'hono';
import { z } from 'zod';
import { uuid } from '@shortvideo/contracts';
import { rateLimit, storage } from '@shortvideo/runtime';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { cleanupAppReleases } from '../services/app-release-cleanup';
import { cleanupExpiredUploads } from '../services/upload-cleanup';
import { backfillAssetImages } from '../services/asset-image-backfill';
import { dispatchReleaseNotifications } from '../services/app-release-notifications';

export const maintenance = new Hono();
maintenance.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET ?? '';
  if (
    secret.length < 32 ||
    !secretEqual(c.req.header('authorization') ?? '', 'Bearer ' + secret)
  )
    throw new ApiError(403, 'FORBIDDEN', '无权访问');
  await next();
});
maintenance.get('/storage/status', async (c) => {
  await rateLimit('maintenance:storage:status', 1, 60);
  return c.json(await storage.inspect());
});
maintenance.post('/storage/cors', async (c) => {
  await rateLimit('maintenance:storage', 1, 60);
  // Use only the site origins and buckets configured by the server.
  await storage.configureUploadCors();
  return c.json({ ok: true });
});
const backfillQuery = z.object({ after: uuid.optional() }).strict();
maintenance.on(['GET', 'POST'], '/cover-images', async (c) => {
  const { after } = backfillQuery.parse(c.req.query());
  const apply = c.req.method === 'POST';
  await rateLimit('maintenance:cover-images', 6, 60);
  const report = await budget('maintenance:cover-images', 1, () =>
    backfillAssetImages(after ?? null, apply, 2),
  );
  return c.json(report, report.failed.length ? 503 : 200);
});
maintenance.get('/publications', async (c) => {
  await rateLimit('maintenance:publications', 2, 60);
  return c.json(await publishDueEpisodes());
});
maintenance.get('/uploads', async (c) => {
  await rateLimit('maintenance:uploads', 1, 3600);
  const report = await cleanupExpiredUploads();
  const releases = await cleanupAppReleases();
  const notifications = await dispatchReleaseNotifications(null, 3);
  return c.json(
    { ...report, releases, notifications },
    report.pending || releases.pending ? 503 : 200,
  );
});
maintenance.on(['GET', 'POST'], '/app-update-notifications', async (c) => {
  await rateLimit('maintenance:app-update-notifications', 1, 60);
  return c.json(await dispatchReleaseNotifications(null, 3));
});

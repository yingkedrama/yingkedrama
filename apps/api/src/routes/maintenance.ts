import { Hono } from 'hono';
import { rateLimit, storage, env } from '@shortvideo/runtime';
import { secretEqual } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { cleanupAppReleases } from '../services/app-release-cleanup';
import { cleanupExpiredUploads } from '../services/upload-cleanup';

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
  // No caller-provided origin, bucket, credential or URL is accepted.
  await storage.configureUploadCors(env.ADMIN_ORIGIN);
  return c.json({ ok: true });
});
maintenance.get('/uploads', async (c) => {
  await rateLimit('maintenance:uploads', 1, 3600);
  const report = await cleanupExpiredUploads();
  const releases = await cleanupAppReleases();
  return c.json(
    { ...report, releases },
    report.pending || releases.pending ? 503 : 200,
  );
});

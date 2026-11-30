import { Hono } from 'hono';
import { rateLimit } from '@shortvideo/runtime';
import { secretEqual } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { cleanupExpiredUploads } from '../services/upload-cleanup';

export const maintenance = new Hono();
maintenance.get('/uploads', async (c) => {
  c.header('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET ?? '';
  if (
    secret.length < 32 ||
    !secretEqual(c.req.header('authorization') ?? '', 'Bearer ' + secret)
  )
    throw new ApiError(403, 'FORBIDDEN', '无权访问');
  await rateLimit('maintenance:uploads', 1, 3600);
  const report = await cleanupExpiredUploads();
  return c.json(report, report.pending ? 503 : 200);
});

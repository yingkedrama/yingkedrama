import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { RateLimitError } from '@shortvideo/runtime';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import { authorizeUploadRelay } from '../services/upload-relay';
import { ApiError } from '../errors';

export const internalUploads = new Hono();
internalUploads.get('/authorize', async (c) => {
  try {
    return await budget('upload:authorize', 4, async () => {
      const secret = process.env.GATEWAY_AUTH_SECRET_FILE
        ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
        : (process.env.GATEWAY_AUTH_SECRET ?? '');
      if (
        secret.length < 32 ||
        !secretEqual(c.req.header('x-gateway-secret') ?? '', secret)
      )
        throw new ApiError(403, 'FORBIDDEN', '访问被拒绝');
      const match = /^\/uploads\/([a-f0-9]{64})$/.exec(
        c.req.header('x-original-uri') ?? '',
      );
      if (!match) throw new ApiError(403, 'FORBIDDEN', '访问被拒绝');
      const target = await authorizeUploadRelay(
        match[1] ?? '',
        c.req.header('x-upload-length') ?? '',
        c.req.header('x-upload-origin') ?? '',
      );
      c.header('X-Upload-Upstream', target.url);
      c.header('X-Upload-Content-Type', target.contentType);
      c.header('Cache-Control', 'no-store');
      return c.body(null, 204);
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      c.header('X-Upload-Deny', '429');
      c.header('X-Upload-Retry', String(error.retryAfter));
      return c.body(null, 401);
    }
    if (
      error instanceof ApiError &&
      [400, 403, 404, 409].includes(error.status)
    )
      return c.body(null, 403);
    throw error;
  }
});

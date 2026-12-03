import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { budget, secretEqual } from '@shortvideo/runtime/security';
import { authorizeAsset } from '../services/asset-delivery';
import { ApiError } from '../errors';

export const internalAssets = new Hono();
internalAssets.get('/authorize', async (c) =>
  budget('asset:authorize', 4, async () => {
    const secret = process.env.GATEWAY_AUTH_SECRET_FILE
      ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
      : (process.env.GATEWAY_AUTH_SECRET ?? '');
    if (
      secret.length < 32 ||
      !secretEqual(c.req.header('x-gateway-secret') ?? '', secret)
    )
      throw new ApiError(403, 'FORBIDDEN', '访问被拒绝');
    const target = await authorizeAsset(c.req.header('x-original-uri') ?? '');
    c.header('X-Asset-Upstream', target.url);
    c.header('X-Asset-Content-Type', target.mimeType);
    if ('resource' in target) c.header('X-Asset-Resource', target.resource);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  }),
);

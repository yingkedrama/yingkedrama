import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { attachDatabasePool } from '@vercel/functions/db-connections';
import { pool } from '@shortvideo/database';
import { connectRuntime, redis, validateRuntime } from '@shortvideo/runtime';
import { materializePlatformSecrets } from '@shortvideo/runtime/platform-secrets';
import { vercelClientIp } from '@shortvideo/runtime/security';
import type { createApp } from './src/app';

// Separate from src/index.ts: Functions export fetch and never listen or start loops.
materializePlatformSecrets('api');
attachDatabasePool(pool);
let ready: Promise<ReturnType<typeof createApp>> | undefined;
async function application() {
  if (!ready) {
    ready = (async () => {
      validateRuntime('api');
      const { createApp } = await import('./src/app');
      const { initializeAuth } = await import('./src/services/auth');
      await initializeAuth();
      return createApp();
    })().catch((error: unknown) => {
      ready = undefined;
      throw error;
    });
  }
  return ready;
}
const server = new Hono();
server.get('/health', (c) => c.json({ status: 'ok' }));
server.all('*', async (c) => {
  try {
    const secret = process.env.GATEWAY_AUTH_SECRET_FILE
      ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
      : '';
    const remoteAddress = vercelClientIp(c.req.raw.headers, secret);
    const headers = new Headers(c.req.raw.headers);
    headers.delete('x-forwarded-for');
    const app = await application();
    // Reconnect after a suspended instance has lost its Redis connection.
    if (
      !/^\/payments\/(hooks|store)\//.test(c.req.path) &&
      redis.status !== 'ready'
    )
      await connectRuntime();
    return await app.fetch(new Request(c.req.raw, { headers }), {
      remoteAddress,
    });
  } catch {
    return c.json(
      {
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: '服务暂不可用，请稍后重试',
        },
      },
      503,
      { 'Cache-Control': 'no-store', 'Retry-After': '3' },
    );
  }
});
export default server;

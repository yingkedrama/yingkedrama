import { serve } from '@hono/node-server';
import { connectRuntime, closeRuntime } from '@shortvideo/runtime';
import { pool } from '@shortvideo/database';
import { createApp } from '../src/app';

const local = (value: string | undefined) =>
  !!value && new URL(value).hostname === '127.0.0.1';
if (
  !process.send ||
  !process.env.CACHE_NAMESPACE?.includes(':local-load:') ||
  !local(process.env.DATABASE_URL) ||
  !local(process.env.REDIS_URL)
)
  throw new Error(
    'Run this fixture through the checkout-scoped gateway smoke workflow',
  );
await connectRuntime();
const app = createApp();
const server = serve(
  {
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bindings) =>
      app.fetch(request, {
        remoteAddress: bindings.incoming.socket.remoteAddress ?? 'unknown',
      }),
  },
  ({ port }) => process.send?.(port),
);
process.once('disconnect', () => {
  if ('closeAllConnections' in server) server.closeAllConnections();
  server.close(() => void Promise.all([pool.end(), closeRuntime()]));
});

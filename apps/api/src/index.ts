import { publishDueEpisodes } from './services/content';
import { validateRuntime } from '@shortvideo/runtime';
import { serve } from '@hono/node-server';
import { env, connectRuntime, closeRuntime } from '@shortvideo/runtime';
import { pool } from '@shortvideo/database';
import { initializeAuth } from './services/auth';
import { createApp } from './app';
import { closeCommunityStreams } from './services/community';

validateRuntime('api');
await connectRuntime();
await pool.query('SELECT 1');
await initializeAuth();
const app = createApp();
const server = serve(
  {
    hostname: env.API_HOST,
    port: env.API_PORT,
    fetch: (request, bindings) =>
      app.fetch(request, {
        remoteAddress: bindings.incoming.socket.remoteAddress ?? 'local',
      }),
  },
  (info) => console.log(`API listening on http://${env.API_HOST}:${info.port}`),
);
const scheduleTimer = setInterval(() => {
  void publishDueEpisodes().catch(() =>
    console.error('Scheduled publication scan failed'),
  );
}, 30000);
scheduleTimer.unref();
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    clearInterval(scheduleTimer);
    closeCommunityStreams();
    server.close(() => {
      void Promise.all([pool.end(), closeRuntime()]).then(() =>
        process.exit(0),
      );
    });
  });

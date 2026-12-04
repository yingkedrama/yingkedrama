import { once } from 'node:events';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

export async function runLeaseLoad(media, segmentBytes) {
  const gatewaySecret = (
    await readFile(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8')
  ).trim();
  const child = fork(
    new URL('../apps/api/scripts/media-load-fixture.ts', import.meta.url),
    {
      execArgv: ['--import', 'tsx'],
      env: {
        ...process.env,
        CACHE_NAMESPACE:
          process.env.CACHE_NAMESPACE + ':local-load:' + randomUUID(),
        TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
      },
    },
  );
  try {
    const [port] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(() => {
        throw new Error('Local load API exited');
      }),
      wait(10000, [], { ref: false }),
    ]);
    if (!Number.isInteger(port))
      throw new Error('Local load API failed to start');
    let address = 0;
    const api = async (index) => {
      const request = ++address;
      const path = index % 5 === 0 ? '/home' : '/categories';
      return fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
        headers: {
          'x-forwarded-for':
            '198.18.' + (request >>> 8) + '.' + (request & 255),
          'x-gateway-secret': gatewaySecret,
        },
        signal: AbortSignal.timeout(5000),
      });
    };
    await (await api(0)).arrayBuffer();
    await (await api(1)).arrayBuffer();
    for (const qps of [100, 300, 600, 1000]) {
      const stats = {
        media: { latency: [], statuses: {}, bytes: 0, invalidMedia: {} },
        api: { latency: [], statuses: {}, bytes: 0 },
      };
      const inFlight = new Set();
      const begin = performance.now();
      const seconds = 5;
      const count = qps * seconds;
      for (let index = 0; index < count; ) {
        const budget = Math.min(
          count,
          Math.floor(((performance.now() - begin) * qps) / 1000) + 1,
        );
        for (; index < budget && inFlight.size < 512; index++) {
          const started = performance.now();
          const isMedia = index % 10 >= 3;
          const result = isMedia ? stats.media : stats.api;
          const task = Promise.resolve(isMedia ? media() : api(index))
            .then(async (response) => {
              let bytes = 0;
              if (response.body)
                for await (const chunk of response.body)
                  bytes += chunk.byteLength;
              result.bytes += bytes;
              if (
                isMedia &&
                response.status === 200 &&
                (bytes !== segmentBytes ||
                  response.headers.get('x-media-cache') !== 'HIT')
              ) {
                const reason = [
                  bytes,
                  response.headers.get('content-length'),
                  response.headers.get('x-media-cache'),
                ].join('/');
                result.invalidMedia[reason] =
                  (result.invalidMedia[reason] ?? 0) + 1;
              }
              result.statuses[response.status] =
                (result.statuses[response.status] ?? 0) + 1;
            })
            .catch(() => {
              result.statuses.transportError =
                (result.statuses.transportError ?? 0) + 1;
            })
            .finally(() => {
              result.latency.push(performance.now() - started);
              inFlight.delete(task);
            });
          inFlight.add(task);
        }
        if (index < count) await wait(3);
      }
      await Promise.all(inFlight);
      const measured = {};
      for (const [kind, result] of Object.entries(stats)) {
        result.latency.sort((a, b) => a - b);
        measured[kind] = {
          responses: result.latency.length,
          p95Ms: Number(
            result.latency[Math.ceil(result.latency.length * 0.95) - 1].toFixed(
              1,
            ),
          ),
          statuses: result.statuses,
          bytes: result.bytes,
          ...(result.invalidMedia ? { invalidMedia: result.invalidMedia } : {}),
        };
      }
      console.log(
        JSON.stringify({
          targetQps: qps,
          achievedQps: Math.round((count * 1000) / (performance.now() - begin)),
          ...measured,
        }),
      );
    }
  } finally {
    if (child.connected) child.disconnect();
  }
}

import type { EventEmitter } from 'node:events';

type Connection = EventEmitter & {
  readonly status: string;
  connect(): Promise<unknown>;
  ping(): Promise<unknown>;
};

// Concurrent Function invocations share one reconnect attempt. Offline commands
// remain disabled: callers wait for readiness or fail within the bounded wait.
export function createRedisConnector(client: Connection, timeoutMs = 3000) {
  let pending: Promise<void> | undefined;
  return (): Promise<void> => {
    if (pending) return pending;
    const attempt = (async () => {
      if (client.status === 'wait' || client.status === 'end') {
        await client.connect();
      } else if (client.status !== 'ready') {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            clearTimeout(timer);
            client.off('ready', ready);
            client.off('error', failed);
            client.off('end', ended);
          };
          const ready = () => {
            cleanup();
            resolve();
          };
          const failed = () => {
            cleanup();
            reject(new Error('Redis connection unavailable'));
          };
          const ended = () => failed();
          const timer = setTimeout(failed, timeoutMs);
          client.once('ready', ready);
          client.once('error', failed);
          client.once('end', ended);
          if (client.status === 'ready') ready();
        });
      }
      await client.ping();
    })().finally(() => {
      if (pending === attempt) pending = undefined;
    });
    pending = attempt;
    return attempt;
  };
}

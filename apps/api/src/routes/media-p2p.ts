import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  peerConsume,
  peerGrant,
  peerJoin,
  peerSignal,
} from '@shortvideo/contracts';
import { digest, rateLimit } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import type { Variables } from './admin';
import type { Identity } from '../services/identity';
import { identify } from '../services/identity';
import { actionProof } from '../services/verified-devices';
import * as p2p from '../services/media-p2p';
import { peerServiceEnabled } from '../services/media-p2p-config';
import { ApiError } from '../errors';

export const mediaP2p = new Hono<{
  Variables: Variables & { identity: Identity };
}>();
mediaP2p.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  const raw = c.req.header('authorization') ?? '';
  if (!peerServiceEnabled())
    throw new ApiError(404, 'P2P_UNAVAILABLE', '互传暂不可用');
  await budget('p2p:http', 8, async () => {
    await rateLimit('p2p:ip:' + digest(c.get('remote')), 480, 60);
    const identity = await identify(raw);
    c.set('identity', identity);
    await next();
  });
});
mediaP2p.post('/join', async (c) => {
  const identity = c.get('identity');
  await rateLimit('p2p:join:' + identity.userId, 15, 60);
  return c.json(
    await p2p.join(
      identity,
      c.req.header('authorization') ?? '',
      peerJoin
        .extend({ proof: actionProof.optional() })
        .parse(await c.req.json()),
    ),
  );
});
mediaP2p.get('/:peer/events', async (c) => {
  const p = await p2p.connection(
    z.uuid().parse(c.req.param('peer')),
    c.get('identity'),
    c.req.header('authorization') ?? '',
  );
  await rateLimit('p2p:stream:' + p.user, 12, 60);
  const queue: string[] = [];
  let overflow = false;
  const cleanup = await p2p.listen(p, (msg) => {
    if (queue.length < 24) queue.push(msg);
    else overflow = true;
  });
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    const deadline = Date.now() + 34_000;
    let nextList = 0;
    stream.onAbort(cleanup);
    try {
      let ended = false;
      while (!stream.aborted && !ended && !overflow && Date.now() < deadline) {
        while (queue.length) {
          const message = queue.shift();
          if (message === undefined) break;
          await stream.writeSSE({ data: message });
          if (
            message === '{"type":"revoked"}' ||
            message === '{"type":"reset"}'
          ) {
            ended = true;
            break;
          }
        }
        if (ended) break;
        if (Date.now() >= nextList) {
          let peers;
          try {
            peers = await budget('p2p:presence', 2, () => p2p.peerList(p));
          } catch (e) {
            await stream.writeSSE({
              data: JSON.stringify({
                type:
                  e instanceof ApiError && e.status === 403
                    ? 'revoked'
                    : 'reset',
              }),
            });
            break;
          }
          await stream.writeSSE({
            data: JSON.stringify({ type: 'peers', peers }),
          });
          nextList = Date.now() + 4_000;
        }
        await stream.sleep(120);
      }
    } finally {
      cleanup();
    }
  });
});
mediaP2p.post('/:peer/:action', async (c) => {
  const action = z
    .enum(['signal', 'grant', 'consume', 'leave'])
    .parse(c.req.param('action'));
  const p = await p2p.connection(
    z.uuid().parse(c.req.param('peer')),
    c.get('identity'),
    c.req.header('authorization') ?? '',
  );
  await rateLimit(
    'p2p:' + action + ':' + p.user,
    action === 'signal' ? 180 : 90,
    60,
  );
  if (action === 'leave') {
    await p2p.leave(p);
    return c.body(null, 204);
  }
  const data: unknown = await c.req.json();
  return budget('p2p:proof', 4, async () => {
    if (action === 'signal') {
      await p2p.signal(p, peerSignal.parse(data));
      return c.body(null, 204);
    }
    if (action === 'consume') {
      await p2p.consume(p, peerConsume.parse(data).ticket);
      return c.body(null, 204);
    }
    const { from, segment } = peerGrant.parse(data);
    return c.json(await p2p.grant(p, from, segment));
  });
});

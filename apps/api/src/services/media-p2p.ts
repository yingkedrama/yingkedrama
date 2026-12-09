import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { digest, key, redis } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import { ApiError } from '../errors';
import { eligiblePeers, segmentDigests } from '../repositories/media-p2p';
import type { PeerPlayback } from '../repositories/media-p2p';
import type { Identity } from './identity';
import { peerServiceEnabled, peerSigningKey } from './media-p2p-config';
import { transaction } from '@shortvideo/database';
import {
  consumeDeviceChallenge,
  deviceForSession,
  verifyDeviceAction,
} from './verified-devices';
import type { DeviceActionProof } from './verified-devices';

type Quality = '480p' | '720p';
export interface Presence extends PeerPlayback {
  peer: string;
  room: string;
  quality: Quality;
  upload: boolean;
}
export interface Ticket {
  v: 1;
  id: string;
  room: string;
  from: string;
  to: string;
  segment: string;
  bytes: number;
  sha256: string;
  expires: number;
}
const expiresIn = 48;
const k = (s: string) => key('media-p2p:v1:' + s);
const base = (value: string | Buffer) =>
  Buffer.from(value).toString('base64url');
const denied = () => new ApiError(403, 'P2P_DENIED', '分片互传授权无效');
const unavailable = () =>
  new ApiError(404, 'P2P_UNAVAILABLE', '本分集暂不支持互传');

function allowed(p: PeerPlayback) {
  return peerServiceEnabled() && (p.access === 'free' || !!p.device);
}
function signer() {
  const key = peerSigningKey();
  if (!key) throw new ApiError(503, 'P2P_UNAVAILABLE', '互传暂不可用');
  return key;
}
const header = base(JSON.stringify({ alg: 'ES256', typ: 'media-p2p-v1' }));
export function signTicket(body: Ticket) {
  const payload = header + '.' + base(JSON.stringify(body));
  return (
    payload +
    '.' +
    base(
      sign('sha256', Buffer.from(payload), {
        key: signer(),
        dsaEncoding: 'ieee-p1363',
      }),
    )
  );
}
function decodeTicket(ticket: string): Ticket {
  const [head, payload, signature, surplus] = ticket.split('.');
  if (
    head !== header ||
    !payload ||
    !signature ||
    surplus !== undefined ||
    !verify(
      'sha256',
      Buffer.from(head + '.' + payload),
      {
        key: createPublicKey(signer()),
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(signature, 'base64url'),
    )
  )
    throw denied();
  const body = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as Ticket;
  if (body.v !== 1 || body.expires <= Date.now()) throw denied();
  return body;
}
function owner(p: PeerPlayback, auth: Identity, bearer: string) {
  return (
    p.user === auth.userId &&
    p.identity ===
      (auth.sessionId
        ? 'session:' + auth.sessionId
        : 'guest:' + digest(bearer.slice(7)))
  );
}
function matches(p: PeerPlayback | undefined, previous: Presence): boolean {
  return (
    !!p &&
    p.playback === previous.playback &&
    p.user === previous.user &&
    p.identity === previous.identity &&
    p.episode === previous.episode &&
    p.version === previous.version &&
    p.device === previous.device &&
    p.access === previous.access
  );
}
export async function join(
  auth: Identity,
  bearer: string,
  input: {
    playback: string;
    quality: Quality;
    upload: boolean;
    proof?: DeviceActionProof | undefined;
  },
) {
  if (!peerServiceEnabled()) throw unavailable();
  const [p] = await eligiblePeers([input.playback]);
  if (!p || !owner(p, auth, bearer)) throw denied();
  if (!allowed(p)) throw unavailable();
  if (p.access === 'paid') {
    if (!input.proof || !auth.sessionId) throw denied();
    const proof = input.proof;
    await consumeDeviceChallenge(proof.challenge, 'p2p', auth.sessionId);
    await transaction(async (db) => {
      const device = await deviceForSession(db, auth, proof);
      if (device.id !== p.device || device.platform !== 'android')
        throw denied();
      await verifyDeviceAction(
        db,
        device,
        proof,
        'p2p',
        [input.playback, input.quality, input.upload ? '1' : '0'].join(':'),
      );
    });
  }
  const count = input.quality === '480p' ? p.low : p.high;
  if (!count) throw unavailable();
  const segments = await segmentDigests(p.version, input.quality);
  const start = input.quality === '480p' ? 10000 : 0;
  if (
    segments.length !== count ||
    segments.some(
      (s, i) =>
        s.segment !== 'seg' + String(i + start).padStart(5, '0') + '.ts',
    )
  )
    throw unavailable();
  const publicKey = createPublicKey(signer())
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  const peer = randomUUID();
  // Opaque outside the API. Paid and free never share a room, even during a policy change.
  const room = digest(
    [p.access, p.episode, p.version, input.quality].join(':'),
  );
  const presence: Presence = {
    ...p,
    peer,
    room,
    quality: input.quality,
    upload: input.upload,
  };
  const current = k('active:' + p.playback);
  const old = (await redis.eval(
    "local prev=redis.call('GET',KEYS[1]); redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2]); return prev",
    1,
    current,
    peer,
    expiresIn,
  )) as string | null;
  if (old)
    await redis.publish(k('signal:' + old), JSON.stringify({ type: 'reset' }));
  await redis.set(k('peer:' + peer), JSON.stringify(presence), 'EX', expiresIn);
  await redis
    .multi()
    .zremrangebyscore(k('room:' + room), '-inf', Date.now())
    .zadd(k('room:' + room), Date.now() + expiresIn * 1000, peer)
    .zremrangebyrank(k('room:' + room), 0, -129)
    .expire(k('room:' + room), expiresIn)
    .exec();
  const stun = process.env.MEDIA_P2P_STUN ?? '';
  return {
    peer,
    room,
    version: p.version,
    publicKey,
    segments,
    stun: /^stun:[a-zA-Z0-9.-]+:[0-9]{1,5}$/.test(stun) ? stun : '',
  };
}
async function lookup(id: string): Promise<Presence | undefined> {
  const raw = await redis.get(k('peer:' + id));
  if (!raw) return undefined;
  const peer = JSON.parse(raw) as Presence;
  if ((await redis.get(k('active:' + peer.playback))) === id) return peer;
  return undefined;
}
export async function connection(id: string, auth: Identity, bearer: string) {
  const p = await lookup(id);
  if (!p || !allowed(p)) throw unavailable();
  if (!owner(p, auth, bearer)) throw denied();
  return p;
}
export async function peerList(p: Presence) {
  if (!allowed(p) || !(await lookup(p.peer))) throw unavailable();
  const [live] = await eligiblePeers([p.playback]);
  if (!matches(live, p)) throw denied();
  const ids = await redis.zrevrangebyscore(
    k('room:' + p.room),
    '+inf',
    Date.now(),
    'LIMIT',
    0,
    8,
  );
  const peers = await Promise.all(
    ids.filter((id) => id !== p.peer).map(lookup),
  );
  return peers
    .filter(
      (other): other is Presence =>
        !!other && other.room === p.room && other.user !== p.user,
    )
    .slice(0, 4)
    .map((other) => ({ peer: other.peer, upload: other.upload }));
}
export async function leave(p: Presence) {
  await redis
    .multi()
    .del(k('peer:' + p.peer))
    .zrem(k('room:' + p.room), p.peer)
    .publish(k('signal:' + p.peer), JSON.stringify({ type: 'reset' }))
    .exec();
}
export async function signal(
  p: Presence,
  input: { to: string; type: string; data: string },
) {
  const target = await lookup(input.to);
  if (!target || target.room !== p.room || target.user === p.user)
    throw denied();
  if (
    input.type === 'ice'
      ? !input.data.startsWith('candidate:')
      : !/^v=0[\r\n]/.test(input.data) ||
        /(?:^|\n)m=(?!application )/.test(input.data)
  )
    throw new ApiError(400, 'P2P_SIGNAL_INVALID', '互传协商数据无效');
  await checkPair(p, target);
  await redis.publish(
    k('signal:' + target.peer),
    JSON.stringify({
      type: input.type,
      from: p.peer,
      data: input.data,
    }),
  );
}
async function checkPair(to: Presence, from: Presence, segment?: string) {
  if (from.room !== to.room || to.user === from.user) throw denied();
  if (!allowed(to) || !allowed(from)) throw unavailable();
  const rows = await eligiblePeers([to.playback, from.playback], segment);
  const receiver = rows.find((row) => row.playback === to.playback);
  const sender = rows.find((row) => row.playback === from.playback);
  if (!receiver || !matches(receiver, to))
    throw new ApiError(403, 'P2P_REVOKED', '播放权限已失效');
  if (!matches(sender, from))
    throw new ApiError(409, 'P2P_PEER_UNAVAILABLE', '对端不可用');
  return receiver;
}
export async function grant(to: Presence, fromId: string, segment: string) {
  const from = await lookup(fromId);
  if (!from || !from.upload || to.room !== from.room || to.user === from.user)
    throw new ApiError(409, 'P2P_PEER_UNAVAILABLE', '对端不可用');
  const p = await checkPair(to, from, segment);
  if (
    segment >= 'seg10000.ts' !== (to.quality === '480p') ||
    !p.sha256 ||
    !p.bytes ||
    p.bytes > 8_388_608
  )
    throw unavailable();
  const body: Ticket = {
    v: 1,
    id: randomUUID(),
    room: to.room,
    from: from.peer,
    to: to.peer,
    segment,
    bytes: p.bytes,
    sha256: p.sha256,
    expires: Date.now() + 10_000,
  };
  return { ticket: signTicket(body) };
}
export async function consume(from: Presence, ticket: string) {
  const body = decodeTicket(ticket);
  if (!from.upload || body.from !== from.peer || body.room !== from.room)
    throw denied();
  const to = await lookup(body.to);
  if (!to) throw denied();
  await checkPair(to, from, body.segment);
  const milliseconds = body.expires - Date.now();
  if (
    milliseconds <= 0 ||
    !(await redis.eval(
      `if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2]
      or redis.call('EXISTS',KEYS[3],KEYS[4])~=2 then return 0 end
      if redis.call('SET',KEYS[5],'1','PX',ARGV[3],'NX') then return 1 end
      return 0`,
      5,
      k('active:' + from.playback),
      k('active:' + to.playback),
      k('peer:' + from.peer),
      k('peer:' + to.peer),
      k('spent:' + body.id),
      from.peer,
      to.peer,
      milliseconds,
    ))
  )
    throw denied();
}
type Listener = (message: string) => void;
const listeners = new Map<string, { p: Presence; set: Set<Listener> }>();
let sub: ReturnType<typeof redis.duplicate> | undefined;
let starting: Promise<void> | undefined;
let streams = 0;
export async function listen(p: Presence, cb: Listener) {
  if (streams >= 24) throw new ApiError(503, 'P2P_UNAVAILABLE', '互传暂不可用');
  streams++;
  try {
    if (!starting && sub?.status !== 'ready') {
      const client = redis.duplicate({
        autoResubscribe: false,
        retryStrategy: () => null,
      });
      sub = client;
      client.on('error', () => {});
      client.on(
        'pmessage',
        (_pattern: string, channel: string, message: string) => {
          for (const listener of listeners.get(channel)?.set ?? [])
            listener(message);
          const prefix = k('revoke:');
          if (channel.startsWith(prefix)) {
            const kind = channel.slice(prefix.length);
            if (
              !['user', 'identity', 'episode', 'drama', 'playback'].includes(
                kind,
              )
            )
              return;
            const affected = [...listeners.values()].filter(
              ({ p }) =>
                p[
                  kind as 'user' | 'identity' | 'episode' | 'drama' | 'playback'
                ] === message,
            );
            if (!affected.length) return;
            // A refund can leave another purchase grant in force.
            void budget('p2p:presence', 2, () =>
              eligiblePeers(affected.map(({ p }) => p.playback)),
            )
              .then((rows) => {
                for (const { p, set } of affected)
                  if (
                    !matches(
                      rows.find((row) => row.playback === p.playback),
                      p,
                    )
                  )
                    for (const listener of set) listener('{"type":"revoked"}');
              })
              .catch(() => {
                for (const { set } of affected)
                  for (const listener of set) listener('{"type":"reset"}');
              });
          }
        },
      );
      client.once('end', () => {
        if (sub !== client) return;
        sub = undefined;
        for (const entry of listeners.values())
          for (const listener of entry.set) listener('{"type":"reset"}');
      });
      starting = client
        .connect()
        .then(async () => {
          await client.psubscribe(k('signal:*'), k('revoke:*'));
        })
        .catch((error: unknown) => {
          client.disconnect();
          throw error;
        })
        .finally(() => {
          starting = undefined;
        });
    }
    await starting;
    const channel = k('signal:' + p.peer);
    const set = listeners.get(channel)?.set ?? new Set<Listener>();
    set.add(cb);
    listeners.set(channel, { p, set });
    return () => {
      if (set.delete(cb)) streams--;
      if (!set.size && listeners.get(channel)?.set === set)
        listeners.delete(channel);
      if (streams === 0 && sub) {
        const client = sub;
        sub = undefined;
        client.disconnect();
      }
    };
  } catch (error) {
    streams--;
    throw error;
  }
}

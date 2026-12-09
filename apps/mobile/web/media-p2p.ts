import Hls from 'hls.js';
import type {
  FragmentLoaderContext,
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
} from 'hls.js';

export type P2pOptions = {
  base: string;
  token: string | (() => string);
  playback: string;
  enabled: () => boolean;
  uploading: () => boolean;
};
type Segment = { segment: string; bytes: number; sha256: string };
type Room = {
  peer: string;
  room: string;
  publicKey: string;
  stun: string;
  segments: Segment[];
};
type Ticket = {
  v: number;
  room: string;
  to: string;
  from: string;
  segment: string;
  bytes: number;
  sha256: string;
  expires: number;
};
type Peer = {
  id: string;
  pc: RTCPeerConnection;
  dc?: RTCDataChannel;
  upload: boolean;
  sending: boolean;
  receiving?:
    | {
        data: Uint8Array<ArrayBuffer>;
        bytes: number;
        done: (bytes: ArrayBuffer | null) => void;
      }
    | undefined;
  ice: RTCIceCandidateInit[];
};
const cap = 8 * 1024 * 1024;
const b64 = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
    c.charCodeAt(0),
  );
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
async function validBytes(data: ArrayBuffer, expected: Segment) {
  return (
    data.byteLength === expected.bytes &&
    hex(await crypto.subtle.digest('SHA-256', data)) === expected.sha256
  );
}

export class WebPeers {
  private room: Room | undefined;
  private verifyKey: CryptoKey | undefined;
  private root = new AbortController();
  private roomAbort: AbortController | undefined;
  private peers = new Map<string, Peer>();
  private segments = new Map<string, Segment>();
  private cache = new Map<string, ArrayBuffer>();
  private cacheBytes = 0;
  private quality: string | undefined;
  private upload = false;
  private joinedAt = 0;
  private failedAt = 0;
  constructor(private options: P2pOptions) {}
  private token() {
    return typeof this.options.token === 'string'
      ? this.options.token
      : this.options.token();
  }

  private async api(
    path: string,
    body: object | undefined,
    signal: AbortSignal,
  ) {
    const token = this.token();
    const response = await fetch(this.options.base + '/media-p2p' + path, {
      method: body ? 'POST' : 'GET',
      signal,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw Error('P2P request failed');
    return response;
  }
  tune(quality: '480p' | '720p') {
    if (
      this.root.signal.aborted ||
      !this.token() ||
      !globalThis.RTCPeerConnection ||
      !globalThis.crypto?.subtle ||
      typeof AbortSignal.any !== 'function' ||
      typeof AbortSignal.timeout !== 'function'
    )
      return;
    const upload = this.options.uploading();
    if (!this.options.enabled()) {
      this.reset();
      return;
    }
    if (
      quality === this.quality &&
      upload === this.upload &&
      (Date.now() - this.joinedAt < 31_000 ||
        Date.now() - this.failedAt < 12_000)
    )
      return;
    this.reset();
    this.quality = quality;
    this.upload = upload;
    this.joinedAt = Date.now();
    const abort = new AbortController();
    this.roomAbort = abort;
    void (async () => {
      const room = (await (
        await this.api(
          '/join',
          { playback: this.options.playback, quality, upload },
          abort.signal,
        )
      ).json()) as Room;
      const key = await crypto.subtle.importKey(
        'spki',
        b64(room.publicKey),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      );
      if (abort.signal.aborted) return;
      this.room = room;
      this.verifyKey = key;
      this.segments = new Map(room.segments.map((s) => [s.segment, s]));
      const events = await this.api(
        '/' + room.peer + '/events',
        undefined,
        abort.signal,
      );
      const reader = events.body?.getReader();
      if (!reader) throw Error('No signal stream');
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (!abort.signal.aborted) {
          const result = await reader.read();
          if (result.done) break;
          buffer += decoder.decode(result.value, { stream: true });
          if (buffer.length > 50_000) throw Error('Signal too large');
          let end = buffer.indexOf('\n\n');
          while (end !== -1) {
            const data = buffer
              .slice(0, end)
              .split('\n')
              .find((line) => line.startsWith('data: '));
            buffer = buffer.slice(end + 2);
            if (data)
              await this.signal(JSON.parse(data.slice(6)), room, abort.signal);
            end = buffer.indexOf('\n\n');
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    })()
      .catch(() => {
        if (!abort.signal.aborted) this.failedAt = Date.now();
      })
      .finally(() => {
        if (!abort.signal.aborted) this.reset();
      });
  }

  private async signal(
    event: {
      type: string;
      peers?: { peer: string; upload: boolean }[];
      from?: string;
      data?: string;
    },
    room: Room,
    abort: AbortSignal,
  ) {
    if (abort.aborted) return;
    if (event.type === 'reset' || event.type === 'revoked') {
      this.reset();
      return;
    }
    if (event.type === 'peers') {
      const roster = event.peers ?? [];
      for (const [id, p] of this.peers)
        if (!roster.some((row) => row.peer === id)) this.drop(p);
      for (const entry of roster) {
        const existing = this.peers.get(entry.peer);
        if (existing) {
          existing.upload = entry.upload;
          continue;
        }
        if (
          this.peers.size >= 2 ||
          room.peer > entry.peer ||
          !(entry.upload || this.upload)
        )
          continue;
        const p = this.makePeer(entry.peer, entry.upload, room, abort);
        this.attach(p, p.pc.createDataChannel('ciphertext'), room, abort);
        try {
          const offer = await p.pc.createOffer();
          await p.pc.setLocalDescription(offer);
          await this.emit(room, p.id, 'offer', offer.sdp ?? '', abort);
        } catch {
          this.drop(p);
        }
      }
      return;
    }
    const id = event.from;
    if (!id || !event.data) return;
    let p = this.peers.get(id);
    if (
      !p &&
      (event.type === 'offer' || event.type === 'ice') &&
      this.peers.size < 2
    )
      p = this.makePeer(id, true, room, abort);
    if (!p) return;
    try {
      if (event.type === 'ice') {
        const ice = { candidate: event.data, sdpMLineIndex: 0 };
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(ice);
        else if (p.ice.length < 24) p.ice.push(ice);
      } else if (event.type === 'offer' || event.type === 'answer') {
        await p.pc.setRemoteDescription({ type: event.type, sdp: event.data });
        for (const ice of p.ice.splice(0))
          await p.pc.addIceCandidate(ice).catch(() => {});
        if (event.type === 'offer') {
          const answer = await p.pc.createAnswer();
          await p.pc.setLocalDescription(answer);
          await this.emit(room, id, 'answer', answer.sdp ?? '', abort);
        }
      }
    } catch {
      this.drop(p);
    }
  }
  private emit(
    room: Room,
    to: string,
    type: string,
    data: string,
    signal: AbortSignal,
  ) {
    return this.api('/' + room.peer + '/signal', { to, type, data }, signal);
  }
  private makePeer(
    id: string,
    upload: boolean,
    room: Room,
    abort: AbortSignal,
  ) {
    const pc = new RTCPeerConnection({
      iceServers: room.stun ? [{ urls: room.stun }] : [],
    });
    const p: Peer = { id, pc, upload, sending: false, ice: [] };
    this.peers.set(id, p);
    const candidates: string[] = [];
    let described = false;
    pc.onicecandidate = (e) => {
      const candidate = e.candidate?.candidate;
      if (
        !candidate?.startsWith('candidate:') ||
        / typ relay(?: |$)/.test(candidate)
      )
        return;
      if (described)
        void this.emit(room, id, 'ice', candidate, abort).catch(() => {});
      else if (candidates.length < 24) candidates.push(candidate);
    };
    // Early ICE candidates may arrive before SDP; the remote side queues them.
    pc.onsignalingstatechange = () => {
      if (!pc.localDescription) return;
      described = true;
      for (const candidate of candidates.splice(0))
        void this.emit(room, id, 'ice', candidate, abort).catch(() => {});
    };
    pc.ondatachannel = (e) => this.attach(p, e.channel, room, abort);
    pc.onconnectionstatechange = () => {
      if (['closed', 'failed', 'disconnected'].includes(pc.connectionState))
        this.drop(p);
    };
    return p;
  }
  private drop(p: Peer) {
    if (this.peers.get(p.id) !== p) return;
    this.peers.delete(p.id);
    p.receiving?.done(null);
    p.dc?.close();
    p.pc.close();
  }
  private async ticket(value: string): Promise<Ticket> {
    const [head, body, sig, extra] = value.split('.');
    if (
      value.length > 2048 ||
      !head ||
      !body ||
      !sig ||
      extra !== undefined ||
      !this.verifyKey ||
      !(await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        this.verifyKey,
        b64(sig),
        new TextEncoder().encode(head + '.' + body),
      ))
    )
      throw Error('Invalid ticket');
    const t = JSON.parse(new TextDecoder().decode(b64(body))) as Ticket;
    if (t.v !== 1 || t.expires <= Date.now() || t.room !== this.room?.room)
      throw Error('Expired ticket');
    return t;
  }
  private attach(p: Peer, dc: RTCDataChannel, room: Room, abort: AbortSignal) {
    if (dc.label !== 'ciphertext' || p.dc) {
      dc.close();
      return;
    }
    p.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onclose = () => this.drop(p);
    dc.onmessage = (e: MessageEvent<unknown>) => {
      if (abort.aborted) return;
      if (e.data instanceof ArrayBuffer) {
        const r = p.receiving;
        if (
          !r ||
          e.data.byteLength > 16_384 ||
          r.bytes + e.data.byteLength > r.data.byteLength
        ) {
          this.drop(p);
          return;
        }
        r.data.set(new Uint8Array(e.data), r.bytes);
        r.bytes += e.data.byteLength;
        if (r.bytes === r.data.byteLength) r.done(r.data.buffer);
      } else if (typeof e.data === 'string' && e.data.length <= 2100) {
        const raw = e.data;
        if (raw === 'miss') {
          p.receiving?.done(null);
          return;
        }
        if (!this.upload || !this.options.uploading() || p.sending) return;
        p.sending = true;
        void (async () => {
          const t = await this.ticket(raw);
          if (t.from !== room.peer || t.to !== p.id)
            throw Error('Peer mismatch');
          const buffered = this.cache.get(t.segment);
          if (!buffered || buffered.byteLength !== t.bytes) throw Error('Miss');
          if (!this.options.uploading()) throw Error('Upload disabled');
          await this.api('/' + room.peer + '/consume', { ticket: raw }, abort);
          for (let i = 0; i < buffered.byteLength; i += 16_384) {
            while (
              dc.bufferedAmount > 262_144 &&
              Date.now() < t.expires &&
              !abort.aborted
            )
              await new Promise<void>((resolve) => setTimeout(resolve, 15));
            if (
              abort.aborted ||
              Date.now() >= t.expires ||
              !this.options.uploading() ||
              dc.readyState !== 'open'
            )
              throw Error('Transfer interrupted');
            dc.send(buffered.slice(i, i + 16_384));
          }
        })()
          .catch(() => {
            if (dc.readyState === 'open') dc.send('miss');
          })
          .finally(() => {
            p.sending = false;
          });
      }
    };
  }
  async remember(segment: string, bytes: ArrayBuffer) {
    const room = this.room,
      expected = this.segments.get(segment);
    if (
      !room ||
      !expected ||
      this.cache.has(segment) ||
      !this.upload ||
      !this.options.uploading() ||
      bytes.byteLength > cap ||
      !(await validBytes(bytes, expected)) ||
      this.room !== room
    )
      return;
    while (this.cacheBytes + bytes.byteLength > cap || this.cache.size >= 12) {
      const first = this.cache.entries().next().value;
      if (!first) break;
      this.cache.delete(first[0]);
      this.cacheBytes -= first[1].byteLength;
    }
    this.cache.set(segment, bytes);
    this.cacheBytes += bytes.byteLength;
  }
  canRemember(segment: string) {
    return (
      this.segments.has(segment) && this.upload && this.options.uploading()
    );
  }
  async download(segment: string) {
    const room = this.room,
      expected = this.segments.get(segment);
    const p = Array.from(this.peers.values()).find(
      (peer) =>
        peer.upload && !peer.receiving && peer.dc?.readyState === 'open',
    );
    if (!room || !expected || !p?.dc || expected.bytes > cap) return null;
    const signal = AbortSignal.any([
      this.root.signal,
      this.roomAbort!.signal,
      AbortSignal.timeout(1500),
    ]);
    const dc = p.dc;
    const r = {
      data: new Uint8Array(expected.bytes),
      bytes: 0,
      done: (_value: ArrayBuffer | null) => {},
    };
    p.receiving = r;
    try {
      const { ticket } = (await (
        await this.api(
          '/' + room.peer + '/grant',
          { from: p.id, segment },
          signal,
        )
      ).json()) as { ticket: string };
      const t = await this.ticket(ticket);
      if (
        t.to !== room.peer ||
        t.from !== p.id ||
        t.segment !== segment ||
        t.bytes !== expected.bytes ||
        t.sha256 !== expected.sha256 ||
        signal.aborted
      )
        return null;
      const data = await new Promise<ArrayBuffer | null>((resolve) => {
        const abort = () => {
          this.drop(p);
          resolve(null);
        };
        signal.addEventListener('abort', abort, { once: true });
        r.done = (data) => {
          signal.removeEventListener('abort', abort);
          resolve(data);
        };
        dc.send(ticket);
      });
      if (
        !data ||
        !(await validBytes(data, expected)) ||
        signal.aborted ||
        Date.now() >= t.expires
      )
        return null;
      void this.remember(segment, data.slice(0)).catch(() => {});
      return data;
    } catch {
      return null;
    } finally {
      p.receiving = undefined;
    }
  }
  reset() {
    const room = this.room;
    this.room = undefined;
    this.roomAbort?.abort();
    for (const peer of this.peers.values()) this.drop(peer);
    this.cache.clear();
    this.cacheBytes = 0;
    this.segments.clear();
    if (room)
      void this.api(
        '/' + room.peer + '/leave',
        {},
        AbortSignal.timeout(1500),
      ).catch(() => {});
  }
  close() {
    this.root.abort();
    this.reset();
  }
}

export function peerLoader(
  peers: WebPeers,
  source: string,
  buffered: () => boolean,
) {
  const allowed = new URL(source, location.href);
  return class MediaPeerLoader implements Loader<FragmentLoaderContext> {
    private http: Loader<FragmentLoaderContext>;
    private closed = false;
    context: FragmentLoaderContext | null = null;
    get stats() {
      return this.http.stats;
    }
    constructor(config: HlsConfig) {
      this.http = new Hls.DefaultConfig.loader(
        config,
      ) as Loader<FragmentLoaderContext>;
    }
    abort() {
      this.closed = true;
      this.http.abort();
    }
    destroy() {
      this.closed = true;
      this.http.destroy();
    }
    getCacheAge() {
      return this.http.getCacheAge?.() ?? null;
    }
    getResponseHeader(name: string) {
      return this.http.getResponseHeader?.(name) ?? null;
    }
    load(
      context: FragmentLoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<FragmentLoaderContext>,
    ) {
      this.context = context;
      const url = new URL(context.url, allowed);
      const segment = url.pathname.split('/').pop() ?? '';
      const canUse =
        url.origin === allowed.origin &&
        url.pathname.slice(0, url.pathname.lastIndexOf('/')) ===
          allowed.pathname.slice(0, allowed.pathname.lastIndexOf('/')) &&
        !url.search &&
        /^seg[0-9]{5}\.ts$/.test(segment) &&
        !context.part &&
        !context.rangeEnd;
      const http = () => {
        if (this.closed) return;
        this.http.load(
          context,
          config,
          canUse
            ? {
                ...callbacks,
                onSuccess: (response, stats, ctx, network) => {
                  if (
                    response.data instanceof ArrayBuffer &&
                    peers.canRemember(segment)
                  )
                    void peers
                      .remember(segment, response.data.slice(0))
                      .catch(() => {});
                  callbacks.onSuccess(response, stats, ctx, network);
                },
              }
            : callbacks,
        );
      };
      if (!canUse || !buffered()) {
        http();
        return;
      }
      const start = performance.now();
      void (async () => {
        peers.tune(segment >= 'seg10000.ts' ? '480p' : '720p');
        return peers.download(segment);
      })().then((data) => {
        if (this.closed) return;
        if (!data) {
          http();
          return;
        }
        const stats = this.http.stats;
        stats.loading.start = start;
        stats.loading.first = start;
        stats.loading.end = performance.now();
        stats.loaded = stats.total = data.byteLength;
        callbacks.onSuccess(
          { url: context.url, data, code: 200 },
          stats,
          context,
          undefined,
        );
      }, http);
    }
  };
}

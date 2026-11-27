import { BlockList, isIP } from 'node:net';
import { createHash, timingSafeEqual } from 'node:crypto';

export function secretEqual(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}
export function normalizeIp(value: string): string | null {
  const address = value.trim().replace(/^\[([^\]]+)\](?::\d+)?$/, '$1');
  if (!isIP(address) || address.includes('%')) return null;
  if (address.toLowerCase().startsWith('::ffff:')) {
    const v4 = address.slice(7);
    if (isIP(v4) === 4) return v4;
  }
  if (isIP(address) === 6) {
    const normalized = new URL('http://[' + address + ']').hostname.slice(
      1,
      -1,
    );
    const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(normalized);
    if (mapped) {
      const n =
        parseInt(mapped[1] ?? '', 16) * 65536 + parseInt(mapped[2] ?? '', 16);
      return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    }
    return normalized;
  }
  return address;
}
export function trustedIp(address: string, cidrs: string): boolean {
  const ip = normalizeIp(address);
  if (!ip) return false;
  const list = new BlockList();
  for (const item of cidrs.split(',').filter(Boolean)) {
    const [network, prefix] = item.trim().split('/');
    const normalized = normalizeIp(network ?? '');
    if (!normalized) throw new Error('Invalid trusted proxy network');
    const family = isIP(normalized) === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) list.addAddress(normalized, family);
    else {
      const bits = Number(prefix);
      if (
        !/^\d+$/.test(prefix) ||
        bits <= 0 ||
        bits > (family === 'ipv4' ? 32 : 128)
      )
        throw new Error('Invalid trusted proxy prefix');
      list.addSubnet(normalized, bits, family);
    }
  }
  return list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}
export function clientIp(
  peer: string,
  forwarded: string | undefined,
  cidrs: string,
  authenticatedProxy: boolean,
): string {
  const remote = normalizeIp(peer) ?? 'unknown';
  if (
    !authenticatedProxy ||
    !trustedIp(remote, cidrs) ||
    !forwarded ||
    forwarded.length > 1024
  )
    return remote;
  const chain = forwarded.split(',').map(normalizeIp);
  if (chain.length > 16 || chain.some((ip) => ip === null)) return remote;
  let current = remote;
  for (let i = chain.length - 1; i >= 0 && trustedIp(current, cidrs); i--)
    current = chain[i] ?? remote;
  return current;
}
// Vercel overwrites its own client-IP header. Cross-project proxies use a
// separate address authenticated by our runtime secret, never a public XFF chain.
export function vercelClientIp(headers: Headers, secret: string): string {
  if (process.env.VERCEL !== '1')
    throw new Error('Vercel ingress is not active');
  const proxied = headers.get('x-gateway-client-ip');
  if (
    proxied &&
    secret.length >= 32 &&
    secretEqual(headers.get('x-gateway-secret') ?? '', secret)
  ) {
    const address = normalizeIp(proxied);
    if (!address) throw new Error('Invalid authenticated client address');
    return address;
  }
  const address = normalizeIp(headers.get('x-vercel-forwarded-for') ?? '');
  if (!address) throw new Error('Missing Vercel client address');
  return address;
}

export class CapacityError extends Error {
  constructor() {
    super('服务繁忙，请稍后重试');
  }
}
const active = new Map<string, number>();
export async function budget<T>(
  name: string,
  limit: number,
  work: () => Promise<T>,
): Promise<T> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000)
    throw new Error('Invalid concurrency budget');
  const count = active.get(name) ?? 0;
  if (count >= limit) throw new CapacityError();
  active.set(name, count + 1);
  try {
    return await work();
  } finally {
    active.set(name, (active.get(name) ?? 1) - 1);
  }
}
export async function limitedBody(
  request: Pick<Request, 'headers' | 'body'>,
  max = 524288,
  timeoutMs = 10000,
): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length') ?? 0) > max)
    throw new RangeError('BODY_TOO_LARGE');
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('BODY_TIMEOUT'));
      void reader.cancel().catch(() => {});
    }, timeoutMs);
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done) break;
      size += part.value.length;
      if (size > max) {
        void reader.cancel().catch(() => {});
        throw new RangeError('BODY_TOO_LARGE');
      }
      chunks.push(part.value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

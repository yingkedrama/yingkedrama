// No credentials, caller-selected origins, redirects, or public byte cache.
// The fixed upstream authorizes every request before its private cache is read.
const MAX_BYTES = 64 * 1024 * 1024;
const PATH =
  /^\/app-downloads\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/[0-9]{10}\/[a-f0-9]{64}$/;
const HOSTS = new Set([
  'hulaquan-apk-download.yingkedrama.workers.dev',
  'download.hulaquan.tv',
]);
const baseHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Download-Relay': 'cf',
};
function failure(status, head = false, retryAfter) {
  const headers = new Headers(baseHeaders);
  if (retryAfter) headers.set('Retry-After', retryAfter);
  return new Response(head ? null : 'Download unavailable', {
    status,
    headers,
  });
}
export async function relayApk(request, fetchUpstream = fetch) {
  const url = new URL(request.url);
  const head = request.method === 'HEAD';
  if (
    url.protocol !== 'https:' ||
    !HOSTS.has(url.host) ||
    url.search ||
    !PATH.test(url.pathname)
  )
    return failure(404, head);
  if (!['GET', 'HEAD'].includes(request.method)) return failure(405);
  const range = request.headers.get('Range');
  if (range && !/^bytes=(?:[0-9]{1,9}-[0-9]{0,9}|-[0-9]{1,9})$/.test(range))
    return failure(400, head);
  const headers = new Headers({
    'Accept-Encoding': 'identity',
    'User-Agent': 'Hulaquan-APK-Relay/1',
  });
  if (range) headers.set('Range', range);
  let upstream;
  try {
    upstream = await fetchUpstream('https://media.hulaquan.tv' + url.pathname, {
      method: request.method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15 * 60 * 1000),
      cf: { cacheTtl: 0, cacheEverything: false },
    });
  } catch {
    return failure(503, head);
  }
  async function reject(status, retryAfter) {
    await upstream.body?.cancel();
    return failure(status, head, retryAfter);
  }
  if (![200, 206].includes(upstream.status)) {
    const status = [400, 401, 403, 404, 416, 429].includes(upstream.status)
      ? upstream.status
      : 503;
    const retry = upstream.headers.get('Retry-After');
    return reject(
      status,
      status === 429 && /^\d{1,5}$/.test(retry ?? '') ? retry : undefined,
    );
  }
  const lengthText = upstream.headers.get('Content-Length') ?? '';
  const length = Number(lengthText);
  const encoding = upstream.headers.get('Content-Encoding');
  if (
    !/^\d+$/.test(lengthText) ||
    length < 1 ||
    length > MAX_BYTES ||
    (encoding && encoding !== 'identity')
  )
    return reject(503);
  const partial = upstream.headers.get('Content-Range');
  if (upstream.status === 206) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(partial ?? '');
    if (!range || !match) return reject(503);
    const [, startText, endText, totalText] = match;
    const start = Number(startText),
      end = Number(endText),
      total = Number(totalText);
    if (
      total > MAX_BYTES ||
      start > end ||
      end >= total ||
      end - start + 1 !== length
    )
      return reject(503);
  } else if (partial) return reject(503);
  const output = new Headers(baseHeaders);
  output.set('Content-Type', 'application/vnd.android.package-archive');
  output.set('Content-Length', String(length));
  output.set('Accept-Ranges', 'bytes');
  if (partial) output.set('Content-Range', partial);
  const etag = upstream.headers.get('ETag');
  if (/^"[a-f0-9]{32,64}(?:-\d{1,5})?"$/.test(etag ?? ''))
    output.set('ETag', etag);
  if (head) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.status, headers: output });
  }
  if (!upstream.body) return reject(503);
  // Workers derives Content-Length from FixedLengthStream, ignoring a manually
  // supplied length for ordinary transformed streams. Node uses the checked
  // standard-stream fallback below for the local behavioral tests.
  if (typeof FixedLengthStream === 'function') {
    const fixed = new FixedLengthStream(length);
    void upstream.body.pipeTo(fixed.writable).catch(() => {});
    return new Response(fixed.readable, {
      status: upstream.status,
      headers: output,
    });
  }
  let received = 0;
  const bounded = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > length)
        throw new Error('APK response exceeds approved length');
      controller.enqueue(chunk);
    },
    flush() {
      if (received !== length) throw new Error('Incomplete APK response');
    },
  });
  return new Response(upstream.body.pipeThrough(bounded), {
    status: upstream.status,
    headers: output,
  });
}
export default { fetch: (request) => relayApk(request) };

import { isIP } from 'node:net';
import { timingSafeEqual, createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';

export async function proxy(
  request: NextRequest,
  path: string[],
  admin: boolean,
) {
  if (
    path.some(
      (p) => !p || p === '.' || p === '..' || !/^[A-Za-z0-9_-]+$/.test(p),
    )
  )
    return Response.json(
      { error: { code: 'INVALID_PATH', message: '无效路径' } },
      { status: 400 },
    );
  if (Number(request.headers.get('content-length') ?? 0) > 524288)
    return Response.json(
      { error: { code: 'BODY_TOO_LARGE', message: '请求过大' } },
      { status: 413 },
    );
  const ingress = process.env.GATEWAY_AUTH_SECRET_FILE
    ? (await import('node:fs/promises'))
        .readFile(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8')
        .then((v) => v.trim())
    : Promise.resolve(process.env.GATEWAY_AUTH_SECRET ?? '');
  const secret = await ingress;
  const supplied = request.headers.get('x-gateway-secret') ?? '';
  const authentic =
    !!secret &&
    timingSafeEqual(
      createHash('sha256').update(secret).digest(),
      createHash('sha256').update(supplied).digest(),
    );
  const vercel = process.env.VERCEL === '1';
  if (process.env.NODE_ENV === 'production' && !authentic && !vercel)
    return Response.json(
      { error: { code: 'UNTRUSTED_PROXY', message: '请求来源无效' } },
      { status: 403 },
    );
  const origin = process.env.API_INTERNAL_URL;
  if (!origin)
    return Response.json(
      { error: { code: 'API_NOT_CONFIGURED', message: '业务服务尚未配置' } },
      { status: 503 },
    );
  if (vercel && !/^https:\/\/[^/]+$/.test(origin))
    return Response.json(
      {
        error: {
          code: 'API_NOT_CONFIGURED',
          message: '业务服务必须使用 HTTPS origin',
        },
      },
      { status: 503 },
    );
  const upstream = new URL(
    (admin ? '/admin/api/v1/' : '/api/v1/') + path.join('/'),
    origin,
  );
  upstream.search = request.nextUrl.search;
  const headers = new Headers();
  for (const name of [
    'content-type',
    'origin',
    'x-csrf-token',
    'idempotency-key',
    ...(admin ? ['cookie'] : ['authorization']),
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (vercel) {
    const client = authentic
      ? (request.headers.get('x-gateway-client-ip') ??
        request.headers.get('x-vercel-forwarded-for') ??
        '')
      : (request.headers.get('x-vercel-forwarded-for') ?? '');
    if (secret.length < 32 || !isIP(client))
      return Response.json(
        { error: { code: 'UNTRUSTED_PROXY', message: '请求来源无效' } },
        { status: 503 },
      );
    headers.set('x-gateway-secret', secret);
    headers.set('x-gateway-client-ip', client);
  } else if (authentic) {
    headers.set('x-gateway-secret', secret);
    headers.set(
      'x-forwarded-for',
      request.headers.get('x-forwarded-for') ?? '',
    );
  }
  try {
    const bytes = ['GET', 'HEAD'].includes(request.method)
      ? undefined
      : await readBody(request);
    if (bytes && bytes.byteLength > 524288)
      return Response.json(
        { error: { code: 'BODY_TOO_LARGE', message: '请求过大' } },
        { status: 413 },
      );
    const response = await fetch(upstream, {
      method: request.method,
      headers,
      ...(bytes ? { body: bytes } : {}),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(
        admin && /^app-releases\/[a-f0-9-]{36}\/complete$/.test(path.join('/'))
          ? 55000
          : 30000,
      ),
    });
    const resultHeaders = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type':
        response.headers.get('content-type') ?? 'application/json',
    });
    for (const name of ['x-request-id', 'retry-after']) {
      const value = response.headers.get(name);
      if (value) resultHeaders.set(name, value);
    }
    if (admin)
      for (const cookie of response.headers.getSetCookie())
        resultHeaders.append('Set-Cookie', cookie);
    return new Response(response.body, {
      status: response.status,
      headers: resultHeaders,
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'BODY_TIMEOUT')
      return Response.json(
        { error: { code: 'BODY_TIMEOUT', message: '请求读取超时' } },
        { status: 408 },
      );
    if (error instanceof RangeError)
      return Response.json(
        { error: { code: 'BODY_TOO_LARGE', message: '请求过大' } },
        { status: 413, headers: { 'Cache-Control': 'no-store' } },
      );
    return Response.json(
      {
        error: {
          code: 'API_UNAVAILABLE',
          message: '业务服务暂不可用，请稍后重试',
        },
      },
      {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '3' },
      },
    );
  }
}

async function readBody(request: Request): Promise<ArrayBuffer> {
  const reader = request.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('BODY_TIMEOUT'));
      void reader.cancel().catch(() => {});
    }, 10000);
  });
  try {
    for (;;) {
      const result = await Promise.race([reader.read(), deadline]);
      if (result.done) break;
      length += result.value.byteLength;
      if (length > 524288) {
        void reader.cancel().catch(() => {});
        throw new RangeError('Request too large');
      }
      chunks.push(result.value);
    }
    const body = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.length;
    }
    return body.buffer;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

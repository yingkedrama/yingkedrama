import { readFile } from 'node:fs/promises';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  creatorWebToken,
  creatorWorksQuery,
  creatorReportQuery,
  userLoginInput,
  creatorDramaQuery,
  creatorDramaSearch,
  creatorProductQuoteQuery,
  uuid,
  blobMultipartQuery,
  maxAvatarBodyBytes,
} from '@shortvideo/contracts';
import type { CreatorWebLogin } from '@shortvideo/contracts';
import {
  limitedBody,
  normalizeIp,
  secretEqual,
  vercelClientIp,
} from '@shortvideo/runtime/security';

import { coverOrigins } from './media-origins';

const prefix = '/api/v1/creator/';
const loginInput = userLoginInput.omit({ deviceLabel: true, guestToken: true });
const cache = { 'Cache-Control': 'private, no-store' };
const invalid = () => failure(400, 'INVALID_INPUT', '请核对填写内容后重试');
const loginRequired = () => failure(401, 'LOGIN_REQUIRED', '请登录创作者账号');
const unavailable = () =>
  failure(503, 'API_UNAVAILABLE', '服务暂不可用，请稍后重试');
const coverPreview =
  /^GET studio\/dramas\/[\da-f-]{36}\/covers\/(poster|ranking|featured|cp|source)$/;
const studioRoutes = [
  /^PATCH studio\/dramas\/[\da-f-]{36}\/episodes\/[\da-f-]{36}$/i,
  /^(GET|POST|PATCH) studio\/background$/,
  /^(GET|POST) studio\/publications$/,
  /^PATCH studio\/publications\/[a-f0-9-]{36}$/i,
  coverPreview,
  /^GET studio\/(categories|dramas)$/,
  /^POST studio\/dramas$/,
  /^(GET|PATCH) studio\/dramas\/[\da-f-]{36}$/i,
  /^POST studio\/dramas\/[\da-f-]{36}\/(episodes(?:\/batch)?|uploads|covers|archive)$/i,
  /^(GET|POST) studio\/dramas\/[\da-f-]{36}\/pricing$/i,
  /^POST studio\/dramas\/[\da-f-]{36}\/pricing\/[\da-f-]{36}\/withdraw$/i,
  /^GET studio\/dramas\/[\da-f-]{36}\/uploads\/[\da-f-]{36}\/parts\/\d{1,3}$/i,
  /^POST studio\/dramas\/[\da-f-]{36}\/uploads\/[\da-f-]{36}\/(complete|renew)$/i,
];

function failure(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: cache },
  );
}

function cookieName(secure: boolean) {
  return secure ? '__Host-yk_creator' : 'yk_creator';
}

function sessionCookie(
  response: NextResponse,
  secure: boolean,
  value: string,
  seconds: number,
) {
  response.cookies.set(cookieName(secure), value, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: seconds,
  });
  return response;
}

export async function portal(request: NextRequest, action: string) {
  const route = request.method + ' ' + action;
  const studio = studioRoutes.some((pattern) => pattern.test(route));
  switch (route) {
    case 'POST login':
    case 'POST logout':
    case 'POST avatar':
    case 'GET background':
    case 'GET avatar':
    case 'GET session':
    case 'GET export':
    case 'GET overview':
    case 'GET works':
      break;
    default:
      if (!studio) return failure(404, 'NOT_FOUND', '接口不存在');
  }

  try {
    const origin = new URL(
      process.env.CREATOR_WEB_ORIGIN ?? 'http://localhost:3001',
    );
    if (
      !['https:', 'http:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash ||
      (origin.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
    )
      return unavailable();
    const secure = origin.protocol === 'https:';
    if (
      request.method !== 'GET' &&
      request.headers.get('origin') !== origin.origin
    )
      return failure(403, 'ORIGIN_INVALID', '请求来源不受信任');

    const publicAction = action === 'login';
    const credential = request.cookies.get(cookieName(secure))?.value ?? '';
    if (!publicAction && !creatorWebToken.test(credential)) {
      if (action === 'logout')
        return sessionCookie(
          NextResponse.json({ ok: true }, { headers: cache }),
          secure,
          '',
          0,
        );
      return loginRequired();
    }

    const internal =
      process.env.CREATOR_API_INTERNAL_URL ??
      process.env.API_INTERNAL_URL ??
      (process.env.NODE_ENV === 'development' ? 'http://127.0.0.1:4017' : '');
    const upstream = new URL(internal);
    if (
      !['https:', 'http:'].includes(upstream.protocol) ||
      upstream.username ||
      upstream.password ||
      upstream.pathname !== '/' ||
      upstream.search ||
      upstream.hash
    )
      return unavailable();

    const headers = new Headers({ Accept: 'application/json' });
    if (!publicAction && route !== 'GET avatar' && route !== 'GET background')
      headers.set('authorization', 'Bearer ' + credential);
    if (secure || process.env.VERCEL === '1') {
      const secret = process.env.GATEWAY_AUTH_SECRET_FILE
        ? (await readFile(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8')).trim()
        : (process.env.GATEWAY_AUTH_SECRET ?? '');
      if (secret.length < 32) return unavailable();
      const vercel = process.env.VERCEL === '1';
      if (vercel && upstream.protocol !== 'https:') return unavailable();
      if (
        !vercel &&
        !secretEqual(request.headers.get('x-gateway-secret') ?? '', secret)
      )
        return failure(403, 'UNTRUSTED_PROXY', '请求来源不受信任');
      const ip = vercel
        ? vercelClientIp(request.headers, secret)
        : normalizeIp(request.headers.get('x-forwarded-for') ?? '');
      if (!ip) return unavailable();
      headers.set('x-gateway-secret', secret);
      headers.set('x-gateway-client-ip', ip);
      headers.set('x-forwarded-for', ip);
    }

    const avatarRead = route === 'GET avatar' || route === 'GET background';
    const avatarId = avatarRead
      ? uuid.safeParse(request.nextUrl.searchParams.get('id'))
      : undefined;
    if (avatarId && !avatarId.success) return invalid();
    const path =
      studio || ['works', 'overview', 'export'].includes(action)
        ? action
        : 'web/' + action;
    const url = new URL(
      avatarId?.success
        ? (action === 'background'
            ? '/api/v1/creator-backgrounds/'
            : '/api/v1/avatars/') + avatarId.data
        : prefix + path,
      upstream,
    );
    if (avatarRead) headers.set('Accept', 'image/webp');
    if (action === 'works' || action === 'overview' || action === 'export') {
      const query = Object.fromEntries(request.nextUrl.searchParams);
      const parsed = (
        action === 'works' ? creatorWorksQuery : creatorReportQuery
      ).safeParse(query);
      if (!parsed.success) return invalid();
      url.searchParams.set('days', String(parsed.data.days));
      if ('cursor' in parsed.data && typeof parsed.data.cursor === 'string')
        url.searchParams.set('cursor', parsed.data.cursor);
    }
    if (
      studio &&
      ((request.method === 'POST' &&
        action.endsWith('/uploads') &&
        [
          '?direct=1',
          '?direct=1&checksum=sha256',
          '?' + blobMultipartQuery,
        ].includes(request.nextUrl.search)) ||
        (request.nextUrl.search === '?direct=1' &&
          request.method === 'GET' &&
          /\/uploads\/[a-f0-9-]{36}\/parts\/\d{1,3}$/i.test(action)))
    ) {
      url.search = request.nextUrl.search;
    } else if (studio && request.nextUrl.search) {
      const schema =
        route === 'GET studio/dramas'
          ? creatorDramaSearch
          : route === 'GET studio/publications'
            ? creatorDramaQuery
            : request.method === 'GET' && action.endsWith('/pricing')
              ? creatorProductQuoteQuery
              : null;
      if (!schema) return invalid();
      const parsed = schema.safeParse(
        Object.fromEntries(request.nextUrl.searchParams),
      );
      if (!parsed.success) return invalid();
      if (
        'q' in parsed.data &&
        typeof parsed.data.q === 'string' &&
        parsed.data.q
      )
        url.searchParams.set('q', parsed.data.q);
      if ('status' in parsed.data && typeof parsed.data.status === 'string')
        url.searchParams.set('status', parsed.data.status);
      if (parsed.data.cursor)
        url.searchParams.set('cursor', parsed.data.cursor);
    }

    let body: BodyInit | undefined;
    if (publicAction) {
      const bytes = await limitedBody(request, 4096, 5000);
      const parsed = loginInput.safeParse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      );
      if (!parsed.success) return invalid();
      body = JSON.stringify(parsed.data);
      headers.set('content-type', 'application/json');
    } else if (route === 'POST avatar' || route === 'POST studio/background') {
      const type = request.headers.get('content-type');
      if (!type?.startsWith('multipart/form-data;')) return invalid();
      const bytes = await limitedBody(request, maxAvatarBodyBytes, 10000);
      body = new Uint8Array(bytes);
      headers.set('content-type', type);
    } else if (studio && request.method !== 'GET') {
      if (request.method === 'POST') {
        const key = uuid.safeParse(request.headers.get('idempotency-key'));
        if (!key.success) return invalid();
        headers.set('idempotency-key', key.data);
      }
      const maxBytes =
        /^PATCH studio\/dramas\/[a-f0-9-]{36}$/i.test(route) ||
        action.endsWith('/complete')
          ? 192 * 1024
          : action.endsWith('/episodes/batch')
            ? 64 * 1024
            : 32 * 1024;
      const bytes = await limitedBody(request, maxBytes, 5000);
      body = new TextDecoder().decode(bytes);
      headers.set('content-type', 'application/json');
    }

    const result = await fetch(url, {
      headers,
      method: request.method,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      ...(body === undefined ? {} : { body }),
    });
    if (result.ok && coverPreview.test(route)) {
      const { url: target } = (await result.json()) as { url?: unknown };
      const location = typeof target === 'string' ? URL.parse(target) : null;
      if (
        !location ||
        location.username ||
        location.password ||
        !coverOrigins().has(location.origin)
      )
        return unavailable();
      return NextResponse.redirect(location, {
        status: 307,
        headers: { ...cache, 'Referrer-Policy': 'no-referrer' },
      });
    }
    if (result.ok && action === 'login') {
      const data = (await result.json()) as CreatorWebLogin;
      const seconds = Math.floor(
        (Date.parse(data.expiresAt) - Date.now()) / 1000,
      );
      if (
        !creatorWebToken.test(data.accessToken) ||
        !Number.isFinite(seconds) ||
        seconds < 1 ||
        seconds > 43200
      )
        return unavailable();
      return sessionCookie(
        NextResponse.json(data.creator, { headers: cache }),
        secure,
        data.accessToken,
        seconds,
      );
    }
    if (action === 'logout' && (result.ok || result.status === 401)) {
      return sessionCookie(
        NextResponse.json({ ok: true }, { headers: cache }),
        secure,
        '',
        0,
      );
    }
    const outgoing = new Headers(cache);
    if (avatarRead && result.ok) {
      if (result.headers.get('Content-Type') !== 'image/webp')
        return unavailable();
      outgoing.set('Content-Type', 'image/webp');
      outgoing.set('X-Content-Type-Options', 'nosniff');
      outgoing.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new NextResponse(result.body, {
        status: result.status,
        headers: outgoing,
      });
    }
    outgoing.set('Content-Type', 'application/json');
    const retry = result.headers.get('retry-after');
    if (retry) outgoing.set('Retry-After', retry);
    const response = new NextResponse(result.body, {
      status: result.status,
      headers: outgoing,
    });
    return !publicAction && result.status === 401
      ? sessionCookie(response, secure, '', 0)
      : response;
  } catch (error) {
    if (error instanceof RangeError)
      return failure(413, 'BODY_TOO_LARGE', '请求过大');
    if (error instanceof Error && error.message === 'BODY_TIMEOUT')
      return failure(408, 'BODY_TIMEOUT', '请求读取超时');
    if (error instanceof SyntaxError) return invalid();
    return unavailable();
  }
}

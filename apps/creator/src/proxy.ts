import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { allowedOrigin, coverOrigins } from './lib/media-origins';

export function proxy(request: NextRequest) {
  const nonce = randomBytes(18).toString('base64');
  const uploadOrigins = new Set(
    [
      allowedOrigin(process.env.UPLOAD_RELAY_PUBLIC_BASE_URL),
      allowedOrigin(process.env.S3_PUBLIC_ENDPOINT),
      'https://vercel.com/api/blob/',
    ].filter(Boolean),
  );
  const policy = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", ...coverOrigins()].join(' '),
    ["connect-src 'self'", ...uploadOrigins].join(' '),
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export const config = {
  matcher: ['/((?!api/|_next/static|_next/image|brand.svg|favicon.ico).*)'],
};

import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

function origin(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(',').map((item) => {
    const url = new URL(item.trim());
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.origin !== item.trim()
    )
      throw new Error('Invalid administrator content origin');
    if (
      process.env.NODE_ENV === 'production' &&
      url.protocol !== 'https:' &&
      !['localhost', '127.0.0.1'].includes(url.hostname)
    )
      throw new Error('Administrator content origin requires HTTPS');
    return url.origin;
  });
}
export function proxy(request: NextRequest) {
  const nonce = randomBytes(18).toString('base64');
  const media = origin(process.env.MEDIA_PUBLIC_BASE_URL);
  const upload = origin(
    process.env.ADMIN_UPLOAD_ORIGINS ?? process.env.S3_PUBLIC_ENDPOINT,
  );
  const connect = new Set([
    ...media,
    ...upload,
    ...origin(process.env.S3_PUBLIC_ENDPOINT),
    'https://vercel.com/api/blob/',
  ]);
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${[...media, ...upload].join(' ')}`,
    `connect-src 'self' ${[...connect].join(' ')}`,
    `media-src 'self' blob: ${media.join(' ')}`,
    "worker-src 'self' blob:",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
export const config = {
  matcher: ['/((?!api/|_next/static|_next/image|favicon.ico).*)'],
};

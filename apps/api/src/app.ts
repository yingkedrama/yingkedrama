import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { ZodError } from 'zod';
import { redis, RateLimitError } from '@shortvideo/runtime';
import { readFileSync } from 'node:fs';
import {
  clientIp,
  secretEqual,
  CapacityError,
  limitedBody,
  budget,
} from '@shortvideo/runtime/security';
import { BusyError } from '@shortvideo/runtime/cache';
import { maxAvatarBodyBytes } from '@shortvideo/contracts';
import { admin } from './routes/admin';
import type { Variables } from './routes/admin';
import { mediaRoutes, internalMedia } from './routes/media';
import { publicApi } from './routes/public';
import { communityApi } from './routes/community';
import { mediaP2p } from './routes/media-p2p';
import { appUpdateRoutes } from './routes/app-releases';
import { ApiError } from './errors';
import { identityRoutes } from './routes/identity';
import { IdentityRateLimitError } from './services/identity-limits';
import { creatorRoutes } from './routes/creators';
import {
  commerceRoutes,
  paidQuoteCompletionRoutes,
  paymentHooks,
  storeHooks,
} from './routes/commerce';
import { paymentReturn } from './routes/payment-return';
import { delivery } from './adapters/delivery';
import type { CodeDelivery } from './adapters/delivery';
import { runtimeGateways } from './adapters/runtime-payments';
import { maintenance } from './routes/maintenance';
import { internalUploads } from './routes/upload-relay';
import { internalAssets } from './routes/asset-delivery';
import type { StoreGatewayFactory } from './adapters/stores';
import type { GatewaySource } from './adapters/payments';

export function createApp(
  options: {
    delivery?: CodeDelivery;
    gateways?: GatewaySource;
    storeGateways?: StoreGatewayFactory;
  } = {},
) {
  const gateways = options.gateways ?? runtimeGateways();
  const app = new Hono<{
    Variables: Variables;
    Bindings: { remoteAddress?: string };
  }>();
  app.use('*', secureHeaders());
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID());
    const secret = process.env.GATEWAY_AUTH_SECRET_FILE
      ? readFileSync(process.env.GATEWAY_AUTH_SECRET_FILE, 'utf8').trim()
      : (process.env.GATEWAY_AUTH_SECRET ?? '');
    c.set(
      'remote',
      clientIp(
        c.env?.remoteAddress ?? 'unknown',
        c.req.header('x-forwarded-for'),
        process.env.TRUSTED_PROXY_CIDRS ?? '',
        !!secret && secretEqual(c.req.header('x-gateway-secret') ?? '', secret),
      ),
    );
    c.header('X-Request-Id', c.get('requestId'));
    const rawPath = c.req.path;
    if (
      /\\|%5c|%00|%0[ad]|%2e|%2f/i.test(rawPath) ||
      /(^|\/)\.\.?(\/|$)/.test(rawPath)
    )
      throw new ApiError(400, 'INVALID_PATH', '无效路径');
    if ((c.req.header('range') ?? '').includes(','))
      throw new ApiError(400, 'INVALID_RANGE', '不支持多范围请求');
    const avatarUpload =
      c.req.method === 'POST' &&
      (rawPath === '/api/v1/auth/avatar' ||
        rawPath === '/api/v1/creator/studio/background' ||
        rawPath === '/api/v1/creator/web/avatar');
    const handle = async () => {
      if (!['GET', 'HEAD'].includes(c.req.method)) {
        try {
          const body = await limitedBody(
            c.req.raw,
            avatarUpload ? maxAvatarBodyBytes : undefined,
          );
          c.req.raw = new Request(c.req.raw, {
            body,
            duplex: 'half',
          } as RequestInit);
        } catch (error) {
          if (error instanceof Error && error.message === 'BODY_TIMEOUT')
            throw new ApiError(408, 'BODY_TIMEOUT', '请求读取超时');
          if (error instanceof RangeError)
            throw new ApiError(413, 'BODY_TOO_LARGE', '请求过大');
          throw error;
        }
      }
      await next();
    };
    if (c.req.path === '/health') await handle();
    else
      await budget(
        /^\/payments\/(hooks|store)\//.test(c.req.path)
          ? 'request:notify'
          : 'request:ordinary',
        /^\/payments\/(hooks|store)\//.test(c.req.path)
          ? 4
          : Number(process.env.API_MAX_CONCURRENT ?? 32),
        () => (avatarUpload ? budget('avatar:upload', 4, handle) : handle()),
      );
  });
  app.get('/health', (c) => c.json({ status: 'ok' }));
  app.route('/admin/api/v1', admin(gateways));
  app.route('/api/v1/auth', identityRoutes(options.delivery ?? delivery));
  app.route('/api/v1/creator', creatorRoutes(options.delivery ?? delivery));
  app.route(
    '/api/v1/commerce',
    commerceRoutes(gateways, options.storeGateways),
  );
  app.route('/payments/store', storeHooks(options.storeGateways));
  app.route('/payments/hooks', paymentHooks(gateways));
  app.route('/payments/return', paymentReturn);
  app.route('/api/v1/app-updates', appUpdateRoutes);
  app.route('/api/v1/community', communityApi);
  app.route('/api/v1/media-p2p', mediaP2p);
  app.route('/api/v1', publicApi);
  app.route('/media', mediaRoutes);
  app.route('/internal/media', internalMedia);
  app.route('/internal/uploads', internalUploads);
  app.route('/internal/assets', internalAssets);
  app.route('/internal/paid-media', paidQuoteCompletionRoutes(gateways));
  app.route('/internal/maintenance', maintenance);
  app.notFound((c) =>
    c.json(
      {
        error: { code: 'NOT_FOUND', message: '接口不存在' },
        requestId: c.get('requestId'),
      },
      404,
    ),
  );
  app.onError((error, c) => {
    const requestId = c.get('requestId');
    if (error instanceof RateLimitError) {
      c.header('Retry-After', String(error.retryAfter));
      if (error instanceof IdentityRateLimitError) {
        console.warn(
          JSON.stringify({
            requestId,
            code: 'RATE_LIMIT',
            limit: error.limit,
            retryAfter: error.retryAfter,
          }),
        );
        return c.json(
          {
            error: {
              code: 'RATE_LIMIT',
              message: error.message,
              retryAfter: error.retryAfter,
            },
            requestId,
          },
          429,
        );
      }
      return c.json(
        { error: { code: 'RATE_LIMIT', message: error.message }, requestId },
        429,
      );
    }
    if (error instanceof CapacityError) {
      c.header('Retry-After', '2');
      return c.json(
        { error: { code: 'BUSY', message: error.message }, requestId },
        503,
      );
    }
    if (error instanceof ApiError) {
      if (error.status === 429 || error.status === 503)
        c.header('Retry-After', '3');
      return c.json(
        { error: { code: error.code, message: error.message }, requestId },
        error.status,
      );
    }
    if (error instanceof ZodError)
      return c.json(
        {
          error: {
            code: 'INVALID_INPUT',
            message: error.issues[0]?.message ?? '输入无效',
          },
          requestId,
        },
        400,
      );
    if (error instanceof SyntaxError)
      return c.json(
        {
          error: { code: 'INVALID_JSON', message: '请求格式不正确' },
          requestId,
        },
        400,
      );
    if (error instanceof BusyError) {
      c.header('Retry-After', '2');
      return c.json(
        { error: { code: 'BUSY', message: error.message }, requestId },
        503,
      );
    }
    const code = Reflect.get(error, 'code');
    if (
      code === '23514' &&
      Reflect.get(error, 'constraint') === 'paid_media_transition_required'
    )
      return c.json(
        {
          error: {
            code: 'PAID_MEDIA_TRANSITION_REQUIRED',
            message: '请先准备并验收付费成片，再确认切换',
          },
          requestId,
        },
        409,
      );
    if (code === '23505')
      return c.json(
        {
          error: { code: 'DUPLICATE', message: '账号、集号或资源已存在' },
          requestId,
        },
        409,
      );
    if (code === '23503' || code === '23514')
      return c.json(
        {
          error: {
            code: 'INVALID_REFERENCE',
            message: '关联内容不存在或状态不允许此操作',
          },
          requestId,
        },
        409,
      );
    console.error(
      JSON.stringify({
        requestId,
        type: error.name,
        code: typeof code === 'string' ? code : 'DEPENDENCY_ERROR',
      }),
    );
    c.header('Retry-After', '3');
    return c.json(
      {
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: '服务暂不可用，请稍后重试',
        },
        requestId,
      },
      503,
    );
  });
  return app;
}

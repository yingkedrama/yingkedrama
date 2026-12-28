import { brand } from '../brand';
import { Hono } from 'hono';
import { budget } from '@shortvideo/runtime/security';
import { digest, rateLimit } from '@shortvideo/runtime';
import {
  creatorReportQuery,
  creatorWorksQuery,
  userLoginInput,
} from '@shortvideo/contracts';
import type { CreatorWebLogin, UserTokens } from '@shortvideo/contracts';
import type { Variables } from './admin';
import { identify, identityService, registered } from '../services/identity';
import { exportReport, overview, works } from '../services/creators';
import { profile, revokeSession } from '../repositories/identity';
import type { CodeDelivery } from '../adapters/delivery';
import { ApiError } from '../errors';
import { creatorStudioRoutes } from './creator-studio';
import { replaceAvatar } from '../services/avatars';

const authLimit = () => new ApiError(429, 'AUTH_LIMIT', '请求过于频繁');
const statsLimit = () =>
  new ApiError(429, 'RATE_LIMIT', '操作过于频繁，请稍后重试');
const deviceLabel = brand.name + '创作者平台';
const creatorRequired = () =>
  new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份');

function webLogin(session: UserTokens): CreatorWebLogin {
  return {
    accessToken: session.accessToken,
    expiresAt: session.expiresAt,
    creator: {
      id: session.user.id,
      displayName: session.user.displayName,
      avatarId: session.user.avatarId,
    },
  };
}

export function creatorRoutes(delivery: CodeDelivery) {
  const api = new Hono<{ Variables: Variables }>();
  const identity = identityService(delivery);
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  api.use('/web/*', async (c, next) => {
    if (!(await rateLimit('identity:ip:' + digest(c.get('remote')), 100, 60)))
      throw authLimit();
    await next();
  });
  for (const path of ['/web/challenge', '/web/phone'])
    api.post(path, () => {
      throw new ApiError(410, 'PHONE_AUTH_REMOVED', '请使用邮箱登录');
    });
  api.post('/web/login', async (c) => {
    const input = userLoginInput
      .omit({ deviceLabel: true, guestToken: true })
      .parse(await c.req.json());
    return c.json(
      webLogin(
        await identity.login(
          { ...input, deviceLabel },
          c.get('remote'),
          'creator_web',
        ),
      ),
    );
  });
  api.get('/web/session', async (c) => {
    const actor = await identify(c.req.header('authorization'), 'creator_web');
    const user = await profile(actor.userId);
    if (!user?.creatorEnabled) throw creatorRequired();
    return c.json({
      id: user.id,
      displayName: user.displayName,
      avatarId: user.avatarId,
    });
  });
  api.post('/web/avatar', async (c) => {
    const actor = await identify(c.req.header('authorization'), 'creator_web');
    return c.json(await replaceAvatar(actor, c.req.raw, true));
  });
  api.post('/web/logout', async (c) => {
    const actor = await identify(c.req.header('authorization'), 'creator_web');
    if (actor.sessionId) await revokeSession(actor.userId, actor.sessionId);
    return c.json({ ok: true });
  });
  api.get('/export', async (c) => {
    const { days } = creatorReportQuery.parse(c.req.query());
    const actor = await identify(c.req.header('authorization'), 'creator_web');
    if (!(await rateLimit('creator:export:' + actor.userId, 6, 60)))
      throw statsLimit();
    return budget('creator:export', 2, async () =>
      c.json(await exportReport(actor.userId, days)),
    );
  });
  api.get('/works', async (c) => {
    const input = creatorWorksQuery.parse(c.req.query());
    const actor = registered(
      await identify(c.req.header('authorization'), 'creator'),
    );
    if (!(await rateLimit('creator:works:' + actor.userId, 30, 60)))
      throw statsLimit();
    return c.json(
      await budget('creator:works', 2, () =>
        works(actor.userId, input.cursor ?? null, input.days),
      ),
    );
  });
  api.get('/overview', async (c) => {
    const input = creatorReportQuery.parse(c.req.query());
    const actor = registered(
      await identify(c.req.header('authorization'), 'creator'),
    );
    if (!(await rateLimit('creator:overview:' + actor.userId, 30, 60)))
      throw statsLimit();
    return c.json(
      await budget('creator:overview', 2, () =>
        overview(actor.userId, input.days),
      ),
    );
  });
  api.route('/studio', creatorStudioRoutes());
  return api;
}

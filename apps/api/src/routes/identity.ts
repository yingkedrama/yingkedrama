import { Hono } from 'hono';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import { rateLimit, digest } from '@shortvideo/runtime';
import { ApiError } from '../errors';
import {
  challengeInput,
  phoneChangeInput,
  registerInput,
  userLoginInput,
  phoneLoginInput,
  proofInput,
  password,
  uuid,
} from '@shortvideo/contracts';
import {
  identityService,
  identify,
  registered,
  refresh,
} from '../services/identity';
import type { Identity } from '../services/identity';
import type { CodeDelivery } from '../adapters/delivery';
import type { Variables } from './admin';
import * as repo from '../repositories/identity';
import { requireRow } from '../errors';
import {
  actionProof,
  deviceChallengePurpose,
  enrollment,
  enrollDevice,
  issueDeviceChallenge,
  listVerifiedDevices,
  removeVerifiedDevice,
} from '../services/verified-devices';
export function identityRoutes(delivery: CodeDelivery) {
  const api = new Hono<{ Variables: Variables & { identity: Identity } }>();
  const service = identityService(delivery);
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!(await rateLimit('identity:ip:' + digest(c.get('remote')), 100, 60)))
      throw new ApiError(429, 'AUTH_LIMIT', '请求过于频繁');
    await next();
  });
  api.post('/challenges', async (c) => {
    const input = challengeInput.parse(await c.req.json());
    const actor = !['register', 'reset', 'login'].includes(input.purpose)
      ? registered(await identify(c.req.header('authorization')))
      : undefined;
    return c.json(await service.challenge(input, c.get('remote'), actor));
  });
  api.post('/register', async (c) =>
    c.json(
      await service.register(registerInput.parse(await c.req.json())),
      201,
    ),
  );
  api.post('/login', async (c) =>
    c.json(
      await service.login(
        userLoginInput
          .extend({ deviceProof: actionProof.optional() })
          .parse(await c.req.json()),
        c.get('remote'),
      ),
    ),
  );
  api.post('/phone', async (c) =>
    c.json(await service.phoneLogin(phoneLoginInput.parse(await c.req.json()))),
  );
  api.post('/refresh', async (c) => {
    const v = z
      .object({
        refreshToken: z.string().regex(/^[a-f0-9]{64}$/),
        deviceProof: actionProof.optional(),
      })
      .strict()
      .parse(await c.req.json());
    return c.json(await refresh(v.refreshToken, v.deviceProof));
  });
  api.post('/verified-devices/challenge', async (c) => {
    const { purpose } = z
      .object({ purpose: deviceChallengePurpose })
      .strict()
      .parse(await c.req.json());
    await rateLimit('device-proof:ip:' + digest(c.get('remote')), 40, 60);
    if (purpose === 'login' || purpose === 'refresh')
      return c.json(await issueDeviceChallenge(purpose));
    const identity = registered(await identify(c.req.header('authorization')));
    if (!identity.sessionId)
      throw new ApiError(401, 'LOGIN_REQUIRED', '请先登录');
    return c.json(await issueDeviceChallenge(purpose, identity.sessionId));
  });
  api.post('/reset', async (c) =>
    c.json(
      await service.reset(
        proofInput
          .extend({ password })
          .strict()
          .parse(await c.req.json()),
      ),
    ),
  );
  api.use('*', async (c, next) => {
    c.set(
      'identity',
      registered(await identify(c.req.header('authorization'))),
    );
    await next();
  });
  api.get('/verified-devices', async (c) =>
    c.json(await listVerifiedDevices(c.get('identity').userId)),
  );
  api.post('/verified-devices/contact-code', async (c) => {
    const identity = c.get('identity');
    const contact = await service.deviceContact(identity.userId);
    return c.json(
      await service.challenge(
        { ...contact, purpose: 'replace_device' },
        c.get('remote'),
        identity,
      ),
    );
  });
  api.post('/verified-devices', async (c) => {
    const identity = c.get('identity');
    await rateLimit('device-enroll:' + identity.userId, 10, 3600);
    const input = enrollment.parse(await c.req.json());
    return c.json(
      await enrollDevice(identity, input, () =>
        service.verifyDeviceReplacement(identity, input.verification),
      ),
    );
  });
  api.post('/verified-devices/:id/revoke', async (c) => {
    const identity = c.get('identity');
    const id = uuid.parse(c.req.param('id'));
    await service.verifyDeviceReplacement(
      identity,
      proofInput.parse(await c.req.json()),
    );
    await transaction((db) => removeVerifiedDevice(db, identity.userId, id));
    return c.json({ ok: true });
  });
  api.get('/profile', async (c) =>
    c.json(requireRow(await repo.profile(c.get('identity').userId))),
  );
  api.put('/profile', async (c) => {
    const v = z
      .object({ displayName: z.string().trim().min(1).max(80) })
      .strict()
      .parse(await c.req.json());
    await query(
      'UPDATE users SET display_name=$2,updated_at=now() WHERE id=$1',
      [c.get('identity').userId, v.displayName],
    );
    return c.json({ ok: true });
  });
  api.post('/bind', async (c) =>
    c.json(
      await service.bind(
        c.get('identity'),
        proofInput.parse(await c.req.json()),
      ),
    ),
  );
  api.post('/phone-change', async (c) =>
    c.json(
      await service.changePhone(
        c.get('identity'),
        phoneChangeInput.parse(await c.req.json()),
      ),
    ),
  );
  api.post('/password', async (c) =>
    c.json(
      await service.changePassword(
        c.get('identity'),
        z
          .object({ oldPassword: z.string().min(1).max(128), password })
          .strict()
          .parse(await c.req.json()),
      ),
    ),
  );
  api.post('/close', async (c) =>
    c.json(
      await service.close(
        c.get('identity'),
        proofInput.parse(await c.req.json()),
      ),
    ),
  );
  api.get('/sessions', async (c) => {
    const a = c.get('identity');
    return c.json(
      await query(
        `SELECT id,label,(to_jsonb(created_at)#>>'{}') AS "createdAt",(to_jsonb(last_seen_at)#>>'{}') AS "lastSeenAt",id=$2 AS current FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC LIMIT 10`,
        [a.userId, a.sessionId],
      ),
    );
  });
  api.delete('/sessions/:id', async (c) => {
    await query(
      'UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2',
      [uuid.parse(c.req.param('id')), c.get('identity').userId],
    );
    return c.json({ ok: true });
  });
  api.post('/logout', async (c) => {
    const identity = c.get('identity');
    if (identity.sessionId)
      await repo.revokeSession(identity.userId, identity.sessionId);
    return c.json({ ok: true });
  });
  api.post('/logout-all', async (c) => {
    await query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1', [
      c.get('identity').userId,
    ]);
    return c.json({ ok: true });
  });
  return api;
}

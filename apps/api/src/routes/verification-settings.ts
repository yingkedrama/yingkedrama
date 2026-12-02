import { Hono } from 'hono';
import {
  verificationChannel,
  verificationSettingsInput,
  verificationTestInput,
} from '@shortvideo/contracts';
import { ApiError } from '../errors';
import type { Variables } from './admin';
import {
  readVerificationSettings,
  saveVerificationSettings,
  testVerificationSettings,
} from '../services/verification-settings';

export const adminVerificationSettings = new Hono<{ Variables: Variables }>();

adminVerificationSettings.use('*', async (c, next) => {
  if (c.get('session').actor.role !== 'system_admin')
    throw new ApiError(
      403,
      'SYSTEM_ADMIN_REQUIRED',
      '仅系统管理员可管理验证码渠道',
    );
  await next();
});

adminVerificationSettings.get('/', async (c) =>
  c.json(await readVerificationSettings()),
);
adminVerificationSettings.put('/:channel', async (c) =>
  c.json(
    await saveVerificationSettings(
      c.get('session').actor,
      c.get('requestId'),
      verificationChannel.parse(c.req.param('channel')),
      verificationSettingsInput.parse(await c.req.json()),
    ),
  ),
);
adminVerificationSettings.post('/:channel/test', async (c) =>
  c.json(
    await testVerificationSettings(
      c.get('session').actor,
      c.get('requestId'),
      verificationChannel.parse(c.req.param('channel')),
      verificationTestInput.parse(await c.req.json()),
    ),
  ),
);

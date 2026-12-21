import { Hono } from 'hono';
import {
  adminUserCreateInput,
  adminUserQuery,
  adminUserStatusInput,
  creatorStatusInput,
  uuid,
} from '@shortvideo/contracts';
import { ApiError } from '../errors';
import {
  closeUser,
  createUser,
  listUsers,
  setUserStatus,
} from '../services/admin-users';
import { setCreatorEnabled } from '../services/creators';
import type { Variables } from './admin';

export const adminUsers = new Hono<{ Variables: Variables }>();
const searchInput = adminUserQuery.required({ q: true }).strict();

adminUsers.use('*', async (c, next) => {
  if (!c.get('session').actor.permissions.includes('users:write'))
    throw new ApiError(403, 'FORBIDDEN', '需要用户管理权限');
  await next();
});

adminUsers.get('/', async (c) => {
  const input = adminUserQuery.parse(c.req.query());
  return c.json(await listUsers(input.q ?? '', input.cursor ?? null));
});

adminUsers.post('/search', async (c) => {
  const input = searchInput.parse(await c.req.json());
  return c.json(await listUsers(input.q, input.cursor ?? null));
});

adminUsers.post('/', async (c) =>
  c.json(
    await createUser(
      c.get('session').actor,
      c.get('requestId'),
      adminUserCreateInput.parse(await c.req.json()),
    ),
    201,
  ),
);

adminUsers.put('/:id/creator', async (c) => {
  const input = creatorStatusInput.parse(await c.req.json());
  return c.json(
    await setCreatorEnabled(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      input.enabled,
    ),
  );
});

adminUsers.put('/:id', async (c) => {
  const input = adminUserStatusInput.parse(await c.req.json());
  return c.json(
    await setUserStatus(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      input.status,
    ),
  );
});

adminUsers.post('/:id/close', async (c) =>
  c.json(
    await closeUser(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
    ),
  ),
);

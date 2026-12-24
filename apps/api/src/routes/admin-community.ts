import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import {
  communityPage,
  moderatePublication,
  contentId,
  creatorDecision,
  reportDecision,
  supportInput,
} from '@shortvideo/contracts';
import type { Permission } from '@shortvideo/contracts';
import type { Variables } from './admin';
import * as engagement from '../services/engagement';
import { decideReport } from '../services/community';
import { ApiError } from '../errors';

export const adminCommunity = new Hono<{ Variables: Variables }>();
const permit = (permission: Permission) =>
  createMiddleware<{ Variables: Variables }>(async (c, next) => {
    if (!c.get('session').actor.permissions.includes(permission))
      throw new ApiError(403, 'FORBIDDEN', '当前账号没有此操作权限');
    await next();
  });
const cursor = (query: Record<string, string>) =>
  communityPage.parse(query).cursor ?? null;

adminCommunity.get('/applications', permit('users:write'), async (c) =>
  c.json(await engagement.applications(cursor(c.req.query()))),
);
adminCommunity.put('/applications/:id', permit('users:write'), async (c) =>
  c.json(
    await engagement.reviewApplication(
      c.get('session').actor,
      c.get('requestId'),
      contentId.parse(c.req.param('id')),
      creatorDecision.parse(await c.req.json()),
    ),
  ),
);
adminCommunity.get('/reports', permit('community:moderate'), async (c) =>
  c.json(await engagement.reports(cursor(c.req.query()))),
);
adminCommunity.put('/reports/:id', permit('community:moderate'), async (c) =>
  c.json(
    await decideReport(
      c.get('session').actor,
      c.get('requestId'),
      contentId.parse(c.req.param('id')),
      reportDecision.parse(await c.req.json()).hide,
    ),
  ),
);
adminCommunity.get('/support', permit('support:write'), async (c) =>
  c.json(await engagement.tickets(null, cursor(c.req.query()))),
);
adminCommunity.get('/support/:id', permit('support:write'), async (c) =>
  c.json(
    await engagement.messages(
      null,
      contentId.parse(c.req.param('id')),
      cursor(c.req.query()),
    ),
  ),
);
adminCommunity.post('/support/:id', permit('support:write'), async (c) =>
  c.json(
    await engagement.reply(
      contentId.parse(c.req.param('id')),
      null,
      supportInput.parse(await c.req.json()),
      {
        actor: c.get('session').actor,
        requestId: c.get('requestId'),
      },
    ),
    201,
  ),
);
adminCommunity.put('/support/:id/close', permit('support:write'), async (c) =>
  c.json(
    await engagement.closeTicket(
      c.get('session').actor,
      c.get('requestId'),
      contentId.parse(c.req.param('id')),
    ),
  ),
);

import * as publications from '../services/publications';
for (const path of ['/publications', '/publication-comments']) {
  const comments = path === '/publication-comments';
  adminCommunity.get(path, permit('community:moderate'), async (c) =>
    c.json(await publications.list(null, cursor(c.req.query()), comments)),
  );
  adminCommunity.put(path + '/:id', permit('community:moderate'), async (c) =>
    c.json(
      await publications.moderate(
        c.get('session').actor,
        c.get('requestId'),
        comments,
        contentId.parse(c.req.param('id')),
        moderatePublication.parse(await c.req.json()),
      ),
    ),
  );
}

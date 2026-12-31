import { Hono } from 'hono';
import { z } from 'zod';
import {
  cpAdjustmentInput,
  cpEntryInput,
  cpEntryFilter,
  cpMonth,
  uuid,
} from '@shortvideo/contracts';
import { ApiError } from '../errors';
import { cpScoreHistory, scoreRank } from '../repositories/cp-ranking';
import {
  adjustCpScore,
  cpAdminList,
  saveCpEntry,
  settleCpMonth,
} from '../services/cp-ranking';
import { dramaCast } from '../services/drama-cast';
import type { Variables } from './admin';

export const adminCpRanking = new Hono<{ Variables: Variables }>();
const listQuery = z.object({
  month: cpMonth.optional(),
  filter: cpEntryFilter.default('published'),
  cursor: uuid.optional(),
  q: z.string().trim().max(100).default(''),
});
const previewQuery = z.object({
  score: z.coerce.number().int().min(0).max(9_000_000_000_000_000),
});

adminCpRanking.use('*', async (c, next) => {
  if (!c.get('session').actor.permissions.includes('cp:manage'))
    throw new ApiError(403, 'FORBIDDEN', '当前账号没有 CP 榜管理权限');
  await next();
});

adminCpRanking.get('/', async (c) => {
  const { month, cursor, q, filter } = listQuery.parse(c.req.query());
  return c.json(await cpAdminList(month, cursor ?? null, q, filter));
});
adminCpRanking.get('/entries/:id/cast', async (c) =>
  c.json(await dramaCast(uuid.parse(c.req.param('id')))),
);
adminCpRanking.patch('/entries/:id', async (c) =>
  c.json(
    await saveCpEntry(
      c.get('session').actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      cpEntryInput.parse(await c.req.json()),
    ),
  ),
);
adminCpRanking.get('/:month/entries/:id/history', async (c) =>
  c.json(
    await cpScoreHistory(
      cpMonth.parse(c.req.param('month')),
      uuid.parse(c.req.param('id')),
    ),
  ),
);
adminCpRanking.get('/:month/entries/:id/preview', async (c) => {
  const month = cpMonth.parse(c.req.param('month'));
  const id = uuid.parse(c.req.param('id'));
  const { score } = previewQuery.parse(c.req.query());
  return c.json({ rank: await scoreRank(month, id, score) });
});
adminCpRanking.patch('/:month/entries/:id/score', async (c) =>
  c.json(
    await adjustCpScore(
      c.get('session').actor,
      c.get('requestId'),
      cpMonth.parse(c.req.param('month')),
      uuid.parse(c.req.param('id')),
      cpAdjustmentInput.parse(await c.req.json()),
    ),
  ),
);
adminCpRanking.post('/:month/settle', async (c) =>
  c.json(
    await settleCpMonth(
      c.get('session').actor,
      c.get('requestId'),
      cpMonth.parse(c.req.param('month')),
    ),
  ),
);

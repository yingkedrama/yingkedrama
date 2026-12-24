import { cpMonth, cpVoteInput } from '@shortvideo/contracts';
import { cpResult } from '../repositories/cp-ranking';
import { voteForCp } from '../services/cp-ranking';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { digest, rateLimit } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import {
  communityPage,
  publicationComment,
  giftInput,
  ratingInput,
  rankingKind,
  purchasePage,
  libraryPage,
  creatorApplicationInput,
  contentId,
  discussionInput,
  fanKind,
  groupMessagePage,
  inboxKind,
  inboxPage,
  inboxRead,
  messageSequence,
  reportInput,
  supportInput,
  toggleInput,
} from '@shortvideo/contracts';
import type { Variables } from './admin';
import { identify, registered } from '../services/identity';
import { catalog } from '../services/content';
import * as community from '../services/community';
import * as support from '../services/creator-support';
import * as social from '../services/mobile-social';
import { ApiError } from '../errors';
import * as engagement from '../services/engagement';
import { dailyCheckin, ranking } from '../services/hulahoop';
import { member } from '../repositories/community';
import type { Group } from '../repositories/community';

export const communityApi = new Hono<{ Variables: Variables }>();
communityApi.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!(await rateLimit('community:ip:' + digest(c.get('remote')), 120, 60)))
    throw new ApiError(429, 'RATE_LIMIT', '操作过于频繁，请稍后重试');
  await next();
});

const user = async (bearer: string | undefined) =>
  registered(await identify(bearer)).userId;
const optionalUser = async (bearer: string | undefined) =>
  bearer ? (await identify(bearer)).userId : null;
const write = async (
  bearer: string | undefined,
  scope: string,
  limit: number,
) => {
  const userId = await user(bearer);
  if (!(await rateLimit('community:' + scope + ':' + userId, limit, 60)))
    throw new ApiError(429, 'RATE_LIMIT', '操作过于频繁，请稍后重试');
  return userId;
};
const cursorFrom = (input: Record<string, string>) =>
  communityPage.parse(input).cursor ?? null;
const groupFrom = (
  kind: string | undefined,
  id: string | undefined,
): Group => ({ kind: fanKind.parse(kind), id: contentId.parse(id) });

communityApi.get('/rankings/:kind', async (c) =>
  c.json(await ranking(rankingKind.parse(c.req.param('kind')))),
);
communityApi.get('/cp-rankings/result', async (c) => {
  const month = cpMonth.optional().parse(c.req.query('month'));
  const result = await budget('community:cp-result', 2, () =>
    cpResult(month ?? null),
  );
  return result ? c.json(result) : c.body(null, 204);
});
communityApi.post('/cp-rankings/:id/votes', async (c) => {
  const viewer = await write(c.req.header('authorization'), 'cp-vote', 15);
  const id = contentId.parse(c.req.param('id')).toLowerCase();
  const input = cpVoteInput.parse(await c.req.json());
  return c.json(
    await budget('community:cp-vote', 4, () => voteForCp(viewer, id, input)),
    201,
  );
});
communityApi.get('/checkin', async (c) =>
  c.json(await dailyCheckin(await user(c.req.header('authorization')), false)),
);
communityApi.post('/checkin', async (c) =>
  c.json(
    await dailyCheckin(
      await write(c.req.header('authorization'), 'checkin', 15),
      true,
    ),
  ),
);

communityApi.get('/circles', async (c) => {
  const viewer = await user(c.req.header('authorization'));
  return c.json(
    await budget('community:circles', 3, () => support.ledger(viewer)),
  );
});
communityApi.post('/creators/:id/gifts', async (c) => {
  const viewer = await write(c.req.header('authorization'), 'gift', 15);
  const creator = contentId.parse(c.req.param('id')).toLowerCase();
  const input = giftInput.parse(await c.req.json());
  return c.json(
    await budget('community:gift', 3, () =>
      support.gift(viewer, creator, input.clientId),
    ),
  );
});
communityApi.get('/creators/:id/guardians', async (c) => {
  const creator = contentId.parse(c.req.param('id'));
  return c.json(
    await budget('community:guardians', 3, () => support.guardians(creator)),
  );
});
communityApi.get('/creators/:id/:feed{updates|timeline}', async (c) => {
  const creator = contentId.parse(c.req.param('id'));
  const viewer = await optionalUser(c.req.header('authorization'));
  const cursor = cursorFrom(c.req.query());
  return c.json(
    await budget('community:updates', 3, () =>
      support.updates(
        creator,
        viewer,
        cursor,
        c.req.param('feed') === 'timeline',
      ),
    ),
  );
});
communityApi.get('/dramas/:id/reviews', async (c) => {
  const id = contentId.parse(c.req.param('id'));
  const viewer = await optionalUser(c.req.header('authorization'));
  const cursor = cursorFrom(c.req.query());
  return c.json(
    await budget('community:reviews', 3, () =>
      support.reviews(id, viewer, cursor),
    ),
  );
});
communityApi.put('/dramas/:id/rating', async (c) => {
  const viewer = await write(c.req.header('authorization'), 'rating', 12);
  const id = contentId.parse(c.req.param('id'));
  const input = ratingInput.parse(await c.req.json());
  return c.json(
    await budget('community:rating', 3, () =>
      support.rate(viewer, id, input.score),
    ),
  );
});

communityApi.get('/inbox', async (c) => {
  const id = await user(c.req.header('authorization'));
  return c.json(
    await budget('community:inbox', 3, () => social.inboxSummary(id)),
  );
});
communityApi.get('/inbox/:kind', async (c) => {
  const id = await user(c.req.header('authorization'));
  const kind = inboxKind.parse(c.req.param('kind'));
  const input = inboxPage.parse(c.req.query());
  return c.json(
    await budget('community:inbox', 3, () =>
      social.inboxPage(id, kind, input.cursor ?? null),
    ),
  );
});
communityApi.put('/inbox/:kind/read', async (c) =>
  c.json(
    await social.readInbox(
      await write(c.req.header('authorization'), 'inbox-read', 30),
      inboxKind.parse(c.req.param('kind')),
      inboxRead.parse(await c.req.json()).through,
    ),
  ),
);
communityApi.get('/creators/:id', async (c) => {
  const id = contentId.parse(c.req.param('id'));
  const viewer = await optionalUser(c.req.header('authorization'));
  return c.json(
    await budget('community:public-creator', 4, () =>
      social.creatorPage(id, viewer, cursorFrom(c.req.query())),
    ),
  );
});
communityApi.put('/posts/:id/like', async (c) =>
  c.json(
    await community.setPostLike(
      contentId.parse(c.req.param('id')),
      await write(c.req.header('authorization'), 'post-like', 30),
      toggleInput.parse(await c.req.json()).enabled,
    ),
  ),
);
communityApi.get('/recommendations', async (c) => {
  const cursor = cursorFrom(c.req.query());
  return c.json(
    await budget('community:feed', 3, () => community.feed(cursor, 'dramas')),
  );
});
communityApi.get('/recommendations/episodes', async (c) => {
  const cursor = cursorFrom(c.req.query());
  return c.json(
    await budget('community:feed', 3, () => community.feed(cursor, 'episodes')),
  );
});
communityApi.get('/likes', async (c) => {
  const input = libraryPage.parse(c.req.query());
  const id = await user(c.req.header('authorization'));
  return c.json(
    await budget('community:likes', 3, () =>
      catalog({ ...input, limit: 20, q: '' }, id),
    ),
  );
});
communityApi.get('/purchased', async (c) => {
  const input = purchasePage.parse(c.req.query());
  return c.json(
    await community.purchased(
      await user(c.req.header('authorization')),
      input.cursor ?? null,
      input.series,
    ),
  );
});
communityApi.get('/comments/:episodeId', async (c) => {
  const episode = contentId.parse(c.req.param('episodeId'));
  const cursor = cursorFrom(c.req.query());
  return c.json(
    await budget('community:comments', 4, async () =>
      community.comments(
        episode,
        await optionalUser(c.req.header('authorization')),
        cursor,
      ),
    ),
  );
});
communityApi.post('/comments/:episodeId', async (c) =>
  c.json(
    await community.createPost(
      await write(c.req.header('authorization'), 'comment', 12),
      { episode: contentId.parse(c.req.param('episodeId')) },
      discussionInput.parse(await c.req.json()),
    ),
    201,
  ),
);
communityApi.put('/likes/:dramaId', async (c) =>
  c.json(
    await community.setLike(
      await write(c.req.header('authorization'), 'like', 30),
      contentId.parse(c.req.param('dramaId')),
      toggleInput.parse(await c.req.json()).enabled,
    ),
  ),
);
communityApi.post('/reports/:id', async (c) =>
  c.json(
    await community.reportPost(
      await write(c.req.header('authorization'), 'report', 8),
      contentId.parse(c.req.param('id')),
      reportInput.parse(await c.req.json()).reason,
    ),
  ),
);
communityApi.get('/groups/:kind', async (c) =>
  c.json(
    await budget('community:groups', 4, async () =>
      community.groups(
        fanKind.parse(c.req.param('kind')),
        await optionalUser(c.req.header('authorization')),
        cursorFrom(c.req.query()),
      ),
    ),
  ),
);
communityApi.get('/groups/:kind/:id', async (c) => {
  const group = groupFrom(c.req.param('kind'), c.req.param('id'));
  const { items } = await budget('community:groups', 4, async () =>
    community.groups(
      group.kind,
      await optionalUser(c.req.header('authorization')),
      null,
      group.id,
    ),
  );
  const item = items[0];
  if (!item) throw community.unavailable();
  return c.json(item);
});
for (const field of ['membership', 'follow'] as const) {
  communityApi.put('/groups/:kind/:id/' + field, async (c) =>
    c.json(
      await community.setGroupState(
        groupFrom(c.req.param('kind'), c.req.param('id')),
        await write(c.req.header('authorization'), field, 20),
        field,
        toggleInput.parse(await c.req.json()).enabled,
      ),
    ),
  );
}
communityApi.get('/groups/:kind/:id/messages', async (c) => {
  const { before, after } = groupMessagePage.parse(c.req.query());
  const viewer = await optionalUser(c.req.header('authorization'));
  return c.json(
    await budget('community:messages', 6, () =>
      community.groupMessages(
        groupFrom(c.req.param('kind'), c.req.param('id')),
        before ?? null,
        after ?? null,
        viewer,
      ),
    ),
  );
});
communityApi.post('/groups/:kind/:id/messages', async (c) =>
  c.json(
    await community.createPost(
      await write(c.req.header('authorization'), 'message', 20),
      groupFrom(c.req.param('kind'), c.req.param('id')),
      discussionInput.parse(await c.req.json()),
    ),
    201,
  ),
);
communityApi.get('/groups/:kind/:id/events', async (c) => {
  const bearer = c.req.header('authorization');
  const group = groupFrom(c.req.param('kind'), c.req.param('id'));
  let after = messageSequence.parse(c.req.query('after') ?? '0');
  const userId = await user(bearer);
  await rateLimit('community:stream:' + userId, 10, 60);
  async function verify() {
    if ((await user(bearer)) !== userId || !(await member(group, userId))[0])
      throw community.groupRequired();
    await community.ensureGroup(group);
  }
  await verify();
  let dirty = true;
  let reset = false;
  let connected = true;
  let wake: (() => void) | undefined;
  const cleanup = await community.listenForGroup(group, (mode) => {
    if (mode === 'reset') connected = false;
    else if (mode === 'hidden') reset = true;
    else dirty = true;
    wake?.();
  });
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    stream.onAbort(() => {
      connected = false;
      cleanup();
      wake?.();
    });
    try {
      await stream.writeSSE({ event: 'ready', data: '{}' });
      const deadline = Date.now() + 45_000;
      let heartbeat = Date.now() + 15_000;
      while (connected && Date.now() < deadline && !stream.aborted) {
        if (reset) {
          await verify();
          await stream.writeSSE({ event: 'refresh', data: '{}' });
          reset = false;
        }
        if (dirty || Date.now() >= heartbeat) {
          dirty = false;
          await verify();
          const result = await budget('community:catch-up', 8, () =>
            community.groupMessages(group, null, after, userId),
          );
          for (const message of result.items) {
            if (!message.sequence) continue;
            await stream.writeSSE({
              event: 'message',
              id: message.sequence,
              data: JSON.stringify(message),
            });
            after = message.sequence;
          }
          dirty ||= result.nextCursor !== null;
          if (Date.now() >= heartbeat) {
            await stream.writeSSE({ event: 'heartbeat', data: '{}' });
            heartbeat = Date.now() + 15_000;
          }
        }
        if (dirty || reset) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            () => {
              wake = undefined;
              resolve();
            },
            Math.min(heartbeat, deadline) - Date.now(),
          );
          wake = () => {
            clearTimeout(timer);
            wake = undefined;
            resolve();
          };
        });
      }
    } catch {
      if (!stream.aborted)
        await stream.writeSSE({ event: 'reconnect', data: '{}' });
    } finally {
      cleanup();
    }
  });
});

communityApi.get('/creator-application', async (c) =>
  c.json(
    await engagement.latestApplication(
      await user(c.req.header('authorization')),
    ),
  ),
);
communityApi.post('/creator-application', async (c) =>
  c.json(
    await engagement.submitApplication(
      await write(c.req.header('authorization'), 'application', 5),
      creatorApplicationInput.parse(await c.req.json()),
    ),
    201,
  ),
);
communityApi.get('/support', async (c) =>
  c.json(
    await engagement.tickets(
      await user(c.req.header('authorization')),
      cursorFrom(c.req.query()),
    ),
  ),
);
communityApi.post('/support', async (c) =>
  c.json(
    await engagement.createTicket(
      await write(c.req.header('authorization'), 'support', 8),
      supportInput.parse(await c.req.json()),
    ),
    201,
  ),
);
communityApi.get('/support/:id', async (c) =>
  c.json(
    await engagement.messages(
      await user(c.req.header('authorization')),
      contentId.parse(c.req.param('id')),
      cursorFrom(c.req.query()),
    ),
  ),
);
communityApi.post('/support/:id', async (c) =>
  c.json(
    await engagement.reply(
      contentId.parse(c.req.param('id')),
      await write(c.req.header('authorization'), 'support', 8),
      supportInput.parse(await c.req.json()),
    ),
    201,
  ),
);

import * as publications from '../services/publications';
communityApi.get('/publications/:id/comments', async (c) =>
  c.json(
    await publications.replies(
      contentId.parse(c.req.param('id')),
      cursorFrom(c.req.query()),
    ),
  ),
);
communityApi.post('/publications/:id/comments', async (c) =>
  c.json(
    await publications.reply(
      contentId.parse(c.req.param('id')),
      await write(c.req.header('authorization'), 'publication-comment', 15),
      publicationComment.parse(await c.req.json()),
    ),
    201,
  ),
);
communityApi.put('/publications/:id/like', async (c) =>
  c.json(
    await publications.like(
      contentId.parse(c.req.param('id')),
      await write(c.req.header('authorization'), 'publication-like', 60),
      toggleInput.parse(await c.req.json()).enabled,
    ),
  ),
);

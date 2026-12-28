import { brand } from '../brand';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { key, redis } from '@shortvideo/runtime';
import type {
  Actor,
  CommentPage,
  CommentReceipt,
  DiscussionInput,
  DiscussionPost,
  FanKind,
  LikeState,
  SeriesFilter,
} from '@shortvideo/contracts';
import * as repo from '../repositories/community';
import type { Cover, Group } from '../repositories/community';
import { audit } from '../repositories/auth';
import { assetUrl } from './asset-delivery';
import { ApiError, requireRow } from '../errors';

export const unavailable = () =>
  new ApiError(404, 'CONTENT_UNAVAILABLE', '内容暂不可用');
export const groupRequired = () =>
  new ApiError(403, 'GROUP_MEMBERSHIP_REQUIRED', '加入粉丝群后才能发言');
const changed = () =>
  new ApiError(409, 'IDEMPOTENCY_CONFLICT', '本次提交内容已改变，请重新提交');

export function page<T extends { id: string }>(
  rows: T[],
  limit = 20,
  cursorOf = (row: T) => row.id,
) {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows.slice(0, limit),
    nextCursor: last ? cursorOf(last) : null,
  };
}

export async function withCover<T extends Cover>(row: T) {
  const { assetId, bucket, objectKey, ...fields } = row;
  return {
    ...fields,
    coverUrl:
      assetId && bucket && objectKey
        ? await assetUrl(assetId, bucket, objectKey)
        : null,
  };
}

export async function feed(
  cursor: string | null,
  scope: 'dramas' | 'episodes',
) {
  const { items, nextCursor } =
    scope === 'episodes'
      ? page(await repo.feedEpisodes(cursor), 12, (row) => row.episodeId)
      : page(await repo.feed(cursor), 12);
  return { items: await Promise.all(items.map(withCover)), nextCursor };
}

export async function purchased(
  user: string,
  cursor: string | null,
  series: SeriesFilter = 'all',
) {
  const { items, nextCursor } = page(
    await repo.purchased(user, cursor, series),
  );
  return { items: await Promise.all(items.map(withCover)), nextCursor };
}

export async function groups(
  kind: FanKind,
  user: string | null,
  cursor: string | null,
  id: string | null = null,
) {
  if (kind === 'creator' && id === null && user === null)
    return { items: [], nextCursor: null };
  const { items, nextCursor } = page(await repo.groups(kind, user, cursor, id));
  return {
    items: await Promise.all(
      items.map(async (row) => ({ ...(await withCover(row)), kind })),
    ),
    nextCursor,
  };
}

export async function ensureGroup(group: Group, db?: Db) {
  if (!(await repo.groupAvailable(group, db))[0]) throw unavailable();
}

export async function setGroupState(
  group: Group,
  user: string,
  field: 'membership' | 'follow',
  enabled: boolean,
) {
  return transaction(async (db) => {
    await ensureGroup(group, db);
    if (field === 'membership') {
      if (enabled) {
        await db.query(
          'INSERT INTO fan_groups(kind,subject_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [group.kind, group.id],
        );
        await db.query(
          'INSERT INTO fan_members(kind,subject_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [group.kind, group.id, user],
        );
      } else
        await db.query(
          'DELETE FROM fan_members WHERE kind=$1 AND subject_id=$2 AND user_id=$3',
          [group.kind, group.id, user],
        );
    } else {
      const table = group.kind === 'drama' ? 'favorites' : 'creator_follows';
      const column = group.kind === 'drama' ? 'drama_id' : 'creator_id';
      await setRelation(db, table, column, user, group.id, enabled);
    }
    return { ok: true };
  });
}

async function setRelation(
  db: Db,
  table: 'favorites' | 'creator_follows' | 'drama_likes',
  column: 'drama_id' | 'creator_id',
  user: string,
  id: string,
  enabled: boolean,
) {
  if (enabled)
    await db.query(
      `INSERT INTO ${table}(user_id,${column}) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [user, id],
    );
  else
    await db.query(`DELETE FROM ${table} WHERE user_id=$1 AND ${column}=$2`, [
      user,
      id,
    ]);
}

export async function setLike(
  user: string,
  id: string,
  enabled: boolean,
): Promise<LikeState> {
  return transaction(async (db) => {
    await ensureGroup({ kind: 'drama', id }, db);
    await setRelation(db, 'drama_likes', 'drama_id', user, id, enabled);
    return { liked: enabled, likeCount: await repo.countDramaLikes(id, db) };
  });
}

export async function comments(
  episode: string,
  user: string | null,
  cursor: string | null,
): Promise<CommentPage> {
  const [target] = await repo.episodeSubject(episode);
  if (!target) throw unavailable();
  const [rows, state] = await Promise.all([
    repo.comments(episode, cursor, user),
    repo.discussionState(episode, target.dramaId, user),
  ]);
  return { ...target, ...requireRow(state), ...page(rows) };
}

export async function groupMessages(
  group: Group,
  before: string | null,
  after: string | null,
  viewer: string | null = null,
) {
  await ensureGroup(group);
  const rows = await repo.groupPosts(group, before, after, viewer);
  return {
    items: rows.slice(0, 20),
    nextCursor: rows.length > 20 ? (rows[19]?.sequence ?? null) : null,
  };
}

export type PostTarget = { episode: string } | Group;
const groupChannel = (group: Group) =>
  key('fan:room:' + group.kind + ':' + group.id);

export function createPost(
  user: string,
  target: { episode: string },
  input: DiscussionInput,
): Promise<CommentReceipt>;
export function createPost(
  user: string,
  target: Group,
  input: DiscussionInput,
): Promise<DiscussionPost>;
export async function createPost(
  user: string,
  target: PostTarget,
  input: DiscussionInput,
) {
  const group = 'episode' in target ? null : target;
  const episode = 'episode' in target ? target.episode : null;
  const post = await transaction(async (db) => {
    if (group) {
      await ensureGroup(group, db);
      if (!(await repo.member(group, user, db))[0]) throw groupRequired();
    } else if (!episode || !(await repo.episodeSubject(episode, db))[0])
      throw unavailable();

    // Serialize retries across all destinations for the same author, including first inserts.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      'discussion:' + user,
    ]);
    const receipt = async (post: DiscussionPost) =>
      episode
        ? {
            ...post,
            commentCount: await repo.countEpisodeComments(episode, db),
          }
        : post;
    const [existing] = await query<
      DiscussionPost & {
        hidden: boolean;
        episodeId: string | null;
        groupKind: string | null;
        groupId: string | null;
        replyTo: string | null;
      }
    >(
      `SELECT ${repo.postColumns('$3')},EXISTS(SELECT FROM discussion_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked,
        p.episode_id AS "episodeId",p.group_kind AS "groupKind",p.group_id AS "groupId",p.reply_to AS "replyTo",
        p.hidden_at IS NOT NULL AS hidden FROM discussion_posts p JOIN users u ON u.id=p.author_id
       WHERE p.author_id=$1 AND p.client_id=$2`,
      [user, input.clientId, brand.name + '用户'],
      db,
    );
    if (existing) {
      const { hidden, episodeId, groupKind, groupId, replyTo, ...saved } =
        existing;
      if (hidden) throw unavailable();
      if (
        saved.body !== input.body ||
        replyTo !== (input.replyTo ?? null) ||
        episodeId !== episode ||
        groupKind !== (group?.kind ?? null) ||
        groupId !== (group?.id ?? null)
      )
        throw changed();
      return receipt(saved);
    }
    if (input.replyTo) {
      if (
        !episode ||
        !(
          await query(
            "SELECT p.id FROM discussion_posts p JOIN users u ON u.id=p.author_id WHERE p.id=$1 AND p.episode_id=$2 AND p.hidden_at IS NULL AND u.status='active' FOR SHARE OF p",
            [input.replyTo, episode],
            db,
          )
        )[0]
      )
        throw unavailable();
    }
    const sequence = group
      ? requireRow(
          (
            await query<{ sequence: string }>(
              'UPDATE fan_groups SET message_sequence=message_sequence+1 WHERE kind=$1 AND subject_id=$2 RETURNING message_sequence::text AS sequence',
              [group.kind, group.id],
              db,
            )
          )[0],
        ).sequence
      : null;
    const inserted = requireRow(
      (
        await query<DiscussionPost>(
          `WITH p AS (
        INSERT INTO discussion_posts (author_id,client_id,episode_id,group_kind,group_id,message_sequence,body,reply_to)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
      ) SELECT ${repo.postColumns('$9')} FROM p JOIN users u ON u.id=p.author_id`,
          [
            user,
            input.clientId,
            episode,
            group?.kind ?? null,
            group?.id ?? null,
            sequence,
            input.body,
            input.replyTo ?? null,
            brand.name + '用户',
          ],
          db,
        )
      )[0],
    );
    return receipt(inserted);
  });
  if (group)
    await redis.publish(groupChannel(group), 'changed').catch(() => undefined);
  return post;
}

export async function reportPost(user: string, id: string, reason: string) {
  const [post] = await query<{ id: string }>(
    `INSERT INTO discussion_reports(post_id,reporter_id,reason)
     SELECT p.id,$2,$3 FROM discussion_posts p
     JOIN users au ON au.id=p.author_id AND au.status='active'
     LEFT JOIN episodes e ON e.id=p.episode_id AND e.status='published'
     LEFT JOIN dramas d ON d.id=coalesce(e.drama_id,CASE WHEN p.group_kind='drama' THEN p.group_id END)
     LEFT JOIN users u ON p.group_kind='creator' AND u.id=p.group_id
     WHERE p.id=$1 AND p.hidden_at IS NULL AND (d.status='published'
       OR (u.status='active' AND u.creator_enabled))
     ON CONFLICT(post_id,reporter_id) DO UPDATE SET reason=discussion_reports.reason RETURNING id`,
    [id, user, reason],
  );
  if (!post) throw unavailable();
  return { ok: true };
}

export async function decideReport(
  actor: Actor,
  requestId: string,
  id: string,
  hide: boolean,
) {
  const group = await transaction(async (db) => {
    const [report] = await query<{ postId: string }>(
      'UPDATE discussion_reports SET status=$2 WHERE id=$1 AND status=\'pending\' RETURNING post_id AS "postId"',
      [id, hide ? 'hidden' : 'dismissed'],
      db,
    );
    if (!report)
      throw new ApiError(
        409,
        'REPORT_ALREADY_RESOLVED',
        '该举报已处理，请刷新',
      );
    const [group] = hide
      ? await query<{ kind: FanKind | null; id: string | null }>(
          'UPDATE discussion_posts SET hidden_at=coalesce(hidden_at,now()) WHERE id=$1 RETURNING group_kind AS kind,group_id AS id',
          [report.postId],
          db,
        )
      : [];
    await audit(
      db,
      actor,
      requestId,
      'discussion.review',
      'discussion_report',
      id,
      { hide },
    );
    return group;
  });
  if (group?.kind && group.id)
    await redis
      .publish(groupChannel({ kind: group.kind, id: group.id }), 'hidden')
      .catch(() => undefined);
  return { ok: true };
}

const streams = new Map<string, Set<(mode: string) => void>>();
let count = 0;
let subscriber: ReturnType<typeof redis.duplicate> | null = null;
let starting: Promise<void> | null = null;

export function closeCommunityStreams() {
  subscriber?.disconnect();
  subscriber = null;
}

async function subscribe() {
  if (starting) return starting;
  if (subscriber?.status === 'ready') return;
  const next = redis.duplicate({
    autoResubscribe: false,
    retryStrategy: () => null,
  });
  subscriber = next;
  next.on('pmessage', (_pattern: string, channel: string, mode: string) => {
    for (const listener of streams.get(channel) ?? []) listener(mode);
  });
  next.on('error', () => {});
  next.once('end', () => {
    if (subscriber === next) subscriber = null;
    for (const listeners of streams.values())
      for (const listener of listeners) listener('reset');
  });
  starting = (async () => {
    await next.connect();
    // One dedicated Redis connection per API instance, independent of room count.
    await next.psubscribe(key('fan:room:*'));
  })()
    .catch((error: unknown) => {
      next.disconnect();
      throw error;
    })
    .finally(() => {
      starting = null;
    });
  return starting;
}

export async function listenForGroup(
  group: Group,
  listener: (mode: string) => void,
) {
  const configured = Number(process.env.COMMUNITY_MAX_STREAMS ?? 24);
  if (!Number.isInteger(configured) || configured < 1 || configured > 100)
    throw new Error('Invalid community stream budget');
  if (count >= configured)
    throw new ApiError(503, 'STREAM_BUSY', '群聊连接繁忙，请稍后重试');
  count++;
  try {
    await subscribe();
  } catch {
    count--;
    throw new ApiError(503, 'STREAM_UNAVAILABLE', '群聊连接暂不可用');
  }
  const channel = groupChannel(group);
  const listeners = streams.get(channel) ?? new Set<(mode: string) => void>();
  listeners.add(listener);
  streams.set(channel, listeners);
  return () => {
    if (!listeners.delete(listener)) return;
    count--;
    if (!listeners.size) streams.delete(channel);
  };
}

export async function setPostLike(
  post: string,
  user: string,
  enabled: boolean,
): Promise<LikeState> {
  return transaction(async (db) => {
    const [target] = await query<{
      episodeId: string | null;
      groupKind: FanKind | null;
      groupId: string | null;
    }>(
      `SELECT p.episode_id AS "episodeId",p.group_kind AS "groupKind",p.group_id AS "groupId"
       FROM discussion_posts p JOIN users u ON u.id=p.author_id
       WHERE p.id=$1 AND p.hidden_at IS NULL AND u.status='active' FOR SHARE OF p`,
      [post],
      db,
    );
    if (!target) throw unavailable();
    if (target.episodeId) {
      if (!(await repo.episodeSubject(target.episodeId, db))[0])
        throw unavailable();
    } else if (target.groupKind && target.groupId) {
      const group = { kind: target.groupKind, id: target.groupId };
      await ensureGroup(group, db);
      if (!(await repo.member(group, user, db))[0]) throw groupRequired();
    }
    if (enabled)
      await db.query(
        'INSERT INTO discussion_likes (user_id,post_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [user, post],
      );
    else
      await db.query(
        'DELETE FROM discussion_likes WHERE user_id=$1 AND post_id=$2',
        [user, post],
      );
    return { liked: enabled, likeCount: await repo.countPostLikes(post, db) };
  });
}

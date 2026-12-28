import { brand } from '../brand';
import { query } from '@shortvideo/database';
import type { InboxKind, InboxItem } from '@shortvideo/contracts';
import type { Cover } from './community';

const postVisibility = `LEFT JOIN episodes e ON e.id=p.episode_id
  LEFT JOIN dramas d ON d.id=COALESCE(e.drama_id,CASE WHEN p.group_kind='drama' THEN p.group_id END)
  LEFT JOIN users creator ON p.group_kind='creator' AND creator.id=p.group_id
  WHERE p.hidden_at IS NULL AND actor.status='active' AND
  ((e.status='published' AND d.status='published')
   OR (p.group_kind='drama' AND d.status='published')
   OR (creator.status='active' AND creator.creator_enabled))`;

const itemQueries: Record<InboxKind, string> = {
  comment: `SELECT reply.id,reply.created_at,coalesce(actor.display_name,$7::text || '用户') AS title,
    '回复了你：' || reply.body AS body,d.id AS drama_id,e.id AS episode_id,
    NULL::uuid AS creator_id,NULL::uuid AS group_id,NULL::text AS group_kind,NULL::text AS section
    FROM discussion_posts p JOIN discussion_posts reply ON reply.reply_to=p.id AND reply.hidden_at IS NULL
    JOIN users actor ON actor.id=reply.author_id
    ${postVisibility} AND p.author_id=$1 AND reply.author_id<>$1`,
  like: `SELECT l.id,l.created_at,coalesce(actor.display_name,$7::text || '用户') AS title,
    '赞了你的' || CASE WHEN p.episode_id IS NULL THEN '群聊消息' ELSE '评论' END || '「' || p.body || '」' AS body,
    e.drama_id,e.id AS episode_id,NULL::uuid AS creator_id,p.group_id,p.group_kind,NULL::text AS section
    FROM discussion_posts p JOIN discussion_likes l ON l.post_id=p.id
    JOIN users actor ON actor.id=l.user_id
    ${postVisibility} AND p.author_id=$1 AND l.user_id<>$1`,
  follow: `SELECT f.user_id AS id,f.followed_at AS created_at,coalesce(u.display_name,$7::text || '用户') AS title,
    '关注了你' AS body,NULL::uuid AS drama_id,NULL::uuid AS episode_id,
    CASE WHEN u.creator_enabled THEN u.id END AS creator_id,
    NULL::uuid AS group_id,NULL::text AS group_kind,NULL::text AS section
    FROM creator_follows f JOIN users u ON u.id=f.user_id
    WHERE f.creator_id=$1 AND f.user_id<>$1 AND u.status='active'`,
  notice: `SELECT e.id,e.published_at AS created_at,'剧集上新' AS title,
    '你关注的《' || d.title || '》更新到了第 ' || e.episode_no || ' 集' AS body,
    d.id AS drama_id,e.id AS episode_id,NULL::uuid AS creator_id,
    NULL::uuid AS group_id,NULL::text AS group_kind,'episode' AS section
    FROM favorites f JOIN dramas d ON d.id=f.drama_id AND d.status='published'
    JOIN episodes e ON e.drama_id=d.id AND e.status='published' AND e.published_at>=f.created_at
    WHERE f.user_id=$1
    UNION ALL
    SELECT a.id,a.reviewed_at,$7::text || '系统消息',
      CASE WHEN a.status='approved' THEN '你的创作者入驻申请已通过。' ELSE '你的创作者入驻申请需要补充资料。' END,
      NULL,NULL,NULL,NULL,NULL,'system'
    FROM creator_applications a WHERE a.applicant_id=$1 AND a.status IN ('approved','rejected')`,
};

const iso = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export function inboxItems(
  user: string,
  kind: InboxKind,
  cursor: string | null,
  limit: number,
  unread = false,
) {
  const [beforeAt, beforeId] = cursor?.split('_') ?? [];
  return query<InboxItem>(
    `SELECT i.id,i.title,i.body,${iso('i.created_at')} AS "createdAt",
      i.created_at>coalesce(r.seen_at,'-infinity') AS unread,
      i.drama_id AS "dramaId", i.episode_id AS "episodeId", i.creator_id AS "creatorId",
      i.group_id AS "groupId", i.group_kind AS "groupKind", i.section
     FROM (${itemQueries[kind]}) i
     LEFT JOIN community_inbox_reads r ON r.user_id=$1 AND r.kind=$2
     WHERE i.created_at>=now()-interval '30 days'
       AND ($3::timestamptz IS NULL OR (i.created_at,i.id)<($3::timestamptz,$4::uuid))
       AND (NOT $6::boolean OR i.created_at>coalesce(r.seen_at,'-infinity'))
     ORDER BY i.created_at DESC,i.id DESC LIMIT $5`,
    [user, kind, beforeAt ?? null, beforeId ?? null, limit, unread, brand.name],
  );
}

export function readInboxThrough(
  user: string,
  kind: InboxKind,
  through: string,
) {
  return query(
    `INSERT INTO community_inbox_reads (user_id,kind,seen_at) VALUES ($1,$2,least($3::timestamptz,now()))
     ON CONFLICT (user_id,kind) DO UPDATE SET seen_at=greatest(community_inbox_reads.seen_at,excluded.seen_at)`,
    [user, kind, through],
  );
}

export async function publicCreator(id: string, viewer: string | null) {
  const [profile] = await query<{
    backgroundId: string | null;
    id: string;
    avatarId: string | null;
    name: string;
    introduction: string;
    followers: number;
    workCount: number;
    following: boolean;
  }>(
    `SELECT u.id,u.avatar_id AS "avatarId",coalesce(nullif(u.display_name,''),a.display_name,'创作者') AS name,
      coalesce(a.introduction,'') AS introduction,(SELECT id FROM creator_backgrounds WHERE creator_id=u.id) AS "backgroundId",
      (SELECT count(*)::int FROM creator_follows f JOIN users v ON v.id=f.user_id AND v.status='active' WHERE f.creator_id=u.id) AS followers,
      (SELECT count(*)::int FROM dramas d WHERE d.creator_user_id=u.id AND d.status='published') AS "workCount",
      EXISTS(SELECT FROM creator_follows f WHERE f.creator_id=u.id AND f.user_id=$2) AS following
    FROM users u LEFT JOIN LATERAL (
      SELECT display_name,introduction FROM creator_applications WHERE applicant_id=u.id AND status='approved'
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) a ON true WHERE u.id=$1 AND u.status='active' AND u.account_kind='registered' AND u.creator_enabled`,
    [id, viewer],
  );
  return profile;
}

export function publicWorks(creator: string, cursor: string | null) {
  return query<
    Cover & {
      id: string;
      title: string;
      publishedCount: number;
      featuredAssetId: string | null;
      featuredBucket: string | null;
      featuredObjectKey: string | null;
    }
  >(
    `WITH page AS (
      SELECT id,title,cover_asset_id,featured_cover_asset_id FROM dramas
      WHERE creator_user_id=$1 AND status='published' AND ($2::uuid IS NULL OR id<$2)
      ORDER BY id DESC LIMIT 13
    )
    SELECT p.id,p.title,a.id AS "assetId",a.bucket,a.object_key AS "objectKey",
      fa.id AS "featuredAssetId",fa.bucket AS "featuredBucket",fa.object_key AS "featuredObjectKey",
      coalesce(counts.total,0)::int AS "publishedCount"
    FROM page p LEFT JOIN operation_assets a ON a.id=p.cover_asset_id
    LEFT JOIN operation_assets fa ON fa.id=p.featured_cover_asset_id AND fa.status='ready'
    LEFT JOIN (
      SELECT drama_id,count(*) AS total FROM episodes WHERE status='published' AND drama_id IN (SELECT id FROM page)
      GROUP BY drama_id
    ) counts ON counts.drama_id=p.id ORDER BY p.id DESC`,
    [creator, cursor],
  );
}

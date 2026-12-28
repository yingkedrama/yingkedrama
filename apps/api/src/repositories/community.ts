import { brand } from '../brand';
import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  FanKind,
  DiscussionPost,
  SeriesFilter,
} from '@shortvideo/contracts';

export interface Group {
  kind: FanKind;
  id: string;
}

const cover = 'a.id AS "assetId",a.bucket,a.object_key AS "objectKey"';
export interface Cover {
  assetId: string | null;
  bucket: string | null;
  objectKey: string | null;
}

const playable = `JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
  JOIN media_hls h ON h.media_version_id=v.id
  AND EXISTS (
    SELECT FROM media_outputs o WHERE o.media_version_id=v.id AND o.format='hls'
  )`;

type FeedRow = Cover & {
  id: string;
  episodeId: string;
  episodeNo: number;
  title: string;
  summary: string;
  categoryName: string | null;
};

export function feed(cursor: string | null) {
  return query<FeedRow>(
    `SELECT d.id,d.title,d.summary,c.name AS "categoryName",
      sample.id AS "episodeId",sample.episode_no AS "episodeNo",${cover}
     FROM dramas d
     JOIN LATERAL (
       SELECT e.id,e.episode_no FROM episodes e ${playable}
       WHERE e.drama_id=d.id AND e.status='published' AND e.access_policy='free'
       ORDER BY e.episode_no LIMIT 1
     ) sample ON true
     LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
     WHERE d.status='published' AND ($1::uuid IS NULL OR d.id<$1)
     ORDER BY d.id DESC LIMIT 13`,
    [cursor],
  );
}

export function feedEpisodes(cursor: string | null) {
  return query<FeedRow>(
    `SELECT d.id,d.title,d.summary,c.name AS "categoryName",
      e.id AS "episodeId",e.episode_no AS "episodeNo",${cover}
     FROM episodes e
     JOIN dramas d ON d.id=e.drama_id AND d.status='published'
     ${playable}
     LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
     WHERE e.status='published' AND e.deleted_at IS NULL AND e.access_policy='free'
       AND ($1::uuid IS NULL OR e.id<$1)
     ORDER BY e.id DESC LIMIT 13`,
    [cursor],
  );
}

export function purchased(
  userId: string,
  cursor: string | null,
  series: SeriesFilter = 'all',
) {
  return query<
    Cover & {
      id: string;
      title: string;
      wholeDrama: boolean;
      episodeNo: number | null;
      publishedCount: number;
      episodeCount: number;
      seriesStatus: 'ongoing' | 'completed';
      categoryName: string | null;
      episodeId: string | null;
      positionMs: number;
    }
  >(
    `WITH owned AS (
       SELECT p.drama_id,bool_or(p.kind='drama') AS whole,
         array_agg(DISTINCT p.episode_id) FILTER(WHERE p.episode_id IS NOT NULL) AS episodes
       FROM entitlement_grants g JOIN commerce_products p ON p.id=g.product_id
       JOIN payment_transactions t ON t.id=g.transaction_id
       JOIN dramas series_drama ON series_drama.id=p.drama_id
       WHERE g.user_id=$1 AND g.revoked_at IS NULL AND NOT t.refunded
       AND ($2::uuid IS NULL OR p.drama_id<$2)
       AND ($3='all' OR series_drama.series_status=$3)
       GROUP BY p.drama_id ORDER BY p.drama_id DESC LIMIT 21
     )
     SELECT d.id,d.title,${cover},d.series_status AS "seriesStatus",c.name AS "categoryName",owned.whole AS "wholeDrama",
       COALESCE(cardinality(owned.episodes),0) AS "episodeCount",
       candidate.id AS "episodeId",candidate.episode_no AS "episodeNo",
       (SELECT count(*)::int FROM episodes e WHERE e.drama_id=d.id AND d.status='published' AND e.status='published') AS "publishedCount",
       CASE WHEN wp.episode_id=candidate.id THEN wp.position_ms::float8 ELSE 0 END AS "positionMs"
     FROM owned JOIN dramas d ON d.id=owned.drama_id
     LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
     LEFT JOIN watch_progress wp ON wp.user_id=$1 AND wp.drama_id=d.id
     LEFT JOIN LATERAL (
       SELECT e.id,e.episode_no FROM episodes e ${playable}
       WHERE d.status='published' AND e.drama_id=d.id AND e.status='published'
       AND (owned.whole OR e.id=ANY(owned.episodes))
       ORDER BY (e.id=wp.episode_id) DESC NULLS LAST,e.episode_no LIMIT 1
     ) candidate ON true
     ORDER BY d.id DESC`,
    [userId, cursor, series],
  );
}

export function groupAvailable(group: Group, db?: Db) {
  const table = group.kind === 'drama' ? 'dramas' : 'users';
  const condition =
    group.kind === 'drama'
      ? "status='published'"
      : "status='active' AND creator_enabled AND account_kind='registered'";
  return query<{ id: string }>(
    `SELECT id FROM ${table} WHERE id=$1 AND ${condition}${db ? ' FOR SHARE' : ''}`,
    [group.id],
    db,
  );
}

export function groups(
  kind: FanKind,
  userId: string | null,
  cursor: string | null,
  id: string | null,
) {
  const source =
    kind === 'drama'
      ? `SELECT d.id,d.title,d.summary,c.name AS "categoryName",${cover} FROM dramas d
       LEFT JOIN categories c ON c.id=d.category_id
       LEFT JOIN operation_assets a ON a.id=d.cover_asset_id AND a.status='ready' WHERE d.status='published'`
      : `SELECT u.id,COALESCE(nullif(u.display_name,''),(
         SELECT display_name FROM creator_applications WHERE applicant_id=u.id AND status='approved'
         ORDER BY created_at DESC,id DESC LIMIT 1
       ),'创作者') AS title,
         '与创作者和其他粉丝交流作品' AS summary,NULL::text AS "categoryName",u.avatar_id AS "avatarId",NULL::uuid AS "assetId",NULL::text AS bucket,NULL::text AS "objectKey"
       FROM users u WHERE u.status='active' AND u.creator_enabled AND u.account_kind='registered'`;
  const follows =
    kind === 'drama'
      ? 'SELECT FROM favorites WHERE user_id=$2 AND drama_id=s.id'
      : 'SELECT FROM creator_follows WHERE user_id=$2 AND creator_id=s.id';
  const membership =
    'SELECT FROM fan_members WHERE kind=$1 AND subject_id=s.id AND user_id=$2';
  const creatorList = kind === 'creator' && id === null;
  return query<
    Cover & {
      id: string;
      title: string;
      summary: string;
      following: boolean;
      joined: boolean;
      memberCount: number;
      representativeTitle: string | null;
      categoryName: string | null;
      avatarId?: string | null;
    }
  >(
    `WITH subjects AS (
      SELECT s.* FROM (${source}) s
      WHERE ($3::uuid IS NULL OR s.id<$3) AND ($4::uuid IS NULL OR s.id=$4)
      ${creatorList ? `AND EXISTS(${follows}) AND EXISTS(${membership})` : ''}
      ORDER BY s.id DESC LIMIT 21
    )
    SELECT s.*,work.title AS "representativeTitle",EXISTS(${follows}) AS following,
      EXISTS(${membership}) AS joined,
      coalesce(counts.total,0)::int AS "memberCount"
    FROM subjects s LEFT JOIN (
      SELECT subject_id,count(*) AS total FROM fan_members
      WHERE kind=$1 AND subject_id IN (SELECT id FROM subjects) GROUP BY subject_id
    ) counts ON counts.subject_id=s.id
    LEFT JOIN LATERAL (
      SELECT d.title FROM dramas d WHERE $1='creator' AND d.creator_user_id=s.id AND d.status='published'
      ORDER BY d.id DESC LIMIT 1
    ) work ON true ORDER BY s.id DESC`,
    [kind, userId, cursor, id],
  );
}

export function episodeSubject(episodeId: string, db?: Db) {
  return query<{
    dramaId: string;
    creatorId: string | null;
    creatorName: string | null;
  }>(
    `SELECT d.id AS "dramaId",u.id AS "creatorId",u.display_name AS "creatorName"
     FROM episodes e JOIN dramas d ON d.id=e.drama_id
     LEFT JOIN users u ON u.id=d.creator_user_id AND u.status='active' AND u.creator_enabled
     WHERE e.id=$1 AND e.status='published' AND d.status='published'` +
      (db ? ' FOR SHARE OF e,d' : ''),
    [episodeId],
    db,
  );
}

export const postColumns = (
  fallback: '$3' | '$4' | '$5' | '$6' | '$9',
) => `p.id,COALESCE(u.display_name,${fallback}::text) AS "displayName",
  p.body,p.message_sequence::text AS sequence,p.created_at::text AS "createdAt",
  (SELECT count(*)::int FROM discussion_likes l WHERE l.post_id=p.id) AS "likeCount"`;

const episodeCommentCount = `SELECT count(*)::int FROM discussion_posts p JOIN users u ON u.id=p.author_id
  WHERE p.episode_id=$1 AND p.hidden_at IS NULL AND u.status='active'`;

export async function discussionState(
  episodeId: string,
  dramaId: string,
  user: string | null,
) {
  const [state] = await query<{
    liked: boolean;
    following: boolean;
    likeCount: number;
    commentCount: number;
  }>(
    `SELECT EXISTS(SELECT FROM drama_likes WHERE user_id=$3 AND drama_id=$2) AS liked,
      EXISTS(SELECT FROM favorites WHERE user_id=$3 AND drama_id=$2) AS following,
      (SELECT count(*)::int FROM drama_likes WHERE drama_id=$2) AS "likeCount",
      (${episodeCommentCount}) AS "commentCount"`,
    [episodeId, dramaId, user],
  );
  return state;
}

export async function countEpisodeComments(episodeId: string, db: Db) {
  const [row] = await query<{ count: number }>(
    episodeCommentCount,
    [episodeId],
    db,
  );
  return row?.count ?? 0;
}

export async function countDramaLikes(dramaId: string, db: Db) {
  const [row] = await query<{ count: number }>(
    'SELECT count(*)::int FROM drama_likes WHERE drama_id=$1',
    [dramaId],
    db,
  );
  return row?.count ?? 0;
}

export async function countPostLikes(postId: string, db: Db) {
  const [row] = await query<{ count: number }>(
    'SELECT count(*)::int FROM discussion_likes WHERE post_id=$1',
    [postId],
    db,
  );
  return row?.count ?? 0;
}

export function comments(
  episodeId: string,
  cursor: string | null,
  viewer: string | null,
) {
  return query<DiscussionPost>(
    `SELECT ${postColumns('$4')}, EXISTS(SELECT FROM discussion_likes l WHERE l.user_id=$3 AND l.post_id=p.id) AS liked
     FROM discussion_posts p JOIN users u ON u.id=p.author_id
     WHERE p.episode_id=$1 AND p.hidden_at IS NULL AND u.status='active'
     AND ($2::uuid IS NULL OR (p.created_at,p.id)<
       (SELECT created_at,id FROM discussion_posts WHERE id=$2 AND episode_id=$1))
     ORDER BY p.created_at DESC,p.id DESC LIMIT 21`,
    [episodeId, cursor, viewer, brand.name + '用户'],
  );
}

export function groupPosts(
  group: Group,
  before: string | null,
  after: string | null,
  viewer: string | null,
) {
  return query<DiscussionPost>(
    `SELECT ${postColumns('$6')}, EXISTS(SELECT FROM discussion_likes l WHERE l.user_id=$5 AND l.post_id=p.id) AS liked
     FROM discussion_posts p JOIN users u ON u.id=p.author_id
     WHERE p.group_kind=$1 AND p.group_id=$2 AND p.hidden_at IS NULL AND u.status='active'
     AND ($3::bigint IS NULL OR p.message_sequence<$3) AND ($4::bigint IS NULL OR p.message_sequence>$4)
     ORDER BY p.message_sequence ${after === null ? 'DESC' : 'ASC'} LIMIT 21`,
    [group.kind, group.id, before, after, viewer, brand.name + '用户'],
  );
}

export function member(group: Group, userId: string, db?: Db) {
  return query<{ user_id: string }>(
    'SELECT user_id FROM fan_members WHERE kind=$1 AND subject_id=$2 AND user_id=$3' +
      (db ? ' FOR SHARE' : ''),
    [group.kind, group.id, userId],
    db,
  );
}

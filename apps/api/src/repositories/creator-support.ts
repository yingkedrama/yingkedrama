import { brand } from '../brand';
import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  CircleLedger,
  CircleReceipt,
  Guardian,
  CreatorUpdate,
  DramaReview,
  ReviewPage,
} from '@shortvideo/contracts';
import type { Cover } from './community';
import { postColumns } from './community';

export function lockAccounts(db: Db, sender: string, creator: string) {
  return query<{ id: string; creator: boolean }>(
    `SELECT id,creator_enabled AS creator FROM users
    WHERE id IN ($1,$2) AND status='active' AND account_kind='registered' ORDER BY id FOR UPDATE`,
    [sender, creator],
    db,
  );
}

export async function receipt(db: Db, sender: string, key: string) {
  return (
    await query<CircleReceipt & { creator: string }>(
      `SELECT id,creator_id AS creator,balance_after AS balance
    FROM rainbow_circle_gifts WHERE sender_id=$1 AND client_id=$2`,
      [sender, key],
      db,
    )
  )[0];
}

export async function spend(
  db: Db,
  sender: string,
  creator: string,
  key: string,
) {
  return (
    await query<CircleReceipt>(
      `WITH spent AS (
    UPDATE rainbow_circle_balances SET balance=balance-1 WHERE user_id=$1 AND balance>0 RETURNING balance
  ) INSERT INTO rainbow_circle_gifts(sender_id,creator_id,client_id,balance_after)
    SELECT $1,$2,$3,balance FROM spent RETURNING id,balance_after AS balance`,
      [sender, creator, key],
      db,
    )
  )[0];
}

export async function ledger(id: string) {
  return (
    await query<CircleLedger>(
      `WITH recent AS (
    (SELECT 'checkin-'||reward_date AS id, '连续签到' AS label,reward AS delta,created_at
      FROM daily_checkins WHERE user_id=$1 ORDER BY reward_date DESC LIMIT 30)
    UNION ALL
    (SELECT g.id::text,'送给'||CASE WHEN u.status='active' THEN coalesce(a.display_name,u.display_name,'创作者') ELSE '已注销用户' END,
      -1,g.created_at FROM rainbow_circle_gifts g JOIN users u ON u.id=g.creator_id
      LEFT JOIN LATERAL (SELECT display_name FROM creator_applications WHERE applicant_id=u.id AND status='approved'
       ORDER BY created_at DESC,id DESC LIMIT 1) a ON TRUE
      WHERE g.sender_id=$1 ORDER BY g.created_at DESC,g.id DESC LIMIT 30)
      UNION ALL
    (SELECT v.id::text,'CP 打榜 · '||d.title,-v.circles,v.created_at
      FROM cp_votes v JOIN dramas d ON d.id=v.drama_id
      WHERE v.user_id=$1 ORDER BY v.created_at DESC,v.id DESC LIMIT 30)
  ORDER BY created_at DESC,id DESC LIMIT 30
  ) SELECT coalesce((SELECT balance FROM rainbow_circle_balances WHERE user_id=$1),0) AS balance,
    EXISTS(SELECT FROM daily_checkins WHERE user_id=$1 AND reward_date=(now() AT TIME ZONE 'Asia/Shanghai')::date) AS "claimedToday",
    coalesce(json_agg(json_build_object('id',id,'label',label,'delta',delta,'createdAt',created_at)
       ORDER BY created_at DESC,id DESC),'[]'::json) AS items FROM recent`,
      [id],
    )
  )[0];
}

export function guardians(creator: string) {
  return query<Guardian>(
    `SELECT coalesce(u.display_name,$2::text) AS name,count(*)::int AS count
    FROM rainbow_circle_gifts g JOIN users u ON u.id=g.sender_id AND u.status='active'
    JOIN users c ON c.id=g.creator_id AND c.status='active' AND c.creator_enabled
    WHERE g.creator_id=$1 GROUP BY u.id ORDER BY count(*) DESC,min(g.created_at),u.id LIMIT 50`,
    [creator, brand.name + '用户'],
  );
}

export function updates(
  id: string,
  viewer: string | null,
  cursor: string | null,
  mixed = false,
  db?: Db,
) {
  return query<Cover & Omit<CreatorUpdate, 'coverUrl'>>(
    `WITH releases AS (
    SELECT d.id,d.id AS drama,false AS manual,d.title,d.cover_asset_id,d.category_id,d.summary,e.id AS episode,e.episode_no,e.published_at
    FROM dramas d JOIN users u ON u.id=d.creator_user_id AND u.status='active' AND u.creator_enabled
    JOIN LATERAL (SELECT id,episode_no,published_at FROM episodes WHERE drama_id=d.id AND status='published'
      ORDER BY published_at DESC,id DESC LIMIT 1) e ON true
    WHERE d.creator_user_id=$1 AND d.status='published'
  UNION ALL
    SELECT p.id,d.id,true,d.title,d.cover_asset_id,d.category_id,p.body,coalesce(p.episode_id,last.id),coalesce(ep.episode_no,0),p.created_at
    FROM creator_publications p JOIN dramas d ON d.id=p.drama_id AND d.creator_user_id=p.creator_id AND d.status='published'
    JOIN users u ON u.id=p.creator_id AND u.status='active' AND u.creator_enabled
    JOIN LATERAL (SELECT id FROM episodes WHERE drama_id=d.id AND status='published' ORDER BY published_at DESC,id DESC LIMIT 1) last ON true
    LEFT JOIN episodes ep ON ep.id=p.episode_id AND ep.drama_id=d.id AND ep.status='published'
    WHERE $4::boolean AND p.creator_id=$1 AND NOT p.deleted AND NOT p.hidden AND (p.episode_id IS NULL OR ep.id IS NOT NULL)
  ), page AS (SELECT * FROM releases WHERE $3::uuid IS NULL OR (published_at,id)<
      (SELECT published_at,id FROM releases WHERE id=$3) ORDER BY published_at DESC,id DESC LIMIT 13)
  SELECT r.id,r.manual,r.drama AS "dramaId",(SELECT count(*)::int FROM episodes WHERE drama_id=r.drama AND status='published') AS total,r.title,r.episode AS "episodeId",r.episode_no AS "episodeNo",r.published_at::text AS "createdAt",
    c.name AS "categoryName",a.id AS "assetId",a.bucket,a.object_key AS "objectKey",
    CASE WHEN r.manual THEN r.summary ELSE coalesce((SELECT p.body FROM discussion_posts p WHERE p.author_id=$1 AND p.episode_id=r.episode
      AND p.hidden_at IS NULL AND p.reply_to IS NULL ORDER BY p.created_at DESC,p.id DESC LIMIT 1),r.summary,'') END AS body,
    CASE WHEN r.manual THEN (SELECT count(*)::int FROM publication_comments pc JOIN users v ON v.id=pc.author_id AND v.status='active' WHERE pc.publication_id=r.id AND NOT pc.hidden) ELSE (SELECT count(*)::int FROM discussion_posts p JOIN users v ON v.id=p.author_id AND v.status='active'
      WHERE p.episode_id=r.episode AND p.hidden_at IS NULL) END AS "commentCount",
    CASE WHEN r.manual THEN (SELECT count(*)::int FROM publication_likes WHERE publication_id=r.id) ELSE (SELECT count(*)::int FROM drama_likes l WHERE l.drama_id=r.id) END AS "likeCount",
    CASE WHEN r.manual THEN EXISTS(SELECT FROM publication_likes WHERE publication_id=r.id AND user_id=$2) ELSE EXISTS(SELECT FROM drama_likes l WHERE l.drama_id=r.id AND l.user_id=$2) END AS liked
    FROM page r LEFT JOIN categories c ON c.id=r.category_id LEFT JOIN operation_assets a ON a.id=r.cover_asset_id AND a.status='ready'
    ORDER BY r.published_at DESC,r.id DESC`,
    [id, viewer, cursor, mixed],
    db,
  );
}

export async function reviewStats(id: string, viewer: string | null) {
  return (
    await query<Omit<ReviewPage, 'items' | 'popular' | 'nextCursor'>>(
      `SELECT c.id AS "creatorId",
    (SELECT count(*)::int FROM favorites f JOIN users u ON u.id=f.user_id AND u.status='active' WHERE f.drama_id=d.id) AS followers,
    (SELECT count(*)::int FROM discussion_posts p JOIN users u ON u.id=p.author_id AND u.status='active'
     JOIN episodes e ON e.id=p.episode_id AND e.status='published' WHERE e.drama_id=d.id AND p.hidden_at IS NULL) AS "commentCount",
    (SELECT round(avg(score),1)::float8 FROM drama_ratings r JOIN users u ON u.id=r.user_id AND u.status='active' WHERE r.drama_id=d.id) AS score,
    (SELECT score FROM drama_ratings r WHERE r.drama_id=d.id AND r.user_id=$2) AS "myScore"
    FROM dramas d LEFT JOIN users c ON c.id=d.creator_user_id AND c.creator_enabled AND c.status='active'
    WHERE d.id=$1 AND d.status='published'`,
      [id, viewer],
    )
  )[0];
}

export function reviews(
  id: string,
  viewer: string | null,
  cursor: string | null,
  hot = false,
) {
  return query<DramaReview>(
    `SELECT ${postColumns('$5')},e.id AS "episodeId",e.episode_no AS "episodeNo",
    EXISTS(SELECT FROM discussion_likes l WHERE l.user_id=$2 AND l.post_id=p.id) AS liked
    FROM discussion_posts p JOIN users u ON u.id=p.author_id AND u.status='active'
    JOIN episodes e ON e.id=p.episode_id AND e.status='published'
    JOIN dramas d ON d.id=e.drama_id AND d.status='published'
    WHERE e.drama_id=$1 AND p.hidden_at IS NULL
    AND ($3::uuid IS NULL OR (p.created_at,p.id)<(SELECT x.created_at,x.id FROM discussion_posts x
      JOIN episodes ep ON ep.id=x.episode_id WHERE x.id=$3 AND ep.drama_id=$1))
    ORDER BY ${hot ? '"likeCount" DESC,' : ''}p.created_at DESC,p.id DESC LIMIT $4`,
    [id, viewer, cursor, hot ? 2 : 21, brand.name + '用户'],
  );
}

export async function rate(db: Db, user: string, id: string, score: number) {
  return db.query(
    `INSERT INTO drama_ratings(user_id,drama_id,score)
    SELECT u.id,d.id,$3 FROM users u CROSS JOIN dramas d WHERE u.id=$1 AND u.status='active' AND u.account_kind='registered'
    AND d.id=$2 AND d.status='published' AND d.creator_user_id IS DISTINCT FROM u.id FOR SHARE OF u,d
    ON CONFLICT(user_id,drama_id) DO UPDATE SET score=excluded.score,updated_at=now()`,
    [user, id, score],
  );
}

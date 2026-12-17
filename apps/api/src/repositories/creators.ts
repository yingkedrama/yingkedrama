import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { uuid } from '@shortvideo/contracts';
import type {
  CreatorOption,
  CreatorOverview,
  CreatorWork,
  CreatorWorkPerformance,
} from '@shortvideo/contracts';

const owner =
  "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' AND creator_enabled";
const paymentJoins = `JOIN purchase_orders o ON o.product_id=cp.id
  JOIN payment_transactions t ON t.order_id=o.id`;
const verifiedSales = `o.created_at>=w.creator_bound_at
  AND t.created_at>=p.starts_at AND t.created_at<p.ends_at AND t.environment='live'`;
const salesColumns = `t.currency::text AS currency,
  sum(CASE WHEN t.refunded THEN 0 ELSE t.amount_minor END)::text AS "netMinor"`;

interface WorkCover {
  cover: { id: string; bucket: string; key: string; display: boolean } | null;
}

const presentationColumns = `c.name AS "categoryName",
  (SELECT count(*)::int FROM episodes e WHERE e.drama_id=w.id AND e.deleted_at IS NULL) AS "episodeCount",
  CASE WHEN a.id IS NOT NULL THEN json_build_object('id',a.id,'bucket',a.bucket,
    'key',a.object_key,'display',a.has_display_image IS TRUE) END AS cover`;
const presentationJoins = `LEFT JOIN categories c ON c.id=w.category_id
  LEFT JOIN operation_assets a ON a.id=w.cover_asset_id AND a.status='ready'`;

export function creatorOptions(search: string, cursor: string | null) {
  return query<CreatorOption>(
    `SELECT id,COALESCE(display_name,'故事收藏家') AS "displayName"
     FROM users WHERE creator_enabled AND status='active'
       AND ($1::uuid IS NULL OR id<$1)
       AND ($2='' OR id=$3::uuid OR lower(display_name)=lower($2))
     ORDER BY id DESC LIMIT 21`,
    [cursor, search, uuid.safeParse(search).data ?? null],
  );
}

export function accounts(search: string, cursor: string | null) {
  return query<
    CreatorOption & {
      status: string;
      createdAt: string;
      creatorEnabled: boolean;
    }
  >(
    `SELECT u.id,COALESCE(u.display_name,'故事收藏家') AS "displayName",u.status,
       (to_jsonb(u.created_at)#>>'{}') AS "createdAt",u.creator_enabled AS "creatorEnabled"
     FROM users u WHERE u.account_kind='registered' AND ($1::uuid IS NULL OR u.id<$1)
       AND ($2='' OR u.id=$3::uuid OR lower(u.display_name)=lower($2))
     ORDER BY u.id DESC LIMIT 21`,
    [cursor, search, uuid.safeParse(search).data ?? null],
  );
}

export async function activeCreator(id: string, db?: Db) {
  const [row] = await query(
    `SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' AND creator_enabled ${db ? 'FOR SHARE' : ''}`,
    [id],
    db,
  );
  return Boolean(row);
}

export async function setCreatorEnabled(db: Db, id: string, enabled: boolean) {
  const [row] = await query(
    `UPDATE users SET creator_enabled=$2,updated_at=now()
     WHERE id=$1 AND account_kind='registered' AND status<>'closed'
       AND (NOT $2 OR status='active') RETURNING id`,
    [id, enabled],
    db,
  );
  return Boolean(row);
}

export async function creatorWorks(
  userId: string,
  cursor: string | null,
  days: number,
  db?: Db,
  limit: 11 | 200 = 11,
) {
  const [result] = await query<{
    enabled: boolean;
    workCount: number;
    works: (CreatorWork & WorkCover)[];
  }>(
    `WITH owner AS (${owner}), works AS (
       SELECT d.id,d.title,d.creator_bound_at,d.category_id,d.cover_asset_id
       FROM dramas d JOIN owner ON owner.id=d.creator_user_id
       WHERE ($2::uuid IS NULL OR d.id<$2)
       ORDER BY d.id DESC LIMIT $4
     ), period AS (
       SELECT now() AS ends_at, now()-make_interval(hours=>24*$3::int) AS starts_at,
         now()-make_interval(hours=>48*$3::int) AS previous_at
     )
     SELECT EXISTS(SELECT FROM owner) AS enabled,
       (SELECT count(*)::int FROM dramas d JOIN owner ON owner.id=d.creator_user_id) AS "workCount",
       COALESCE((
       SELECT json_agg(work ORDER BY work.id DESC) FROM (
         SELECT w.id,w.title,(to_jsonb(w.creator_bound_at)#>>'{}') AS "boundAt",
           w.creator_bound_at<=p.previous_at AS "previousComplete",activity.*,favorite.favorites,revenue.sales,
           ${presentationColumns}
         FROM works w ${presentationJoins} CROSS JOIN period p
         CROSS JOIN LATERAL (
           SELECT
             count(DISTINCT playback_session_id) FILTER(WHERE received_at>=p.starts_at)::int AS plays,
             count(DISTINCT user_id) FILTER(WHERE received_at>=p.starts_at)::int AS viewers,
             count(DISTINCT playback_session_id) FILTER(WHERE received_at<p.starts_at)::int AS "previousPlays",
             count(DISTINCT user_id) FILTER(WHERE received_at<p.starts_at)::int AS "previousViewers"
           FROM playback_events
           WHERE drama_id=w.id AND event_type='start'
             AND received_at>=greatest(w.creator_bound_at,p.previous_at) AND received_at<p.ends_at
         ) activity
         CROSS JOIN LATERAL (
           SELECT count(*)::int AS favorites FROM favorites
           WHERE drama_id=w.id AND created_at>=w.creator_bound_at
         ) favorite
         CROSS JOIN LATERAL (
           SELECT COALESCE(json_agg(s ORDER BY s.currency),'[]') AS sales FROM (
             SELECT ${salesColumns} FROM commerce_products cp ${paymentJoins}
             WHERE cp.drama_id=w.id AND ${verifiedSales}
             GROUP BY t.currency
           ) s
         ) revenue
       ) work
     ),'[]') AS works`,
    [userId, cursor, days, limit],
    db,
  );
  return result;
}

export async function creatorOverview(userId: string, days: number, db?: Db) {
  const [result] = await query<
    Omit<CreatorOverview, 'topWorks'> & {
      topWorks: (CreatorWorkPerformance & WorkCover)[];
    }
  >(
    `WITH owner AS (${owner}), works AS (
       SELECT d.id,d.title,d.creator_bound_at,d.category_id,d.cover_asset_id
       FROM dramas d JOIN owner ON owner.id=d.creator_user_id
     ), period AS (
       SELECT now() AS ends_at, now()-make_interval(hours=>24*$2::int) AS starts_at,
         now()-make_interval(hours=>48*$2::int) AS previous_at
     ), sales_by_day AS (
       SELECT date_bin(interval '24 hours',t.created_at,p.starts_at) AS bucket,${salesColumns}
       FROM period p CROSS JOIN works w JOIN commerce_products cp ON cp.drama_id=w.id
       ${paymentJoins} WHERE o.created_at>=w.creator_bound_at AND t.environment='live'
         AND t.created_at>=p.previous_at AND t.created_at<p.ends_at
       GROUP BY bucket,t.currency
     ), sales_by_period AS (
       SELECT s.currency,(s.bucket>=p.starts_at) AS current_period,
         sum(s."netMinor"::numeric)::text AS "netMinor"
       FROM sales_by_day s CROSS JOIN period p GROUP BY s.currency,current_period
     ), sales_days AS (
       SELECT g.bucket,(to_jsonb(g.bucket+interval '24 hours')#>>'{}') AS "endsAt",
         COALESCE(json_agg(json_build_object('currency',s.currency,'netMinor',s."netMinor")
           ORDER BY s.currency) FILTER(WHERE s.currency IS NOT NULL),'[]') AS sales
       FROM period p CROSS JOIN generate_series(p.starts_at,p.ends_at-interval '24 hours',interval '24 hours') AS g(bucket)
       LEFT JOIN sales_by_day s ON s.bucket=g.bucket GROUP BY g.bucket
     ), events AS (
       SELECT e.drama_id,e.playback_session_id,e.user_id,(e.received_at>=p.starts_at) AS current_period
       FROM period p CROSS JOIN works w JOIN playback_events e ON e.drama_id=w.id
       WHERE e.event_type='start' AND e.received_at>=greatest(w.creator_bound_at,p.previous_at) AND e.received_at<p.ends_at
     ), activity AS (
       SELECT drama_id,
         count(DISTINCT playback_session_id) FILTER(WHERE current_period)::int AS plays,
         count(DISTINCT playback_session_id) FILTER(WHERE NOT current_period)::int AS previous_plays,
         count(DISTINCT user_id) FILTER(WHERE current_period)::int AS viewers,
         count(DISTINCT user_id) FILTER(WHERE NOT current_period)::int AS previous_viewers
       FROM events GROUP BY GROUPING SETS ((),(drama_id))
     ), ranked AS (
       SELECT w.*,COALESCE(a.plays,0) AS plays,COALESCE(a.previous_plays,0) AS previous_plays
       FROM works w LEFT JOIN activity a ON a.drama_id=w.id
       ORDER BY plays DESC,w.id DESC LIMIT 3
     ), top_works AS (
       SELECT w.id,w.title,w.plays,w.previous_plays AS "previousPlays",
         w.creator_bound_at<=p.previous_at AS "previousComplete",${presentationColumns}
       FROM ranked w ${presentationJoins} CROSS JOIN period p
     )
     SELECT (SELECT count(*)::int FROM works) AS "workCount",a.plays,a.viewers,
       (SELECT coalesce(sum(t.plays),0)::float8 FROM creator_play_totals t JOIN works w
          ON w.id=t.drama_id AND t.bound_at=w.creator_bound_at) AS "totalPlays",
       (SELECT count(*)::int FROM favorites f JOIN works w ON w.id=f.drama_id
        WHERE f.created_at>=w.creator_bound_at) AS favorites,
       COALESCE((SELECT json_agg(json_build_object('currency',currency,'netMinor',"netMinor") ORDER BY currency)
         FROM sales_by_period WHERE current_period),'[]') AS sales,
       (SELECT json_agg(json_build_object('endsAt',d."endsAt",'sales',d.sales) ORDER BY d.bucket) FROM sales_days d) AS "salesDays",
       CASE WHEN EXISTS(SELECT FROM works) AND NOT EXISTS(SELECT FROM works WHERE creator_bound_at>p.previous_at)
         THEN json_build_object('plays',a.previous_plays,'viewers',a.previous_viewers,'sales',
           COALESCE((SELECT json_agg(json_build_object('currency',currency,'netMinor',"netMinor") ORDER BY currency)
             FROM sales_by_period WHERE NOT current_period),'[]')) END AS previous,
       COALESCE((SELECT json_agg(w ORDER BY w.plays DESC,w.id DESC) FROM top_works w),'[]') AS "topWorks"
     FROM activity a CROSS JOIN period p WHERE a.drama_id IS NULL AND EXISTS(SELECT FROM owner)`,
    [userId, days],
    db,
  );
  return result;
}

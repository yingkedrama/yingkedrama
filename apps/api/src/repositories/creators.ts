import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { uuid } from '@shortvideo/contracts';
import type {
  CreatorOption,
  CreatorOverview,
  CreatorWork,
} from '@shortvideo/contracts';

const owner =
  "SELECT id FROM users WHERE id=$1 AND status='active' AND creator_enabled";
const paymentJoins = `JOIN purchase_orders o ON o.product_id=cp.id
  JOIN payment_transactions t ON t.order_id=o.id`;
const verifiedSales = `o.created_at>=w.creator_bound_at
  AND t.created_at>=p.starts_at AND t.created_at<p.ends_at AND t.environment='live'`;
const salesColumns = `t.currency::text AS currency,
  sum(CASE WHEN t.refunded THEN 0 ELSE t.amount_minor END)::text AS "netMinor"`;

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
    `SELECT id FROM users WHERE id=$1 AND status='active' AND creator_enabled ${db ? 'FOR SHARE' : ''}`,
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
) {
  const [result] = await query<{ enabled: boolean; works: CreatorWork[] }>(
    `WITH owner AS (${owner}), works AS (
       SELECT d.id,d.title,d.creator_bound_at
       FROM dramas d JOIN owner ON owner.id=d.creator_user_id
       WHERE ($2::uuid IS NULL OR d.id<$2)
       ORDER BY d.id DESC LIMIT 11
     ), period AS (
       SELECT now() AS ends_at, now()-make_interval(days=>$3::int) AS starts_at,
         now()-make_interval(days=>2*$3::int) AS previous_at
     )
     SELECT EXISTS(SELECT FROM owner) AS enabled,COALESCE((
       SELECT json_agg(work ORDER BY work.id DESC) FROM (
         SELECT w.id,w.title,(to_jsonb(w.creator_bound_at)#>>'{}') AS "boundAt",
           w.creator_bound_at<=p.previous_at AS "previousComplete",activity.*,favorite.favorites,revenue.sales
         FROM works w CROSS JOIN period p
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
    [userId, cursor, days],
  );
  return result;
}

export async function creatorOverview(userId: string, days: number) {
  const [result] = await query<CreatorOverview>(
    `WITH owner AS (${owner}), works AS (
       SELECT d.id,d.creator_bound_at FROM dramas d JOIN owner ON owner.id=d.creator_user_id
     ), period AS (
       SELECT now() AS ends_at, now()-make_interval(days=>$2::int) AS starts_at
     ), sales AS (
       SELECT ${salesColumns}
       FROM period p CROSS JOIN works w JOIN commerce_products cp ON cp.drama_id=w.id
       ${paymentJoins} WHERE ${verifiedSales} GROUP BY t.currency
     )
     SELECT (SELECT count(*)::int FROM works) AS "workCount",activity.*,
       (SELECT count(*)::int FROM favorites f JOIN works w ON w.id=f.drama_id
        WHERE f.created_at>=w.creator_bound_at) AS favorites,
       COALESCE((SELECT json_agg(s ORDER BY s.currency) FROM sales s),'[]') AS sales
     FROM (
       SELECT count(DISTINCT e.playback_session_id)::int AS plays, count(DISTINCT e.user_id)::int AS viewers
       FROM period p CROSS JOIN works w JOIN playback_events e ON e.drama_id=w.id
       WHERE e.event_type='start' AND e.received_at>=greatest(w.creator_bound_at,p.starts_at) AND e.received_at<p.ends_at
     ) activity WHERE EXISTS(SELECT FROM owner)`,
    [userId, days],
  );
  return result;
}

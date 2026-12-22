import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { RankingItem, RankingKind } from '@shortvideo/contracts';
import type { Cover } from './community';

export async function checkinDate(db: Db) {
  const [day] = await query<{ day: string }>(
    "SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day",
    [],
    db,
  );
  return day;
}

export async function checkinSnapshot(db: Db, userId: string, day: string) {
  const [row] = await query<{
    balance: number;
    cycleDay: number | null;
    claimedToday: boolean;
  }>(
    `SELECT COALESCE(b.balance,0) AS balance, recent.cycle_day AS "cycleDay",
      COALESCE(recent.reward_date=$2::date,false) AS "claimedToday"
      FROM (SELECT $1::uuid AS user_id) account
      LEFT JOIN rainbow_circle_balances b USING (user_id)
      LEFT JOIN LATERAL (
        SELECT cycle_day,reward_date FROM daily_checkins c
        WHERE c.user_id=account.user_id AND c.reward_date BETWEEN $2::date-1 AND $2::date
        ORDER BY c.reward_date DESC LIMIT 1
      ) recent ON TRUE`,
    [userId, day],
    db,
  );
  return row;
}

export async function addCheckin(
  db: Db,
  userId: string,
  day: string,
  cycleDay: number,
  reward: number,
) {
  await db.query(
    'INSERT INTO daily_checkins(user_id,reward_date,cycle_day,reward) VALUES ($1,$2,$3,$4)',
    [userId, day, cycleDay, reward],
  );
  await db.query(
    `INSERT INTO rainbow_circle_balances(user_id,balance) VALUES($1,$2)
      ON CONFLICT(user_id) DO UPDATE SET balance=rainbow_circle_balances.balance+excluded.balance`,
    [userId, reward],
  );
}

type CpAvatar = Cover & { name: string };
type RankingRow = Omit<RankingItem, 'coverUrl' | 'cpAvatars'> &
  Cover & { avatars?: CpAvatar[] };

export function currentRankingMonth() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);
}
export function ranking(kind: RankingKind, month = currentRankingMonth()) {
  const activity =
    kind === 'popular'
      ? `SELECT p.drama_id,count(DISTINCT p.playback_session_id)::float8 AS score
       FROM playback_events p JOIN episodes e ON e.id=p.episode_id AND e.status='published'
       WHERE p.event_type='start' AND p.received_at>=now()-INTERVAL '30 days'
       GROUP BY p.drama_id`
      : 'SELECT NULL::uuid AS drama_id,0::float8 AS score WHERE FALSE';
  return query<RankingRow>(
    `WITH activity AS (${activity})
     SELECT d.id,CASE WHEN $1='cp' THEN d.cp_name ELSE d.title END AS title,
       d.title AS "dramaTitle",c.name AS "categoryName",d.series_status AS "seriesStatus",
       (SELECT count(*)::int FROM episodes e WHERE e.drama_id=d.id AND e.status='published') AS "publishedCount",
       CASE WHEN $1='cp' THEN COALESCE(s.score,0)::float8 ELSE COALESCE(r.score,0) END AS score,
       a.id AS "assetId",a.bucket,a.object_key AS "objectKey",
       CASE WHEN $1='cp' THEN $2::text END AS "cpMonth",
       CASE WHEN $1='cp' THEN COALESCE(avatars.covers,'[]'::jsonb) ELSE '[]'::jsonb END AS avatars
     FROM dramas d
     JOIN operation_assets a ON a.id=CASE WHEN $1='cp' THEN COALESCE(d.cp_cover_asset_id,d.ranking_cover_asset_id,d.cover_asset_id) ELSE COALESCE(d.ranking_cover_asset_id,d.cover_asset_id) END
     LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN activity r ON r.drama_id=d.id
     LEFT JOIN cp_month_scores s ON $1='cp' AND s.month=($2||'-01')::date AND s.drama_id=d.id
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(jsonb_build_object('name',p.character_name,'assetId',pa.id,'bucket',pa.bucket,'objectKey',pa.object_key)
         ORDER BY CASE WHEN p.id=d.cp_first_cast_id THEN 0 ELSE 1 END) AS covers
       FROM drama_cast p LEFT JOIN operation_assets pa ON pa.id=p.image_asset_id AND pa.status='ready'
       WHERE p.drama_id=d.id AND p.id IN (d.cp_first_cast_id,d.cp_second_cast_id)
     ) avatars ON $1='cp'
     WHERE d.status='published' AND a.status='ready'
       AND ($1<>'cp' OR (d.cp_name IS NOT NULL AND COALESCE(d.cp_enabled,true)))
     ORDER BY score DESC,COALESCE(s.user_circles,0) DESC,d.published_at DESC,d.id DESC LIMIT 20`,
    [kind, month],
  );
}

import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  CpAdminEntry,
  CpEntryFilter,
  CpHistoryItem,
  CpResult,
  CpScore,
  CpVoteReceipt,
} from '@shortvideo/contracts';

const eligibility = `d.status='published' AND d.cp_name IS NOT NULL AND COALESCE(d.cp_enabled,true)
  AND EXISTS(SELECT 1 FROM operation_assets a
    WHERE a.id=COALESCE(d.cp_cover_asset_id,d.ranking_cover_asset_id,d.cover_asset_id) AND a.status='ready')`;
const order =
  'COALESCE(s.score,0) DESC,COALESCE(s.user_circles,0) DESC,d.published_at DESC,d.id DESC';
const entryColumns = `d.id,d.title,(d.status='published') AS published,d.cp_name AS name,
  (d.cp_name IS NOT NULL AND COALESCE(d.cp_enabled,true)) AS enabled,
  d.cp_first_cast_id AS "firstCastId",d.cp_second_cast_id AS "secondCastId",
  d.row_version::text AS "rowVersion"`;
const scoreColumns = `COALESCE(s.score,0)::float8 AS score,COALESCE(s.user_circles,0)::float8 AS "userCircles",
  COALESCE(s.row_version,0)::text AS "scoreVersion"`;

export async function currentCpMonth(db?: Db) {
  const [row] = await query<{ month: string }>(
    "SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai','YYYY-MM') AS month",
    [],
    db,
  );
  if (!row) throw new Error('Missing current month');
  return row.month;
}

export async function lockCpMonth(db: Db, month: string, settling = false) {
  await db.query(
    settling
      ? "SELECT pg_advisory_xact_lock(42021,replace($1,'-','')::int)"
      : "SELECT pg_advisory_xact_lock_shared(42021,replace($1,'-','')::int)",
    [month],
  );
}

export const cpEntries = (
  month: string,
  cursor: string | null,
  term: string,
  filter: CpEntryFilter,
) =>
  query<CpAdminEntry>(
    `SELECT ${entryColumns},${scoreColumns}
     FROM dramas d LEFT JOIN cp_month_scores s ON s.drama_id=d.id AND s.month=$1::date
     WHERE d.archived_at IS NULL AND (
       ($4='history' AND s.drama_id IS NOT NULL) OR
       (d.status='published' AND ($4='published' OR
         ($4 IN ('enabled','disabled') AND (d.cp_name IS NOT NULL AND COALESCE(d.cp_enabled,true))=($4='enabled'))))
     )
       AND ($2::uuid IS NULL OR d.id<$2) AND ($3='' OR strpos(lower(d.title),lower($3))>0 OR strpos(lower(d.cp_name),lower($3))>0)
     ORDER BY d.id DESC LIMIT 51`,
    [month + '-01', cursor, term, filter],
  );

export const cpResult = async (month: string | null, db?: Db) =>
  (
    await query<CpResult>(
      `SELECT to_char(month,'YYYY-MM') AS month,winners,settled_at::text AS "settledAt"
     FROM cp_month_results WHERE ($1::date IS NULL OR month=$1::date) ORDER BY month DESC LIMIT 1`,
      [month ? month + '-01' : null],
      db,
    )
  )[0] ?? null;

export const lockScore = async (db: Db, month: string, id: string) =>
  (
    await query<CpScore>(
      `SELECT ${scoreColumns} FROM cp_month_scores s WHERE s.month=$1::date AND s.drama_id=$2 FOR UPDATE`,
      [month + '-01', id],
      db,
    )
  )[0];

export async function ensureScore(db: Db, month: string, id: string) {
  await db.query(
    'INSERT INTO cp_month_scores(month,drama_id) VALUES($1::date,$2) ON CONFLICT DO NOTHING',
    [month + '-01', id],
  );
}

export const cpEligible = async (db: Db, id: string) =>
  (
    await query<{ id: string }>(
      `SELECT d.id FROM dramas d WHERE d.id=$1 AND ${eligibility} FOR SHARE`,
      [id],
      db,
    )
  )[0];

export const cpVoteReceipt = async (db: Db, user: string, key: string) =>
  (
    await query<CpVoteReceipt & { dramaId: string; circles: number }>(
      `SELECT id,to_char(month,'YYYY-MM') AS month,drama_id AS "dramaId",circles,
       balance_after AS balance,score_after::float8 AS score
     FROM cp_votes WHERE user_id=$1 AND client_id=$2`,
      [user, key],
      db,
    )
  )[0];

export const spendVote = async (
  db: Db,
  user: string,
  dramaId: string,
  month: string,
  clientId: string,
  circles: number,
) =>
  (
    await query<CpVoteReceipt>(
      `WITH spent AS (
     UPDATE rainbow_circle_balances SET balance=balance-$5
     WHERE user_id=$1 AND balance>=$5 RETURNING balance
   ), tally AS (
     UPDATE cp_month_scores SET score=score+$5,user_circles=user_circles+$5,row_version=row_version+1
     WHERE month=$3::date AND drama_id=$2 AND EXISTS(SELECT 1 FROM spent) RETURNING score
   )
   INSERT INTO cp_votes(user_id,drama_id,month,client_id,circles,balance_after,score_after)
   SELECT $1,$2,$3,$4,$5,spent.balance,tally.score FROM spent CROSS JOIN tally
   RETURNING id,to_char(month,'YYYY-MM') AS month,balance_after AS balance,score_after::float8 AS score`,
      [user, dramaId, month + '-01', clientId, circles],
      db,
    )
  )[0];

export async function changeScore(
  db: Db,
  month: string,
  id: string,
  before: number,
  after: number,
  reason: string,
  operator: string | null,
) {
  await db.query(
    'UPDATE cp_month_scores SET score=$3,row_version=row_version+1 WHERE month=$1::date AND drama_id=$2',
    [month + '-01', id, after],
  );
  await db.query(
    `INSERT INTO cp_score_adjustments(month,drama_id,score_before,score_after,reason,operator_id)
     VALUES($1::date,$2,$3,$4,$5,$6)`,
    [month + '-01', id, before, after, reason, operator],
  );
}

export const cpScoreHistory = (month: string, id: string) =>
  query<CpHistoryItem>(
    `WITH history AS (
       (SELECT id,'vote' AS kind,circles::float8 AS delta,score_after::float8 AS score,
         NULL::text AS reason,NULL::uuid AS "operatorId",created_at
        FROM cp_votes WHERE month=$1::date AND drama_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50)
       UNION ALL
       (SELECT id,'adjustment', (score_after-score_before)::float8,score_after::float8,reason,operator_id,created_at
        FROM cp_score_adjustments WHERE month=$1::date AND drama_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50)
     ) SELECT * FROM history ORDER BY created_at DESC,id DESC LIMIT 50`,
    [month + '-01', id],
  );

export type WinnerCandidate = {
  id: string;
  title: string;
  name: string;
  score: number;
  userCircles: number;
};

export const winnerCandidates = (db: Db, month: string) =>
  query<WinnerCandidate>(
    `SELECT d.id,d.title,d.cp_name AS name,s.score::float8 AS score,s.user_circles::float8 AS "userCircles"
     FROM cp_month_scores s JOIN dramas d ON d.id=s.drama_id
     WHERE s.month=$1::date AND s.score>0 AND ${eligibility} ORDER BY ${order} LIMIT 5`,
    [month + '-01'],
    db,
  );

export const scoreRank = async (month: string, id: string, score: number) =>
  (
    await query<{ rank: number }>(
      `WITH target AS (
       SELECT d.id,d.published_at,COALESCE(s.user_circles,0) AS user_circles
       FROM dramas d LEFT JOIN cp_month_scores s ON s.drama_id=d.id AND s.month=$1::date
       WHERE d.id=$2 AND ${eligibility}
     )
     SELECT (1+count(*))::int AS rank FROM target t CROSS JOIN dramas d
     LEFT JOIN cp_month_scores s ON s.drama_id=d.id AND s.month=$1::date
     WHERE ${eligibility} AND d.id<>t.id
       AND (COALESCE(s.score,0),COALESCE(s.user_circles,0),d.published_at,d.id)>
         ($3::bigint,t.user_circles,t.published_at,t.id)
     HAVING EXISTS (SELECT 1 FROM target)`,
      [month + '-01', id, score],
    )
  )[0]?.rank ?? null;

export const saveCpResult = (
  db: Db,
  month: string,
  winners: CpResult['winners'],
) =>
  query<CpResult>(
    `INSERT INTO cp_month_results(month,winners) VALUES($1::date,$2::jsonb)
     RETURNING to_char(month,'YYYY-MM') AS month,winners,settled_at::text AS "settledAt"`,
    [month + '-01', JSON.stringify(winners)],
    db,
  );

export const cpEntryDetails = async (db: Db, id: string) =>
  (
    await query<{ status: string; rowVersion: string }>(
      'SELECT status,row_version::text AS "rowVersion" FROM dramas WHERE id=$1 AND archived_at IS NULL FOR UPDATE',
      [id],
      db,
    )
  )[0];

export async function updateCpEntry(
  db: Db,
  id: string,
  name: string | null,
  enabled: boolean,
  first: string | null,
  second: string | null,
) {
  return query<{ rowVersion: string }>(
    `UPDATE dramas SET cp_name=$2::varchar,cp_enabled=$3,cp_first_cast_id=$4,cp_second_cast_id=$5,
       cp_cover_asset_id=CASE WHEN $2::varchar IS NULL THEN NULL ELSE cp_cover_asset_id END,
       row_version=row_version+1,updated_at=now() WHERE id=$1 RETURNING row_version::text AS "rowVersion"`,
    [id, name, enabled, first, second],
    db,
  );
}

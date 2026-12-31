import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { maxDramaEpisodes } from '@shortvideo/contracts';
import type {
  Drama,
  DramaCpSettings,
  DramaSeriesStatus,
  CreatorMatch,
  SeriesFilter,
  AdminDrama,
  Episode,
  Asset,
  Banner,
  Category,
  AdminCategory,
  Overview,
  Recommendation,
  Analytics,
  DailyPlaybackPerformance,
  PlaybackEvent,
  CreatedEpisode,
  EpisodeUploadTarget,
} from '@shortvideo/contracts';

export type FeaturedCover = {
  id: string;
  bucket: string;
  objectKey: string;
  hasDisplayImage: boolean | null;
};
export interface DramaRow extends Drama {
  featuredCover?: FeaturedCover | null | undefined;
  coverBucket: string | null;
  coverKey: string | null;
  coverHasDisplayImage: boolean | null;
  coverHasCardImage: boolean | null;
}
export interface DramaEditorRow
  extends DramaRow,
    Pick<DramaCpSettings, 'cpName' | 'cpCoverAssetId'> {
  sourceCover: FeaturedCover | null;
  rankingCover: FeaturedCover | null;
  cpCoverBucket: string | null;
  cpCoverKey: string | null;
}
export interface AssetRow extends Asset {
  bucket: string;
  objectKey: string;
}
export interface BannerRow extends Banner {
  featuredCover?: FeaturedCover | null | undefined;
  bucket: string;
  objectKey: string;
  hasDisplayImage: boolean | null;
}
export const categories = (db?: Db) =>
  query<Category>(
    'SELECT id,name,slug FROM categories WHERE enabled ORDER BY sort_order,id LIMIT 100',
    [],
    db,
  );
const adminCategoryColumns =
  'id,name,slug,sort_order AS "sortOrder",enabled,row_version::text AS "rowVersion"';
export const adminCategories = (limit: number, cursor?: string) =>
  query<AdminCategory>(
    `SELECT ${adminCategoryColumns} FROM categories
     WHERE $1::uuid IS NULL OR (sort_order,id) >
       (SELECT sort_order,id FROM categories WHERE id=$1)
     ORDER BY sort_order,id LIMIT $2`,
    [cursor ?? null, limit + 1],
  );
export const createCategory = async (
  db: Db,
  input: Pick<AdminCategory, 'name' | 'sortOrder' | 'enabled'>,
) =>
  (
    await query<AdminCategory>(
      `INSERT INTO categories(slug,name,sort_order,enabled)
       VALUES('category-'||gen_random_uuid()::text,$1,$2,$3) RETURNING ${adminCategoryColumns}`,
      [input.name, input.sortOrder, input.enabled],
      db,
    )
  )[0];
export const updateCategory = async (
  db: Db,
  id: string,
  version: string,
  input: Pick<AdminCategory, 'name' | 'sortOrder' | 'enabled'>,
) =>
  (
    await query<AdminCategory>(
      `UPDATE categories SET name=$3,sort_order=$4,enabled=$5,
       row_version=row_version+1,updated_at=now()
       WHERE id=$1 AND row_version=$2 RETURNING ${adminCategoryColumns}`,
      [id, version, input.name, input.sortOrder, input.enabled],
      db,
    )
  )[0];
export const enabledCategory = async (db: Db, id: string) =>
  (
    await query<{ id: string }>(
      'SELECT id FROM categories WHERE id=$1 AND enabled FOR SHARE',
      [id],
      db,
    )
  )[0];
const featuredCoverColumn = `(SELECT jsonb_build_object('id',fa.id,'bucket',fa.bucket,'objectKey',fa.object_key,'hasDisplayImage',fa.has_display_image)
  FROM operation_assets fa WHERE fa.id=d.featured_cover_asset_id AND fa.status='ready') AS "featuredCover"`;
const dramaColumns = `${featuredCoverColumn},d.id,d.title,d.summary,d.category_id AS "categoryId",c.name AS "categoryName",d.cover_asset_id AS "coverAssetId",a.bucket AS "coverBucket",a.object_key AS "coverKey",a.has_display_image AS "coverHasDisplayImage",a.has_card_image AS "coverHasCardImage",d.status,d.series_status AS "seriesStatus",d.row_version::text AS "rowVersion",(to_jsonb(d.created_at)#>>'{}') AS "createdAt",(to_jsonb(d.updated_at)#>>'{}') AS "updatedAt",(SELECT count(*)::int FROM episodes e WHERE e.drama_id=d.id AND (e.deleted_at IS NULL OR e.status_before_drama_archive IS NOT NULL)) AS "episodeCount",(SELECT count(*)::int FROM episodes e JOIN media_versions v ON v.id=e.active_media_version_id WHERE e.drama_id=d.id AND e.deleted_at IS NULL AND v.status='ready') AS "readyCount",(SELECT count(*)::int FROM episodes e WHERE e.drama_id=d.id AND e.status='published') AS "publishedCount"`;
const editorCoverColumns = `(SELECT jsonb_build_object('id',ca.id,'bucket',ca.bucket,'objectKey',ca.object_key,'hasDisplayImage',ca.has_display_image) FROM operation_assets ca WHERE ca.id=d.cover_source_asset_id AND ca.status='ready') AS "sourceCover",
  (SELECT jsonb_build_object('id',ra.id,'bucket',ra.bucket,'objectKey',ra.object_key,'hasDisplayImage',ra.has_display_image) FROM operation_assets ra WHERE ra.id=d.ranking_cover_asset_id AND ra.status='ready') AS "rankingCover"`;
const dramaCpColumns = `${editorCoverColumns},d.cp_name AS "cpName",d.cp_cover_asset_id AS "cpCoverAssetId",
  cp.bucket AS "cpCoverBucket",cp.object_key AS "cpCoverKey"`;
export async function updateDramaSeriesStatus(
  db: Db,
  id: string,
  rowVersion: string,
  seriesStatus: DramaSeriesStatus,
) {
  const [row] = await query<Pick<Drama, 'id' | 'rowVersion' | 'seriesStatus'>>(
    `UPDATE dramas SET series_status=$3,row_version=row_version+1,updated_at=now()
     WHERE id=$1 AND archived_at IS NULL AND row_version=$2
     RETURNING id,row_version::text AS "rowVersion",series_status AS "seriesStatus"`,
    [id, rowVersion, seriesStatus],
    db,
  );
  return row;
}
const creatorBindingLocked = `(d.creator_user_id IS NOT NULL AND (d.published_at IS NOT NULL OR EXISTS (
  SELECT FROM episodes e JOIN upload_sessions s ON s.episode_id=e.id
  WHERE e.drama_id=d.id AND s.kind='video'
)))`;
export async function adminDramaById(id: string) {
  const [row] = await query<DramaEditorRow & Omit<AdminDrama, 'cpCoverUrl'>>(
    `SELECT ${dramaColumns},${dramaCpColumns},d.creator_user_id AS "creatorUserId",
       CASE WHEN u.id IS NOT NULL THEN COALESCE(u.display_name,'故事收藏家') END AS "creatorName",
       ${creatorBindingLocked} AS "creatorBindingLocked"
     FROM dramas d LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
     LEFT JOIN operation_assets cp ON cp.id=d.cp_cover_asset_id AND cp.status='ready'
     LEFT JOIN users u ON u.id=d.creator_user_id WHERE d.id=$1 AND d.archived_at IS NULL`,
    [id],
  );
  return row;
}
export async function creatorDramaById(id: string, db: Db) {
  const [row] = await query<DramaEditorRow>(
    `SELECT ${dramaColumns},${dramaCpColumns} FROM dramas d
     LEFT JOIN categories c ON c.id=d.category_id
     LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
     LEFT JOIN operation_assets cp ON cp.id=d.cp_cover_asset_id AND cp.status='ready'
     WHERE d.id=$1 AND d.archived_at IS NULL`,
    [id],
    db,
  );
  return row;
}
export async function lockDramaBinding(db: Db, id: string, version: string) {
  const [row] = await query<{
    creatorUserId: string | null;
    categoryId: string | null;
    cpName: string | null;
    cpCoverAssetId: string | null;
    coverAssetId: string | null;
  }>(
    'SELECT cp_name AS "cpName",cp_cover_asset_id AS "cpCoverAssetId",cover_asset_id AS "coverAssetId",creator_user_id AS "creatorUserId",category_id AS "categoryId" FROM dramas WHERE id=$1 AND archived_at IS NULL AND row_version=$2 FOR UPDATE',
    [id, version],
    db,
  );
  if (!row) return undefined;
  // Read upload reservations after obtaining the drama lock.
  const [binding] = await query<{ locked: boolean }>(
    `SELECT ${creatorBindingLocked} AS locked FROM dramas d WHERE d.id=$1`,
    [id],
    db,
  );
  return { ...row, locked: binding?.locked ?? true };
}
export async function episodeCreator(episodeId: string, db?: Db) {
  const [row] = await query<{ creatorUserId: string | null }>(
    `SELECT d.creator_user_id AS "creatorUserId" FROM episodes e
     JOIN dramas d ON d.id=e.drama_id WHERE e.id=$1 AND e.deleted_at IS NULL
     ${db ? 'FOR KEY SHARE OF e FOR SHARE OF d' : ''}`,
    [episodeId],
    db,
  );
  return row;
}
export const dramaById = async (id: string, db?: Db) =>
  (
    await query<DramaRow>(
      `SELECT ${dramaColumns} FROM dramas d LEFT JOIN categories c ON c.id=d.category_id LEFT JOIN operation_assets a ON a.id=d.cover_asset_id WHERE d.id=$1 AND d.archived_at IS NULL`,
      [id],
      db,
    )
  )[0];

export async function publishedDramaShare(id: string) {
  const [row] = await query<{
    title: string;
    summary: string;
    cover: {
      bucket: string;
      objectKey: string;
      hasCardImage: boolean | null;
      hasDisplayImage: boolean | null;
    } | null;
  }>(
    `SELECT d.title,d.summary,
      CASE WHEN a.id IS NOT NULL THEN jsonb_build_object(
        'bucket',a.bucket,'objectKey',a.object_key,
        'hasCardImage',a.has_card_image,'hasDisplayImage',a.has_display_image
      ) END AS cover
     FROM dramas d LEFT JOIN operation_assets a ON a.id=d.cover_asset_id
       AND a.status='ready'
     WHERE d.id=$1 AND d.status='published'`,
    [id],
  );
  return row;
}
// Only match evidence in public catalog text. Keep unclassified works in the unfiltered list.
const eras = {
  modern: '现代|都市|当代|职场|校园|总裁|豪门|娱乐圈|白领|大学|公司|婚恋',
  ancient: '古代|古风|古装|宫廷|皇帝|王爷|将军|王朝|宫斗|宅斗|古言',
  fantasy: '架空|奇幻|仙侠|玄幻|修仙|异世|异界|穿越|魔法|科幻',
};
const plots = {
  duo: '双强|强强|势均力敌|棋逢对手',
  crush: '暗恋|单恋|暗自喜欢|偷偷喜欢',
  reunion: '重逢|久别|再遇|破镜重圆|再相逢|再次相遇|重遇',
};
export async function dramas(
  filters: {
    limit: number;
    cursor?: string | undefined;
    q: string;
    status?: string | undefined;
    categoryId?: string | undefined;
    creatorUserId?: string | undefined;
    view?: 'active' | 'recycle';
    series?: SeriesFilter | undefined;
    likedBy?: string | undefined;
    era?: keyof typeof eras | undefined;
    plot?: keyof typeof plots | undefined;
  },
  published = false,
  db?: Db,
) {
  return query<DramaRow>(
    `SELECT ${dramaColumns} FROM dramas d LEFT JOIN categories c ON c.id=d.category_id LEFT JOIN operation_assets a ON a.id=d.cover_asset_id WHERE d.archived_at IS ${filters.view === 'recycle' ? 'NOT NULL' : 'NULL'} AND ($1::uuid IS NULL OR d.id<$1) AND ($2='' OR d.title ILIKE '%'||$2||'%') AND ($3::text IS NULL OR d.status=$3) AND ($4::uuid IS NULL OR d.category_id=$4) AND ($6::uuid IS NULL OR d.creator_user_id=$6)
       AND ($7::text IS NULL OR d.series_status=$7)
       AND ($9::text IS NULL OR concat_ws(' ',c.name,d.title,d.summary) ~ $9)
       AND ($10::text IS NULL OR concat_ws(' ',c.name,d.title,d.summary) ~ $10)
       AND ($8::uuid IS NULL OR EXISTS(SELECT FROM drama_likes l WHERE l.user_id=$8 AND l.drama_id=d.id)) ${published ? "AND d.status='published' AND a.status='ready'" : ''} ORDER BY d.id DESC LIMIT $5`,
    [
      filters.cursor ?? null,
      filters.q,
      published ? 'published' : (filters.status ?? null),
      filters.categoryId ?? null,
      filters.limit + 1,
      filters.creatorUserId ?? null,
      filters.series === 'all' ? null : (filters.series ?? null),
      filters.likedBy ?? null,
      filters.era ? eras[filters.era] : null,
      filters.plot ? plots[filters.plot] : null,
    ],
    db,
  );
}
export function matchingCreators(term: string) {
  return query<CreatorMatch>(
    `WITH profiles AS (
      SELECT u.id,u.avatar_id AS "avatarId",coalesce(nullif(a.display_name,''),u.display_name,'创作者') AS name
      FROM users u LEFT JOIN LATERAL (
        SELECT display_name FROM creator_applications WHERE applicant_id=u.id AND status='approved'
        ORDER BY created_at DESC,id DESC LIMIT 1
      ) a ON true
      WHERE u.status='active' AND u.account_kind='registered' AND u.creator_enabled
    ), matches AS (
      SELECT * FROM profiles p WHERE strpos(lower(p.name),lower($1))>0
        OR EXISTS(SELECT FROM dramas d WHERE d.creator_user_id=p.id AND d.status='published' AND strpos(lower(d.title),lower($1))>0)
      ORDER BY id DESC LIMIT 6
    )
    SELECT m.*,
      (SELECT count(*)::int FROM creator_follows f JOIN users v ON v.id=f.user_id AND v.status='active' WHERE f.creator_id=m.id) AS followers,
      (SELECT count(*)::int FROM dramas d WHERE d.creator_user_id=m.id AND d.status='published') AS "workCount"
    FROM matches m ORDER BY m.id DESC`,
    [term],
  );
}

export async function publishedDramasByIds(ids: string[], db: Db) {
  return query<DramaRow>(
    `SELECT ${dramaColumns} FROM dramas d LEFT JOIN categories c ON c.id=d.category_id JOIN operation_assets a ON a.id=d.cover_asset_id WHERE d.id=ANY($1::uuid[]) AND d.status='published' AND a.status='ready' LIMIT 480`,
    [ids.slice(0, 480)],
    db,
  );
}
export function lockEpisodeList(db: Db, dramaId: string) {
  return db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('episode-list:' || $1::uuid::text, 0))",
    [dramaId],
  );
}
export async function episodeListBounds(db: Db, dramaId: string) {
  const [row] = await query<{ count: number; lastEpisodeNo: number }>(
    `SELECT count(e.id)::int AS count, COALESCE(max(e.episode_no),0) AS "lastEpisodeNo"
     FROM dramas d LEFT JOIN episodes e ON e.drama_id=d.id AND e.deleted_at IS NULL
     WHERE d.id=$1 AND d.archived_at IS NULL GROUP BY d.id`,
    [dramaId],
    db,
  );
  return row;
}
export function insertEpisodes(
  db: Db,
  dramaId: string,
  episodes: { episodeNo: number; title: string }[],
) {
  return query<EpisodeUploadTarget>(
    `WITH created AS (
       INSERT INTO episodes(drama_id,episode_no,title,access_policy)
       SELECT $1,episode_no,title,CASE WHEN episode_no >= p.paid_from_episode THEN 'paid' ELSE 'free' END
       FROM unnest($2::int[],$3::text[]) AS v(episode_no,title)
       LEFT JOIN drama_pricing p ON p.drama_id=$1
       RETURNING id,episode_no,row_version
     )
     SELECT id,episode_no AS "episodeNo",row_version::text AS "rowVersion" FROM created ORDER BY episode_no`,
    [
      dramaId,
      episodes.map(({ episodeNo }) => episodeNo),
      episodes.map(({ title }) => title),
    ],
    db,
  );
}
export function episodesForEdit(db: Db, dramaId: string) {
  return query<EpisodeUploadTarget>(
    `SELECT id,episode_no AS "episodeNo",row_version::text AS "rowVersion"
     FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL
     ORDER BY episode_no LIMIT $2 FOR UPDATE`,
    [dramaId, maxDramaEpisodes + 1],
    db,
  );
}
export function episodesForUpload(
  db: Db,
  dramaId: string,
  episodeNos: number[],
) {
  return query<EpisodeUploadTarget & { hasMedia: boolean }>(
    `SELECT id,episode_no AS "episodeNo",row_version::text AS "rowVersion",
       (media_asset_id IS NOT NULL OR pending_media_asset_id IS NOT NULL OR active_media_version_id IS NOT NULL) AS "hasMedia"
     FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL AND episode_no=ANY($2::int[])
     ORDER BY episode_no FOR UPDATE`,
    [dramaId, episodeNos],
    db,
  );
}
export function editEpisodes(
  db: Db,
  dramaId: string,
  episodes: { id: string; title: string }[],
  episodeNos: number[],
) {
  return query<CreatedEpisode>(
    `UPDATE episodes e
     SET title=v.title,episode_no=v.episode_no,row_version=e.row_version+1,updated_at=now()
     FROM unnest($2::uuid[],$3::text[],$4::int[]) AS v(id,title,episode_no)
     WHERE e.drama_id=$1 AND e.id=v.id AND e.deleted_at IS NULL
       AND (e.episode_no,e.title) IS DISTINCT FROM (v.episode_no,v.title)
     RETURNING e.id,e.episode_no AS "episodeNo"`,
    [
      dramaId,
      episodes.map((e) => e.id),
      episodes.map((e) => e.title),
      episodeNos,
    ],
    db,
  );
}
export function lockEpisodesForDeletion(
  db: Db,
  dramaId: string,
  ids: string[],
) {
  return query<
    CreatedEpisode & { rowVersion: string; status: Episode['status'] }
  >(
    `SELECT id,episode_no AS "episodeNo",row_version::text AS "rowVersion",status
     FROM episodes WHERE drama_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL
     ORDER BY episode_no FOR UPDATE`,
    [dramaId, ids],
    db,
  );
}
export function archiveEpisodes(db: Db, ids: string[]) {
  return db.query(
    `UPDATE episodes SET status='offline',deleted_at=now(),row_version=row_version+1,updated_at=now()
     WHERE id=ANY($1::uuid[])`,
    [ids],
  );
}
export function compactEpisodeNumbers(db: Db, dramaId: string) {
  return query<CreatedEpisode>(
    `WITH remaining AS (
       SELECT id,row_number() OVER (ORDER BY episode_no)::int AS episode_no
       FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL
     )
     UPDATE episodes e SET episode_no=r.episode_no,row_version=e.row_version+1,updated_at=now()
     FROM remaining r WHERE e.id=r.id AND e.episode_no<>r.episode_no
     RETURNING e.id,e.episode_no AS "episodeNo"`,
    [dramaId],
    db,
  );
}
export async function lockEpisodeForReview(db: Db, id: string) {
  const [episode] = await query<{
    dramaId: string;
    rowVersion: string;
    status: Episode['status'];
    activeVersionId: string | null;
    candidateVersionId: string | null;
    scheduledAt: string | null;
    approvedVersionId: string | null;
    future: boolean;
    coverAssetId: string | null;
  }>(
    `SELECT (to_jsonb(e.scheduled_at)#>>'{}') AS "scheduledAt",e.scheduled_at>clock_timestamp() AS future,
      e.approved_version_id AS "approvedVersionId",e.cover_asset_id AS "coverAssetId",e.drama_id AS "dramaId",e.row_version::text AS "rowVersion",e.status,
       e.active_media_version_id AS "activeVersionId",(
         SELECT v.id FROM media_versions v
         WHERE v.media_asset_id=COALESCE(e.pending_media_asset_id,e.media_asset_id)
         ORDER BY v.version_no DESC LIMIT 1
       ) AS "candidateVersionId"
     FROM episodes e WHERE e.id=$1 AND e.deleted_at IS NULL FOR UPDATE OF e`,
    [id],
    db,
  );
  return episode;
}
export async function lockDramaForPublication(db: Db, id: string) {
  const [drama] = await query<{
    coverAssetId: string | null;
    status: Drama['status'];
    rowVersion: string;
  }>(
    `SELECT cover_asset_id AS "coverAssetId",status,row_version::text AS "rowVersion"
     FROM dramas WHERE id=$1 AND archived_at IS NULL FOR NO KEY UPDATE`,
    [id],
    db,
  );
  return drama;
}
export async function readyPublicationVersion(db: Db, id: string) {
  const [version] = await query<{ assetId: string }>(
    `SELECT v.media_asset_id AS "assetId" FROM media_versions v
     JOIN media_hls h ON h.media_version_id=v.id
     WHERE v.id=$1 AND v.status='ready' AND EXISTS (
       SELECT FROM media_outputs o WHERE o.media_version_id=v.id AND o.format='hls'
     ) FOR SHARE OF v`,
    [id],
    db,
  );
  return version;
}
export async function duePublications(episodeId?: string) {
  return query<{ id: string; versionId: string; rowVersion: string }>(
    `
 WITH due AS (
   SELECT id FROM episodes WHERE deleted_at IS NULL AND approved_version_id IS NOT NULL
     AND ($1::uuid IS NULL OR id=$1) AND scheduled_at<=now() AND (publication_retry_at IS NULL OR publication_retry_at<=now())
   ORDER BY scheduled_at,id LIMIT 10 FOR UPDATE SKIP LOCKED
 )
 UPDATE episodes e SET publication_retry_at=now()+interval '1 minute' FROM due
 WHERE due.id=e.id RETURNING e.id,e.approved_version_id AS "versionId",e.row_version::text AS "rowVersion"`,
    [episodeId ?? null],
  );
}
export function setEpisodePublished(
  db: Db,
  id: string,
  assetId: string,
  versionId: string,
) {
  return db.query(
    `UPDATE episodes SET trial_retry_at=NULL,trial_attempt=NULL,approved_version_id=NULL,scheduled_at=NULL,publication_retry_at=NULL,media_asset_id=$2,active_media_version_id=$3,pending_media_asset_id=NULL,
       status='published',published_at=now(),row_version=row_version+1,updated_at=now() WHERE id=$1`,
    [id, assetId, versionId],
  );
}
export async function revokeReviewVersion(db: Db, id: string, reason: string) {
  const [version] = await query<{ id: string }>(
    `UPDATE media_versions SET status='revoked',rejection_reason=$2,updated_at=now()
     WHERE id=$1 AND status='ready' RETURNING id`,
    [id, reason],
    db,
  );
  return version;
}
export function recordEpisodeReturn(db: Db, id: string, active: boolean) {
  return db.query(
    `UPDATE episodes SET
       approved_version_id=NULL,scheduled_at=NULL,publication_retry_at=NULL,status=CASE WHEN $2 THEN 'offline' WHEN status='review' THEN 'draft' ELSE status END,
       active_media_version_id=CASE WHEN $2 THEN NULL ELSE active_media_version_id END,
       row_version=row_version+1,updated_at=now() WHERE id=$1`,
    [id, active],
  );
}
export async function setDramaPublication(
  db: Db,
  id: string,
  status: Drama['status'],
) {
  const [drama] = await query<{ id: string; rowVersion: string }>(
    `UPDATE dramas SET status=$2,row_version=row_version+1,updated_at=now(),
       published_at=CASE WHEN $2='published' THEN COALESCE(published_at,now()) ELSE published_at END,
       playback_revoked_at=CASE
         WHEN $2='offline' AND status<>'offline' THEN clock_timestamp()
         WHEN $2='published' AND status='offline' THEN COALESCE(playback_revoked_at,clock_timestamp())
         ELSE playback_revoked_at END
     WHERE id=$1 RETURNING id,row_version::text AS "rowVersion"`,
    [id, status],
    db,
  );
  return drama;
}
export async function hasPublishedEpisode(db: Db, dramaId: string) {
  const [episode] = await query(
    `SELECT 1 FROM episodes e JOIN media_versions v ON v.id=e.active_media_version_id
     WHERE e.drama_id=$1 AND e.status='published' AND e.deleted_at IS NULL AND v.status='ready' LIMIT 1`,
    [dramaId],
    db,
  );
  return Boolean(episode);
}
export async function refreshDramaAfterEpisodeDeletion(
  db: Db,
  dramaId: string,
  removedPublished: boolean,
) {
  const [previous] = await query<{ status: Drama['status'] }>(
    'SELECT status FROM dramas WHERE id=$1 FOR UPDATE',
    [dramaId],
    db,
  );
  const [row] = await query<{ status: Drama['status']; rowVersion: string }>(
    `UPDATE dramas d SET row_version=row_version+1,updated_at=now(),status=CASE
       WHEN $2 AND d.status='published' AND NOT EXISTS (
         SELECT FROM episodes e WHERE e.drama_id=d.id AND e.status='published'
       ) THEN 'offline' ELSE d.status END,
       playback_revoked_at=CASE
         WHEN $2 AND d.status='published' AND NOT EXISTS (
           SELECT FROM episodes e WHERE e.drama_id=d.id AND e.status='published'
         ) THEN clock_timestamp() ELSE d.playback_revoked_at END
     WHERE d.id=$1 RETURNING status,row_version::text AS "rowVersion"`,
    [dramaId, removedPublished],
    db,
  );
  return (
    row && {
      ...row,
      dramaOffline:
        previous?.status === 'published' && row.status === 'offline',
    }
  );
}
// Review only the latest version of the current upload. Older successful
// transcodes of the same source are never additional review tasks.
const latestCandidate =
  'mv.media_asset_id=COALESCE(e.pending_media_asset_id,e.media_asset_id)';
const reviewFilter = `v.status='ready' AND (v.id IS DISTINCT FROM e.active_media_version_id OR e.status<>'published')
  AND v.id IS DISTINCT FROM e.approved_version_id`;
const reviewCount = `SELECT count(*)::int FROM episodes e
  JOIN LATERAL (SELECT mv.id,mv.status FROM media_versions mv WHERE ${latestCandidate}
    ORDER BY mv.version_no DESC LIMIT 1) v ON true
  WHERE e.deleted_at IS NULL AND ${reviewFilter}`;
const reviewSize = 50;
export async function reviewPage(after?: string, focus?: string) {
  return transaction(async (db) => {
    await db.query(
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
    );
    const [count] = await query<{ total: number }>(
      `SELECT (${reviewCount}) AS total`,
      [],
      db,
    );
    const rows = await episodes(null, false, db, {
      after: after ?? null,
      focus: focus ?? null,
    });
    return {
      items: rows.slice(0, reviewSize),
      total: count?.total ?? 0,
      nextCursor:
        rows.length > reviewSize ? (rows[reviewSize - 1]?.id ?? null) : null,
    };
  });
}
export async function episodes(
  dramaId: string | null,
  published = false,
  db?: Db,
  review?: { after: string | null; focus: string | null },
) {
  const rejectionReason = published
    ? 'NULL::text'
    : `COALESCE(v.rejection_reason, CASE WHEN e.status='offline' AND e.active_media_version_id IS NULL THEN (
         SELECT mv.rejection_reason FROM media_versions mv
         WHERE mv.media_asset_id=e.media_asset_id AND mv.rejection_reason IS NOT NULL
         ORDER BY mv.version_no DESC LIMIT 1
       ) END)`;
  const sourceJoin = published
    ? ''
    : 'LEFT JOIN media_assets source ON source.id=COALESCE(e.pending_media_asset_id,e.media_asset_id) LEFT JOIN upload_sessions u ON u.id=source.upload_session_id';
  return query<Episode>(
    `SELECT e.id,e.drama_id AS "dramaId",d.title AS "dramaTitle",e.episode_no AS "episodeNo",e.access_policy AS "accessPolicy",e.title,e.status,e.trial_seconds AS "trialSeconds",EXISTS (SELECT FROM episode_trial_clips t WHERE t.version_id=e.active_media_version_id AND t.seconds=e.trial_seconds) AS "trialReady",e.cover_asset_id AS "coverAssetId",${published ? '' : `(to_jsonb(e.scheduled_at)#>>'{}') AS "scheduledAt", COALESCE(e.approved_version_id=v.id,false) AS "scheduledApproved",`}e.row_version::text AS "rowVersion",e.media_asset_id AS "mediaAssetId",e.active_media_version_id AS "activeMediaVersionId",v.id AS "candidateVersionId",v.status AS "versionStatus",j.id AS "jobId",j.status AS "jobStatus",COALESCE(j.progress,0)::int AS progress,j.error_summary AS "errorSummary",${rejectionReason} AS "rejectionReason",${published ? 'NULL::text' : 'u.original_name'} AS "sourceFilename",m.duration_ms::float8 AS "durationMs" FROM episodes e JOIN dramas d ON d.id=e.drama_id LEFT JOIN LATERAL (SELECT * FROM media_versions mv WHERE ${published ? 'mv.id=e.active_media_version_id' : latestCandidate} ORDER BY version_no DESC LIMIT 1) v ON true LEFT JOIN transcode_jobs j ON j.media_version_id=v.id LEFT JOIN media_assets m ON m.id=v.media_asset_id ${sourceJoin} WHERE ($1::uuid IS NULL OR e.drama_id=$1) AND e.deleted_at IS NULL ${published ? "AND e.status='published' AND d.status='published'" : ''} ${review ? `AND ${reviewFilter} AND ($3::uuid IS NULL OR (e.id>$3 AND e.id IS DISTINCT FROM $4::uuid)) ORDER BY (e.id=$4::uuid) DESC,e.id` : 'ORDER BY e.drama_id,e.episode_no'} LIMIT $2`,
    review
      ? [dramaId, reviewSize + 1, review.after, review.focus]
      : [dramaId, maxDramaEpisodes],
    db,
  );
}
export const assets = () =>
  query<AssetRow>(
    `SELECT a.id,a.name,a.bucket,a.object_key AS "objectKey",a.mime_type AS "mimeType",a.size_bytes::text AS "sizeBytes",a.width,a.height,a.status,a.row_version::text AS "rowVersion",(to_jsonb(a.created_at)#>>'{}') AS "createdAt",((SELECT count(*) FROM dramas WHERE cover_asset_id=a.id OR cp_cover_asset_id=a.id OR cover_source_asset_id=a.id OR ranking_cover_asset_id=a.id OR featured_cover_asset_id=a.id)+(SELECT count(*) FROM banners WHERE image_asset_id=a.id)+(SELECT count(*) FROM drama_cast WHERE image_asset_id=a.id)+(SELECT count(*) FROM episodes WHERE cover_asset_id=a.id AND deleted_at IS NULL))::int AS "referenceCount" FROM operation_assets a ORDER BY a.id DESC LIMIT 100`,
  );
export const banners = async (db?: Db) =>
  query<BannerRow>(
    `SELECT ${featuredCoverColumn},b.id,b.title,b.image_asset_id AS "imageAssetId",a.bucket,a.object_key AS "objectKey",a.has_display_image AS "hasDisplayImage",b.target_drama_id AS "targetDramaId",d.title AS "dramaTitle",b.sort_order AS "sortOrder",(to_jsonb(b.starts_at)#>>'{}') AS "startsAt",(to_jsonb(b.ends_at)#>>'{}') AS "endsAt",b.status,b.row_version::text AS "rowVersion" FROM banners b JOIN operation_assets a ON a.id=b.image_asset_id JOIN dramas d ON d.id=b.target_drama_id WHERE b.target_type='drama' ORDER BY b.sort_order,b.id LIMIT 100`,
    [],
    db,
  );
export async function overview(): Promise<Overview> {
  const [r] = await query<Overview>(
    `SELECT (SELECT count(*)::int FROM dramas WHERE status='published') AS published,(${reviewCount}) AS review,(SELECT count(*)::int FROM transcode_jobs WHERE status IN ('pending','queued','running')) AS processing,(SELECT count(*)::int FROM transcode_jobs WHERE status='failed') AS failed,(SELECT count(*)::int FROM dramas WHERE status='draft' AND archived_at IS NULL) AS drafts`,
  );
  if (!r) throw new Error('Missing overview');
  return r;
}
export const recommendations = async (db?: Db) =>
  query<Recommendation>(
    `SELECT s.id,s.title,s.enabled,s.row_version::text AS "rowVersion",COALESCE((SELECT json_agg(drama_id ORDER BY sort_order,drama_id) FROM recommendation_items WHERE slot_id=s.id),'[]') AS "dramaIds" FROM recommendation_slots s ORDER BY s.id LIMIT 20`,
    [],
    db,
  );
export async function recordPlaybackEvents(
  userId: string,
  events: PlaybackEvent[],
) {
  // A last event on the previous episode can arrive after rapid switching or release.
  // Its delivery grace period never applies to playback authorization.
  await query(
    `INSERT INTO playback_events(id,playback_session_id,user_id,drama_id,episode_id,event_type,occurred_at,performance)
     SELECT v.id,s.id,s.user_id,e.drama_id,e.id,v."eventType",v."occurredAt",v.performance
     FROM jsonb_to_recordset($2::jsonb)
       AS v(id uuid,"playbackSessionId" uuid,"eventType" text,"occurredAt" timestamptz,performance jsonb)
     JOIN playback_sessions s ON s.id=v."playbackSessionId"
     JOIN episodes e ON e.id=s.episode_id
     WHERE s.user_id=$1 AND s.expires_at>now()
       AND v."occurredAt" BETWEEN s.created_at-interval '1 minute' AND now()+interval '1 minute'
       AND (
         s.revoked_at IS NULL OR (
           s.revoked_at>now()-interval '1 minute'
           AND v."occurredAt"<=s.revoked_at+interval '5 seconds'
         )
       )
     ON CONFLICT(id) DO NOTHING`,
    [userId, JSON.stringify(events)],
  );
}

const playbackPerformanceQuery = (time: 'received_at' | 'occurred_at') => `
   SELECT COALESCE(performance->>'network','other') AS network,
         COALESCE(performance->>'quality','auto') AS quality,
         count(*) FILTER(WHERE event_type='first_frame')::int AS started,
         count(*) FILTER(WHERE event_type='error')::int AS failed,
         round(percentile_cont(0.50) WITHIN GROUP(ORDER BY (performance->>'startupMs')::int)
           FILTER(WHERE event_type='first_frame'))::int AS "startupP50Ms",
         round(percentile_cont(0.95) WITHIN GROUP(ORDER BY (performance->>'startupMs')::int)
           FILTER(WHERE event_type='first_frame'))::int AS "startupP95Ms",
         round(percentile_cont(0.95) WITHIN GROUP(ORDER BY (performance->>'authorizationMs')::int)
           FILTER(WHERE event_type='first_frame'))::int AS "authorizationP95Ms",
         round(percentile_cont(0.95) WITHIN GROUP(ORDER BY (performance->>'sourceToFrameMs')::int)
           FILTER(WHERE event_type='first_frame'))::int AS "sourceToFrameP95Ms",
         count(*) FILTER(WHERE event_type='buffer')::int AS "bufferEvents",
         COALESCE(sum((performance->>'bufferMs')::int) FILTER(WHERE event_type='buffer'),0)::float8 AS "bufferMs"
       FROM playback_events CROSS JOIN period
       WHERE ${time}>=first_day AND ${time}<next_day AND performance IS NOT NULL
         AND event_type IN ('first_frame','error','buffer') GROUP BY 1,2`;

export async function dailyPlaybackPerformance(
  date?: string,
): Promise<DailyPlaybackPerformance> {
  const [report] = await query<DailyPlaybackPerformance>(
    `WITH selected_day AS (
       SELECT COALESCE($1::date,(now() AT TIME ZONE 'Asia/Shanghai')::date) AS day
     ), period AS (
       SELECT day::timestamp AT TIME ZONE 'Asia/Shanghai' AS first_day,
         (day+1)::timestamp AT TIME ZONE 'Asia/Shanghai' AS next_day
       FROM selected_day
     ), playback_performance AS (${playbackPerformanceQuery('occurred_at')})
     SELECT to_char(day,'YYYY-MM-DD') AS date,
       COALESCE((SELECT json_agg(p ORDER BY p.network,p.quality) FROM playback_performance p),'[]') AS rows
     FROM selected_day`,
    [date ?? null],
  );
  if (!report) throw new Error('Missing daily playback performance report');
  return report;
}

export async function analytics(days: number): Promise<Analytics> {
  const [report] = await query<Analytics>(
    `WITH period AS (
       SELECT current_date-($1::int-1) AS first_day, current_date+1 AS next_day
     ), activity AS (
       SELECT playback_session_id,drama_id,user_id,event_type,min(received_at)::date AS day
       FROM playback_events CROSS JOIN period
       WHERE received_at>=first_day AND received_at<next_day AND event_type IN ('start','end')
       GROUP BY playback_session_id,drama_id,user_id,event_type
     ), starts_by_day AS (
       SELECT day,count(*)::int AS plays FROM activity WHERE event_type='start' GROUP BY day
     ), top_dramas AS (
       SELECT d.id,d.title,count(*)::int AS plays,count(DISTINCT a.user_id)::int AS viewers
       FROM activity a JOIN dramas d ON d.id=a.drama_id
       WHERE a.event_type='start' GROUP BY d.id ORDER BY plays DESC,d.id LIMIT 10
     ), playback_performance AS (${playbackPerformanceQuery('received_at')})
     SELECT count(*) FILTER(WHERE event_type='start')::int AS plays,
       count(DISTINCT user_id) FILTER(WHERE event_type='start')::int AS viewers,
       count(*) FILTER(WHERE event_type='end')::int AS completions,
       (SELECT json_agg(json_build_object('date',to_char(days.day,'YYYY-MM-DD'),'plays',COALESCE(s.plays,0)) ORDER BY days.day)
        FROM period CROSS JOIN LATERAL generate_series(first_day::timestamp,(next_day-1)::timestamp,interval '1 day') AS days(day)
        LEFT JOIN starts_by_day s ON s.day=days.day::date) AS trend,
       COALESCE((SELECT json_agg(r ORDER BY r.plays DESC,r.id) FROM top_dramas r),'[]') AS ranking,
       COALESCE((SELECT json_agg(p ORDER BY p.network,p.quality) FROM playback_performance p),'[]') AS "playbackPerformance"
     FROM activity`,
    [days],
  );
  if (!report) throw new Error('Missing analytics report');
  return report;
}

export async function officialGroup() {
  return (
    await query<import('@shortvideo/contracts').OfficialGroup>(
      'SELECT enabled,name,number,url,revision FROM official_group WHERE singleton',
    )
  )[0];
}
export async function updateOfficialGroup(
  db: Db,
  input: import('@shortvideo/contracts').OfficialGroup,
) {
  return (
    await db.query(
      'UPDATE official_group SET enabled=$1,name=$2,number=$3,url=$4,revision=revision+1 WHERE singleton AND revision=$5 RETURNING revision',
      [input.enabled, input.name, input.number, input.url, input.revision],
    )
  ).rowCount;
}

export async function activeDrama(id: string, db?: Db) {
  const [row] = await query<{ id: string }>(
    'SELECT id FROM dramas WHERE id=$1 AND archived_at IS NULL',
    [id],
    db,
  );
  return row;
}

export async function lockArchiveDraft(
  db: Db,
  id: string,
  creatorId: string | null,
) {
  const [draft] = await query<{
    rowVersion: string;
    draft: boolean;
    archived: boolean;
  }>(
    `SELECT row_version::text AS "rowVersion", status='draft' AND published_at IS NULL AS draft,
      archived_at IS NOT NULL AS archived
     FROM dramas WHERE id=$1 AND ($2::uuid IS NULL OR creator_user_id=$2) FOR UPDATE`,
    [id, creatorId],
    db,
  );
  return draft;
}

export async function archiveBlockers(db: Db, id: string) {
  // Publication takes the episode lock first. Avoid waiting on it with the drama locked.
  await db.query(
    'SELECT 1 FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL ORDER BY id LIMIT $2 FOR UPDATE NOWAIT',
    [id, maxDramaEpisodes + 1],
  );
  const [row] = await query<{
    history: boolean;
    processing: boolean;
    quote: boolean;
    approved: boolean;
  }>(
    `SELECT EXISTS(SELECT FROM cp_month_scores WHERE drama_id=$1)
       OR EXISTS(SELECT FROM commerce_products p JOIN purchase_orders o ON o.product_id=p.id WHERE p.drama_id=$1)
       OR EXISTS(SELECT FROM episodes WHERE drama_id=$1 AND published_at IS NOT NULL) AS history,
     EXISTS(SELECT FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL AND approved_version_id IS NOT NULL) AS approved,
     EXISTS(SELECT FROM creator_product_quotes WHERE drama_id=$1 AND status='pending') AS quote,
     EXISTS(SELECT FROM paid_media_transitions WHERE drama_id=$1 AND state='pending') OR
     EXISTS(SELECT FROM episodes e JOIN upload_sessions u ON u.episode_id=e.id
       WHERE e.drama_id=$1 AND e.deleted_at IS NULL AND (
         (u.status IN ('uploading','uploaded') AND u.expires_at>now()) OR EXISTS(
           SELECT FROM media_assets a JOIN media_versions v ON v.media_asset_id=a.id
           JOIN transcode_jobs j ON j.media_version_id=v.id
           WHERE a.upload_session_id=u.id AND j.status IN ('pending','queued','running')
         )
       )) AS processing`,
    [id],
    db,
  );
  return row;
}

export async function setDraftArchive(db: Db, id: string, archive: boolean) {
  const episodes = await db.query(
    archive
      ? `UPDATE episodes SET status_before_drama_archive=status, status='offline',
         deleted_at=now(),updated_at=now(),row_version=row_version+1
         WHERE drama_id=$1 AND deleted_at IS NULL`
      : `UPDATE episodes SET status=status_before_drama_archive,status_before_drama_archive=NULL,
         deleted_at=NULL,updated_at=now(),row_version=row_version+1
         WHERE drama_id=$1 AND status_before_drama_archive IS NOT NULL`,
    [id],
  );
  const [drama] = await query<{ rowVersion: string }>(
    `UPDATE dramas SET archived_at=CASE WHEN $2 THEN now() END,updated_at=now(),row_version=row_version+1
     WHERE id=$1 RETURNING row_version::text AS "rowVersion"`,
    [id, archive],
    db,
  );
  return { drama, count: episodes.rowCount };
}

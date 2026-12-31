import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  CreatorCoverSlot,
  Drama,
  DramaCpSettings,
  DramaSeriesStatus,
} from '@shortvideo/contracts';

export async function previewAsset(
  userId: string,
  dramaId: string,
  slot: CreatorCoverSlot,
) {
  const [row] = await query<{ id: string; bucket: string; objectKey: string }>(
    `SELECT a.id,a.bucket,a.object_key AS "objectKey"
     FROM dramas d JOIN operation_assets a ON a.id=CASE $3::text
       WHEN 'poster' THEN d.cover_asset_id
       WHEN 'ranking' THEN d.ranking_cover_asset_id
       WHEN 'featured' THEN d.featured_cover_asset_id
       WHEN 'cp' THEN d.cp_cover_asset_id
       WHEN 'source' THEN d.cover_source_asset_id END
     WHERE d.id=$1 AND d.archived_at IS NULL AND d.creator_user_id=$2 AND a.status='ready'
       AND a.mime_type IN ('image/jpeg','image/png','image/webp')`,
    [dramaId, userId, slot],
  );
  return row;
}

export async function creatorDrama(
  db: Db,
  userId: string,
  dramaId: string,
  editing: boolean,
) {
  const [row] = await query<
    Pick<
      Drama,
      'status' | 'seriesStatus' | 'categoryId' | 'coverAssetId' | 'rowVersion'
    > &
      Pick<DramaCpSettings, 'cpName' | 'cpCoverAssetId'>
  >(
    `SELECT status,series_status AS "seriesStatus",category_id AS "categoryId",cover_asset_id AS "coverAssetId",row_version::text AS "rowVersion",
       cp_name AS "cpName",cp_cover_asset_id AS "cpCoverAssetId"
     FROM dramas WHERE id=$1 AND archived_at IS NULL AND creator_user_id=$2 ${editing ? 'FOR UPDATE' : 'FOR SHARE'}`,
    [dramaId, userId],
    db,
  );
  return row;
}

export async function creatorEpisodeInDrama(
  db: Db,
  episodeId: string,
  dramaId: string,
) {
  const [row] = await query(
    'SELECT id FROM episodes WHERE id=$1 AND drama_id=$2 AND deleted_at IS NULL FOR NO KEY UPDATE',
    [episodeId, dramaId],
    db,
  );
  return row;
}

export async function trialFits(db: Db, id: string, seconds: number) {
  const [tooShort] = await query(
    `SELECT e.id FROM episodes e JOIN media_outputs o ON o.media_version_id=e.active_media_version_id AND o.format='hls' WHERE e.id=$1 AND o.duration_ms<($2::integer+1)*1000`,
    [id, seconds],
    db,
  );
  return !tooShort;
}
export function updateEpisode(
  db: Db,
  id: string,
  input: {
    title: string;
    trialSeconds: number;
    coverAssetId: string | null;
    scheduledAt: string | null;
  },
) {
  return db.query(
    `UPDATE episodes SET title=$2,cover_asset_id=$3,scheduled_at=$4,trial_seconds=$5,
   trial_retry_at=CASE WHEN trial_seconds=$5 THEN trial_retry_at END,trial_attempt=CASE WHEN trial_seconds=$5 THEN trial_attempt END,
   approved_version_id=CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE approved_version_id END,
   publication_retry_at=NULL,row_version=row_version+1,updated_at=now() WHERE id=$1`,
    [
      id,
      input.title,
      input.coverAssetId,
      input.scheduledAt,
      input.trialSeconds,
    ],
  );
}

export async function creatorCover(
  db: Db,
  assetId: string,
  dramaId: string,
  uploader: string,
) {
  const [row] = await query<{ width: number; height: number }>(
    `SELECT a.width,a.height FROM operation_assets a JOIN upload_sessions s ON s.id=a.upload_session_id
     WHERE a.id=$1 AND a.status='ready' AND s.creator_drama_id=$2 AND s.created_by_actor=$3
     FOR SHARE OF a`,
    [assetId, dramaId, uploader],
    db,
  );
  return row;
}

export async function insertCreatorDrama(
  db: Db,
  userId: string,
  input: {
    title: string;
    summary: string;
    categoryId: string | null;
    seriesStatus?: DramaSeriesStatus | undefined;
  },
) {
  const [row] = await query<{ id: string }>(
    `INSERT INTO dramas(title,summary,category_id,creator_user_id,creator_bound_at,series_status)
     VALUES($1,$2,$3,$4,clock_timestamp(),COALESCE($5,'ongoing')) RETURNING id`,
    [
      input.title,
      input.summary,
      input.categoryId,
      userId,
      input.seriesStatus ?? null,
    ],
    db,
  );
  return row;
}

export async function updateCreatorDrama(
  db: Db,
  dramaId: string,
  input: {
    title: string;
    summary: string;
    categoryId: string | null;
    coverAssetId: string | null;
    cpName: string | null;
    cpCoverAssetId: string | null;
    seriesStatus?: DramaSeriesStatus | undefined;
  },
) {
  const [row] = await query<Pick<Drama, 'id' | 'rowVersion' | 'seriesStatus'>>(
    `UPDATE dramas SET title=$2,summary=$3,category_id=$4,cover_asset_id=$5,
       cover_source_asset_id=CASE WHEN cover_asset_id IS DISTINCT FROM $5 THEN NULL ELSE cover_source_asset_id END,
       ranking_cover_asset_id=CASE WHEN cover_asset_id IS DISTINCT FROM $5 THEN NULL ELSE ranking_cover_asset_id END,
       series_status=COALESCE($6,series_status),cp_name=$7,cp_cover_asset_id=$8,
       row_version=row_version+1,updated_at=now()
       WHERE id=$1 RETURNING id,row_version::text AS "rowVersion",series_status AS "seriesStatus"`,
    [
      dramaId,
      input.title,
      input.summary,
      input.categoryId,
      input.coverAssetId,
      input.seriesStatus ?? null,
      input.cpName,
      input.cpCoverAssetId,
    ],
    db,
  );
  return row;
}

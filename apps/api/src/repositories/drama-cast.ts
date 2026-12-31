import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { CastInput, RelatedDrama } from '@shortvideo/contracts';
import type { Cover } from './community';

export const castRows = (
  dramaId: string,
  db?: Db,
  audience: 'public' | 'admin' | { creatorId: string } = 'public',
) =>
  query<
    Cover &
      Omit<CastInput[number], 'relatedDramaIds'> & {
        links: (RelatedDrama & { managed: boolean })[];
      }
  >(
    `SELECT c.id,c.character_name AS "characterName",c.introduction,
        c.image_asset_id AS "imageAssetId",a.id AS "assetId",a.bucket,a.object_key AS "objectKey",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id',d.id,'title',d.title,
            'managed',d.archived_at IS NOT NULL OR ($3::uuid IS NOT NULL AND d.creator_user_id IS DISTINCT FROM $3)
          ) ORDER BY l.sort_order)
          FROM cast_related_dramas l JOIN dramas d ON d.id=l.related_drama_id
          WHERE l.cast_id=c.id AND (NOT $2::boolean OR d.status='published')
        ),'[]'::jsonb) AS links
     FROM drama_cast c LEFT JOIN operation_assets a ON a.id=c.image_asset_id AND a.status='ready'
     WHERE c.drama_id=$1 AND EXISTS(SELECT FROM dramas WHERE id=$1 AND archived_at IS NULL) ORDER BY c.sort_order,c.id LIMIT 30`,
    [
      dramaId,
      audience === 'public',
      typeof audience === 'object' ? audience.creatorId : null,
    ],
    db,
  );

export const lockRelatedDramas = (
  db: Db,
  ids: string[],
  creatorId: string | null,
) =>
  query<{ id: string }>(
    `SELECT id FROM dramas WHERE id=ANY($1::uuid[]) AND archived_at IS NULL
       AND ($2::uuid IS NULL OR creator_user_id=$2)
     ORDER BY id FOR SHARE NOWAIT`,
    [ids, creatorId],
    db,
  );

export const castAssets = (
  db: Db,
  ids: string[],
  dramaId: string,
  creator: string | null,
) =>
  query<{ id: string }>(
    `SELECT a.id FROM operation_assets a
     LEFT JOIN upload_sessions s ON s.id=a.upload_session_id
     WHERE a.id=ANY($1::uuid[]) AND a.status='ready'
       AND a.mime_type IN ('image/jpeg','image/png','image/webp')
       AND ($3::text IS NULL OR (s.creator_drama_id=$2 AND s.created_by_actor=$3))
     ORDER BY a.id FOR SHARE OF a`,
    [ids, dramaId, creator],
    db,
  );

export async function replaceCastRows(
  db: Db,
  dramaId: string,
  cast: CastInput,
) {
  await db.query(
    `UPDATE dramas SET cp_first_cast_id=NULL,cp_second_cast_id=NULL
     WHERE id=$1 AND cp_first_cast_id IS NOT NULL
       AND (NOT cp_first_cast_id=ANY($2::uuid[]) OR NOT cp_second_cast_id=ANY($2::uuid[]))`,
    [dramaId, cast.map((member) => member.id)],
  );
  await db.query(
    'DELETE FROM drama_cast WHERE drama_id=$1 AND NOT (id=ANY($2::uuid[]))',
    [dramaId, cast.map((member) => member.id)],
  );
  const payload = JSON.stringify(cast);
  // Keep the original row for returning characters, including legacy data and CP IDs.
  const saved = await db.query(
    `INSERT INTO drama_cast(id,drama_id,character_name,introduction,image_asset_id,sort_order)
     SELECT (member->>'id')::uuid,$1,member->>'characterName',member->>'introduction',
       (member->>'imageAssetId')::uuid,ordinality-1
     FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS members(member,ordinality)
     ON CONFLICT (id) DO UPDATE SET character_name=excluded.character_name,
       introduction=excluded.introduction,image_asset_id=excluded.image_asset_id,sort_order=excluded.sort_order
     WHERE drama_cast.drama_id=excluded.drama_id`,
    [dramaId, payload],
  );
  if (saved.rowCount !== cast.length) return false;
  await db.query('DELETE FROM cast_related_dramas WHERE drama_id=$1', [
    dramaId,
  ]);
  await db.query(
    `INSERT INTO cast_related_dramas(drama_id,cast_id,related_drama_id,sort_order)
     SELECT $1,(member->>'id')::uuid,target::uuid,position-1
     FROM jsonb_array_elements($2::jsonb) AS members(member)
     CROSS JOIN LATERAL jsonb_array_elements_text(member->'relatedDramaIds')
       WITH ORDINALITY AS targets(target,position)`,
    [dramaId, payload],
  );
  return true;
}

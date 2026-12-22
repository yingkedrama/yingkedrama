import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { CastInput } from '@shortvideo/contracts';
import type { Cover } from './community';

export const castRows = (dramaId: string, db?: Db) =>
  query<Cover & CastInput[number]>(
    `SELECT c.id,c.actor_name AS "actorName",c.character_name AS "characterName",
        c.image_asset_id AS "imageAssetId",a.id AS "assetId",a.bucket,a.object_key AS "objectKey"
     FROM drama_cast c LEFT JOIN operation_assets a ON a.id=c.image_asset_id AND a.status='ready'
     WHERE c.drama_id=$1 ORDER BY c.sort_order,c.id LIMIT 30`,
    [dramaId],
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
  await db.query('DELETE FROM drama_cast WHERE drama_id=$1', [dramaId]);
  await db.query(
    `INSERT INTO drama_cast(id,drama_id,actor_name,character_name,image_asset_id,sort_order)
     SELECT (member->>'id')::uuid,$1,member->>'actor_name',member->>'character_name',
       (member->>'image_asset_id')::uuid,ordinality-1
     FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS members(member,ordinality)`,
    [
      dramaId,
      JSON.stringify(
        cast.map((member) => ({
          id: member.id,
          actor_name: member.actorName,
          character_name: member.characterName,
          image_asset_id: member.imageAssetId,
        })),
      ),
    ],
  );
}

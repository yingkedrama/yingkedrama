import { query, type Db } from '@shortvideo/database';
export async function backgroundInfo(id: string, db?: Db) {
  const [row] = await query<{ id: string }>(
    'SELECT id FROM creator_backgrounds WHERE creator_id=$1',
    [id],
    db,
  );
  return row ?? { id: null };
}
export async function readBackground(id: string, db?: Db) {
  const [row] = await query<{ image: Buffer }>(
    "SELECT b.image FROM creator_backgrounds b JOIN users u ON u.id=b.creator_id WHERE b.id=$1 AND u.creator_enabled AND u.status='active'",
    [id],
    db,
  );
  return row?.image;
}
export async function saveBackground(id: string, image: Buffer, db?: Db) {
  const [row] = await query<{ id: string }>(
    `INSERT INTO creator_backgrounds(creator_id,image) SELECT id,$2 FROM users WHERE id=$1 AND status='active' AND creator_enabled ON CONFLICT (creator_id) DO UPDATE SET image=excluded.image,id=excluded.id RETURNING id`,
    [id, image],
    db,
  );
  return row;
}
export async function clearBackground(id: string, db?: Db) {
  await query('DELETE FROM creator_backgrounds WHERE creator_id=$1', [id], db);
  return { id: null };
}
import type {
  PublicationInput,
  PublicationRow,
  PublicationReply,
} from '@shortvideo/contracts';
export function list(
  owner: string | null,
  cursor: string | null,
  comments = false,
  db?: Db,
) {
  if (comments)
    return query<PublicationRow>(
      `SELECT c.id,c.body,c.created_at::text AS "createdAt",c.hidden,c.revision,u.display_name AS name,d.title,d.id AS "dramaId",e.episode_no AS "episodeNo"
 FROM publication_comments c JOIN creator_publications p ON p.id=c.publication_id JOIN users u ON u.id=c.author_id JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id
 WHERE NOT p.deleted AND ($1::uuid IS NULL OR (c.created_at,c.id)<(SELECT created_at,id FROM publication_comments WHERE id=$1)) ORDER BY c.created_at DESC,c.id DESC LIMIT 21`,
      [cursor],
      db,
    );
  return query<PublicationRow>(
    `SELECT p.id,p.body,p.created_at::text AS "createdAt",p.hidden,p.revision,u.display_name AS name,d.title,d.id AS "dramaId",e.episode_no AS "episodeNo"
 FROM creator_publications p JOIN users u ON u.id=p.creator_id JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id
 WHERE NOT p.deleted AND ($1::uuid IS NULL OR p.creator_id=$1) AND ($2::uuid IS NULL OR (p.created_at,p.id)<(SELECT created_at,id FROM creator_publications WHERE id=$2 AND ($1 IS NULL OR creator_id=$1))) ORDER BY p.created_at DESC,p.id DESC LIMIT 21`,
    [owner, cursor],
    db,
  );
}
export async function target(db: Db, owner: string, input: PublicationInput) {
  const [row] = await query<{ episode: string | null }>(
    `SELECT (SELECT id FROM episodes WHERE drama_id=d.id AND status='published' AND episode_no=$3) AS episode FROM dramas d JOIN users u ON d.creator_user_id=u.id WHERE d.id=$1 AND u.id=$2 AND u.status='active' AND u.creator_enabled AND d.status='published' AND EXISTS(SELECT FROM episodes WHERE drama_id=d.id AND status='published') FOR SHARE OF d,u`,
    [input.dramaId, owner, input.episodeNo],
    db,
  );
  return row && (!input.episodeNo || row.episode) ? row : undefined;
}
export async function insert(
  db: Db,
  owner: string,
  key: string,
  input: PublicationInput,
  episode: string | null,
) {
  return (
    await query<{ id: string }>(
      `INSERT INTO creator_publications(creator_id,client_id,drama_id,episode_id,body) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(creator_id,client_id) DO UPDATE SET client_id=excluded.client_id WHERE creator_publications.body=excluded.body AND creator_publications.drama_id=excluded.drama_id AND creator_publications.episode_id IS NOT DISTINCT FROM excluded.episode_id AND NOT creator_publications.deleted RETURNING id`,
      [owner, key, input.dramaId, episode, input.body],
      db,
    )
  )[0];
}
export async function change(
  db: Db,
  owner: string,
  id: string,
  version: number,
  input: PublicationInput | null,
  episode: string | null,
) {
  return (
    await query<{ id: string }>(
      input
        ? 'UPDATE creator_publications SET drama_id=$4,episode_id=$5,body=$6,revision=revision+1 WHERE creator_id=$1 AND id=$2 AND revision=$3 AND NOT deleted AND NOT hidden RETURNING id'
        : 'UPDATE creator_publications SET deleted=true,revision=revision+1 WHERE creator_id=$1 AND id=$2 AND revision=$3 AND NOT deleted RETURNING id',
      input
        ? [owner, id, version, input.dramaId, episode, input.body]
        : [owner, id, version],
      db,
    )
  )[0];
}
export async function moderate(
  db: Db,
  comments: boolean,
  id: string,
  version: number,
  hidden: boolean,
) {
  return (
    await query<{ id: string }>(
      comments
        ? 'UPDATE publication_comments SET hidden=$3,revision=revision+1 WHERE id=$1 AND revision=$2 RETURNING id'
        : 'UPDATE creator_publications SET hidden=$3,revision=revision+1 WHERE id=$1 AND revision=$2 AND NOT deleted RETURNING id',
      [id, version, hidden],
      db,
    )
  )[0];
}
export async function visible(db: Db, id: string) {
  return (
    await query<{ id: string }>(
      `SELECT p.id FROM creator_publications p JOIN users u ON u.id=p.creator_id JOIN dramas d ON d.id=p.drama_id AND d.creator_user_id=u.id WHERE p.id=$1 AND NOT p.deleted AND NOT p.hidden AND u.creator_enabled AND u.status='active' AND d.status='published' AND EXISTS(SELECT FROM episodes WHERE drama_id=d.id AND status='published') AND (p.episode_id IS NULL OR EXISTS(SELECT 1 FROM episodes WHERE id=p.episode_id AND drama_id=d.id AND status='published')) FOR SHARE OF p,d,u`,
      [id],
      db,
    )
  )[0];
}
export function replies(db: Db, id: string, cursor: string | null) {
  return query<PublicationReply>(
    `SELECT c.id,c.body,c.created_at::text AS "createdAt",coalesce(nullif(u.display_name,''),'用户') AS name FROM publication_comments c JOIN users u ON u.id=c.author_id AND u.status='active'
 WHERE c.publication_id=$1 AND NOT c.hidden AND ($2::uuid IS NULL OR (c.created_at,c.id)<(SELECT created_at,id FROM publication_comments WHERE publication_id=$1 AND id=$2)) ORDER BY c.created_at DESC,c.id DESC LIMIT 21`,
    [id, cursor],
    db,
  );
}
export async function reply(
  db: Db,
  id: string,
  user: string,
  key: string,
  body: string,
) {
  return (
    await query<{ id: string }>(
      `INSERT INTO publication_comments(publication_id,author_id,client_id,body) VALUES($1,$2,$3,$4) ON CONFLICT(author_id,client_id) DO UPDATE SET client_id=excluded.client_id WHERE publication_comments.publication_id=excluded.publication_id AND publication_comments.body=excluded.body RETURNING id`,
      [id, user, key, body],
      db,
    )
  )[0];
}
export async function like(db: Db, id: string, user: string, enabled: boolean) {
  await db.query(
    enabled
      ? 'INSERT INTO publication_likes(publication_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING'
      : 'DELETE FROM publication_likes WHERE publication_id=$1 AND user_id=$2',
    [id, user],
  );
  const [row] = await query<{ count: number }>(
    'SELECT count(*)::int AS count FROM publication_likes WHERE publication_id=$1',
    [id],
    db,
  );
  return { liked: enabled, likeCount: row?.count ?? 0 };
}

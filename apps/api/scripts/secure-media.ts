import { query, transaction, pool } from '@shortvideo/database';
const mode = process.argv[2] ?? '--check';
if (!['--check', '--enqueue'].includes(mode))
  throw new Error('Use --check or --enqueue');
try {
  const [coverage] = await query<{ published: number; encrypted: number }>(
    `SELECT count(*)::int AS published,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM media_hls h JOIN media_versions v ON v.id=h.media_version_id AND v.status='ready' WHERE h.media_version_id=e.active_media_version_id))::int AS encrypted FROM episodes e JOIN dramas d ON d.id=e.drama_id WHERE e.status='published' AND d.status='published'`,
  );
  console.log(JSON.stringify({ coverage }));
  if (mode === '--enqueue') {
    const result = await transaction(async (db) => {
      const rows = await query<{ id: string; media_asset_id: string }>(
        `SELECT e.id,e.media_asset_id FROM episodes e JOIN dramas d ON d.id=e.drama_id WHERE e.status='published' AND d.status='published' AND e.media_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM media_hls WHERE media_version_id=e.active_media_version_id) ORDER BY e.id LIMIT 20 FOR UPDATE OF e SKIP LOCKED`,
        [],
        db,
      );
      const ids: string[] = [];
      for (const e of rows) {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          e.media_asset_id,
        ]);
        const [old] = await query(
          'SELECT id FROM media_versions WHERE media_asset_id=$1 AND template_version=$2',
          [e.media_asset_id, 'vertical-hls-aes128-v1'],
          db,
        );
        if (old) continue;
        const [v] = await query<{ id: string }>(
          `INSERT INTO media_versions(media_asset_id,version_no,template_version) SELECT $1,COALESCE(max(version_no),0)+1,'vertical-hls-aes128-v1' FROM media_versions WHERE media_asset_id=$1 RETURNING id`,
          [e.media_asset_id],
          db,
        );
        if (!v) throw new Error('Version creation failed');
        await db.query(
          'INSERT INTO transcode_jobs(media_version_id) VALUES($1)',
          [v.id],
        );
        await db.query(
          'UPDATE episodes SET pending_media_asset_id=$2,row_version=row_version+1,updated_at=now() WHERE id=$1',
          [e.id, e.media_asset_id],
        );
        ids.push(v.id);
      }
      return ids;
    });
    console.log(
      JSON.stringify({
        queuedVersions: result,
        requiresPreviewAndPublish: true,
      }),
    );
  } else if (coverage && coverage.published !== coverage.encrypted)
    process.exitCode = 2;
} finally {
  await pool.end();
}

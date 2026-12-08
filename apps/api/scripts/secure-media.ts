import { query, transaction, pool } from '@shortvideo/database';
const mode = process.argv[2] ?? '--check';
if (!['--check', '--enqueue', '--enqueue-quality'].includes(mode))
  throw new Error('Use --check, --enqueue or --enqueue-quality');
const quality = mode === '--enqueue-quality';
const template = quality ? 'vertical-hls-dual-v1' : 'vertical-hls-aes128-v1';
try {
  const [coverage] = await query<{
    published: number;
    encrypted: number;
    dualQuality: number;
  }>(
    `SELECT count(*)::int AS published,
       count(*) FILTER(WHERE h.media_version_id IS NOT NULL)::int AS encrypted,
       count(*) FILTER(WHERE h.low_segment_count IS NOT NULL)::int AS "dualQuality"
     FROM episodes e JOIN dramas d ON d.id=e.drama_id
     LEFT JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
     LEFT JOIN media_hls h ON h.media_version_id=v.id
     WHERE e.status='published' AND d.status='published'`,
  );
  console.log(JSON.stringify({ coverage }));
  if (mode !== '--check') {
    const result = await transaction(async (db) => {
      const rows = await query<{ id: string; media_asset_id: string }>(
        `SELECT e.id,e.media_asset_id
         FROM episodes e JOIN dramas d ON d.id=e.drama_id
         JOIN media_assets a ON a.id=e.media_asset_id
         LEFT JOIN media_hls h ON h.media_version_id=e.active_media_version_id
         WHERE e.status='published' AND d.status='published'
           AND e.pending_media_asset_id IS NULL
           AND (CASE WHEN $1 THEN h.media_version_id IS NOT NULL
                 AND h.low_segment_count IS NULL
                 AND (LEAST(a.width,a.height)>480 OR GREATEST(a.width,a.height)>854)
                ELSE h.media_version_id IS NULL END)
           AND NOT EXISTS (SELECT 1 FROM media_versions v
                WHERE v.media_asset_id=a.id AND v.template_version=$2)
         ORDER BY e.id LIMIT 20 FOR UPDATE OF e SKIP LOCKED`,
        [quality, template],
        db,
      );
      const ids: string[] = [];
      for (const e of rows) {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          e.media_asset_id,
        ]);
        const [old] = await query(
          'SELECT id FROM media_versions WHERE media_asset_id=$1 AND template_version=$2',
          [e.media_asset_id, template],
          db,
        );
        if (old) continue;
        const [v] = await query<{ id: string }>(
          `INSERT INTO media_versions(media_asset_id,version_no,template_version) SELECT $1,COALESCE(max(version_no),0)+1,$2 FROM media_versions WHERE media_asset_id=$1 RETURNING id`,
          [e.media_asset_id, template],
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

import { query, transaction, pool } from '@shortvideo/database';
import { storage } from '@shortvideo/runtime';
import { hlsSegments, hlsVariantRates } from '@shortvideo/runtime/hls';
import { uuid } from '@shortvideo/contracts';
const mode = process.argv[2] ?? '--check';
if (
  ![
    '--check',
    '--enqueue',
    '--enqueue-quality',
    '--check-p2p',
    '--enqueue-p2p',
    '--measure-rates',
  ].includes(mode)
)
  throw new Error(
    'Use --check, --enqueue, --enqueue-quality, --check-p2p, --enqueue-p2p or --measure-rates <versionId> [--apply]',
  );
const quality = mode === '--enqueue-quality';
const peers = mode === '--check-p2p' || mode === '--enqueue-p2p';
const template = peers
  ? 'vertical-hls-p2p-v1'
  : quality
    ? 'vertical-hls-dual-v1'
    : 'vertical-hls-aes128-v1';
// Safe legacy eligibility: published paid content with unknown exposure needs a new key.
const needsPeers = `(h.media_version_id IS NULL OR (e.access_policy='paid' AND h.ever_free)
  OR (SELECT count(*) FROM media_segment_digests f WHERE f.media_version_id=h.media_version_id)
       <> h.segment_count+COALESCE(h.low_segment_count,0))`;
try {
  if (mode === '--measure-rates') {
    const version = uuid.parse(process.argv[3]);
    const apply = process.argv[4] === '--apply';
    if ((process.argv[4] && !apply) || process.argv.length > 5)
      throw new Error('Unexpected measurement arguments');
    const [row] = await query<{
      bucket: string;
      key: string;
      playlist: string;
      low: string;
    }>(
      `SELECT o.bucket,o.object_key AS key,h.playlist,h.low_playlist AS low
       FROM media_hls h JOIN media_versions v ON v.id=h.media_version_id AND v.status='ready'
       JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls'
       WHERE h.media_version_id=$1 AND h.low_playlist IS NOT NULL`,
      [version],
    );
    if (
      !row ||
      !row.key.startsWith('videos/') ||
      !row.key.endsWith('/index.m3u8')
    )
      throw new Error('Expected a ready dual-quality media version');
    const prefix = row.key.slice(0, -'index.m3u8'.length);
    const sizes = async (playlist: string) => {
      const result: number[] = [];
      for (const { file } of hlsSegments(playlist)) {
        const { ContentLength } = await storage.head(row.bucket, prefix + file);
        if (!ContentLength) throw new Error('Missing segment size');
        result.push(ContentLength);
      }
      return result;
    };
    const rates = hlsVariantRates(
      row.playlist,
      row.low,
      await sizes(row.playlist),
      await sizes(row.low),
    );
    const updated =
      apply && rates
        ? await query(
            `UPDATE media_hls h SET variant_rates=$2 WHERE media_version_id=$1 AND playlist=$3
       AND low_playlist=$4 AND variant_rates IS NULL AND EXISTS (
         SELECT FROM media_versions v JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls'
         WHERE v.id=h.media_version_id AND v.status='ready' AND o.object_key=$5 AND o.bucket=$6
       ) RETURNING media_version_id`,
            [version, rates, row.playlist, row.low, row.key, row.bucket],
          )
        : [];
    console.log(
      JSON.stringify({ version, rates, applied: updated.length === 1 }),
    );
  } else if (mode === '--check-p2p') {
    const coverage = await query<{
      access: string;
      published: number;
      eligible: number;
    }>(
      `SELECT e.access_policy AS access,count(*)::int AS published,
          count(*) FILTER (WHERE NOT ${needsPeers})::int AS eligible
       FROM episodes e JOIN dramas d ON d.id=e.drama_id
       LEFT JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
       LEFT JOIN media_hls h ON h.media_version_id=v.id
       WHERE e.status='published' AND d.status='published' AND e.deleted_at IS NULL
       GROUP BY e.access_policy ORDER BY e.access_policy`,
    );
    console.log(JSON.stringify({ coverage }));
  } else {
    const [coverage] = await query<{
      published: number;
      encrypted: number;
      dualQuality: number;
      adaptive: number;
    }>(
      `SELECT count(*)::int AS published,
       count(*) FILTER(WHERE h.media_version_id IS NOT NULL)::int AS encrypted,
       count(*) FILTER(WHERE h.low_segment_count IS NOT NULL)::int AS "dualQuality",
       count(*) FILTER(WHERE h.variant_rates IS NOT NULL)::int AS adaptive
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
         LEFT JOIN media_versions active ON active.id=e.active_media_version_id AND active.status='ready'
         LEFT JOIN media_hls h ON h.media_version_id=active.id
         WHERE e.status='published' AND d.status='published' AND e.deleted_at IS NULL
           AND e.pending_media_asset_id IS NULL
           AND (CASE WHEN $3 THEN ${needsPeers} WHEN $1 THEN h.media_version_id IS NOT NULL
                 AND h.low_segment_count IS NULL
                 AND (LEAST(a.width,a.height)>480 OR GREATEST(a.width,a.height)>854)
                ELSE h.media_version_id IS NULL END)
           AND NOT EXISTS (SELECT 1 FROM media_versions v
                WHERE v.media_asset_id=a.id AND v.template_version=$2)
         ORDER BY e.id LIMIT 20 FOR UPDATE OF e SKIP LOCKED`,
          [quality, template, peers],
          db,
        );
        const ids: string[] = [];
        for (const e of rows) {
          await db.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            [e.media_asset_id],
          );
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
  }
} finally {
  await pool.end();
}

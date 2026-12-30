import { query } from '@shortvideo/database';

export interface PeerPlayback {
  playback: string;
  user: string;
  identity: string;
  episode: string;
  drama: string;
  version: string;
  access: 'free' | 'paid';
  device: string | null;
  high: number;
  low: number;
}

export interface SegmentDigest {
  segment: string;
  bytes: number;
  sha256: string;
}

// The two parties and the optional fragment metadata are read from one
// PostgreSQL statement snapshot. Redis presence is never evidence of access.
export async function eligiblePeers(ids: string[], fragment?: string) {
  return query<PeerPlayback & { bytes: number | null; sha256: string | null }>(
    `SELECT s.id AS playback, s.user_id AS "user", s.identity_ref AS identity,
      e.id AS episode, d.id AS drama, v.id AS version, e.access_policy AS access,
      s.verified_device_id AS device, h.segment_count AS high,
      COALESCE(h.low_segment_count,0) AS low, f.bytes, f.sha256
    FROM playback_sessions s
    JOIN users u ON u.id=s.user_id AND u.status='active'
    JOIN episodes e ON e.id=s.episode_id AND e.status='published' AND e.deleted_at IS NULL
      AND e.active_media_version_id=s.media_version_id
    JOIN dramas d ON d.id=e.drama_id AND d.status='published'
      AND (d.playback_revoked_at IS NULL OR s.created_at>d.playback_revoked_at)
    JOIN media_versions v ON v.id=s.media_version_id AND v.status='ready'
    JOIN media_hls h ON h.media_version_id=v.id
    LEFT JOIN media_segment_digests f ON f.media_version_id=v.id AND f.segment=$2
    LEFT JOIN user_sessions a ON 'session:'||a.id=s.identity_ref AND a.user_id=u.id
      AND a.revoked_at IS NULL AND a.expires_at>now() AND a.access_expires_at>now()
    LEFT JOIN verified_devices vd ON vd.id=s.verified_device_id AND vd.user_id=u.id
      AND vd.revoked_at IS NULL AND vd.platform='android'
    WHERE s.trial_id IS NULL AND s.id=ANY($1::uuid[]) AND s.revoked_at IS NULL
      AND s.expires_at>now() AND s.absolute_expires_at>now()
      AND (
        (e.access_policy='free' AND s.verified_device_id IS NULL AND (
          (u.account_kind='registered' AND a.id IS NOT NULL) OR
          (u.account_kind='guest' AND EXISTS(SELECT 1 FROM user_devices g
            WHERE g.user_id=u.id AND 'guest:'||g.token_hash=s.identity_ref AND g.expires_at>now()))
        )) OR
        (e.access_policy='paid' AND s.peer_strict AND NOT h.ever_free AND u.account_kind='registered' AND vd.id IS NOT NULL
          AND a.verified_device_id=vd.id AND EXISTS (
            SELECT 1 FROM entitlement_grants g
            JOIN commerce_products p ON p.id=g.product_id
            JOIN payment_transactions t ON t.id=g.transaction_id
            WHERE g.user_id=u.id AND g.revoked_at IS NULL AND NOT t.refunded
              AND p.drama_id=d.id AND (p.kind='drama' OR p.episode_id=e.id)
          )
        )
      )`,
    [ids, fragment ?? null],
  );
}

export function segmentDigests(version: string, quality: '480p' | '720p') {
  return query<SegmentDigest>(
    `SELECT segment,bytes,sha256 FROM media_segment_digests WHERE media_version_id=$1
       AND CASE WHEN $2='480p' THEN segment>='seg10000.ts' ELSE segment<'seg10000.ts' END
       ORDER BY segment LIMIT 1001`,
    [version, quality],
  );
}

import { androidPeerAvailable, peerServiceEnabled } from './media-p2p-config';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { digest, storage } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import { unwrapMediaKey } from '@shortvideo/runtime/media-crypto';
import type { WrappedKey } from '@shortvideo/runtime/media-crypto';
import type { Actor, PlaybackQuality } from '@shortvideo/contracts';
import type { Identity } from './identity';
import { authenticateHash } from './auth';
import { hasEntitlement } from '../repositories/commerce';
import { playbackEntitlement } from './commerce';
import { ApiError, requireRow } from '../errors';
import { requiresProtectedPlayback } from './protected-playback';
import { hlsStartSegment } from '@shortvideo/runtime/hls';

export const mediaHash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export function mediaOrigin(): string {
  const value = process.env.MEDIA_PUBLIC_BASE_URL;
  if (!value)
    throw new ApiError(503, 'MEDIA_NOT_CONFIGURED', '媒体入口尚未配置');
  const origin = new URL(value);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.origin !== value ||
    (origin.protocol !== 'https:' && process.env.NODE_ENV === 'production')
  )
    throw new ApiError(503, 'MEDIA_NOT_CONFIGURED', '媒体入口配置无效');
  return origin.origin;
}
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 10000)
    throw new Error('Invalid media limit');
  return value;
};
export async function playbackSlots(
  db: Db,
  userId: string,
  identity: string,
  episodeId: string,
) {
  const [{ count, position } = { count: 0, position: 0 }] = await query<{
    count: number;
    position: number;
  }>(
    `SELECT count(DISTINCT identity_ref)::int AS count,COALESCE((SELECT position_ms::float8 FROM watch_progress WHERE user_id=$1 AND episode_id=$3),0) AS position FROM playback_sessions s WHERE user_id=$1 AND identity_ref<>$2 AND revoked_at IS NULL AND expires_at>now() AND absolute_expires_at>now() AND ((identity_ref LIKE 'session:%' AND EXISTS(SELECT 1 FROM user_sessions a WHERE 'session:'||a.id=s.identity_ref AND a.user_id=s.user_id AND a.revoked_at IS NULL AND a.expires_at>now())) OR (identity_ref LIKE 'guest:%' AND EXISTS(SELECT 1 FROM user_devices a WHERE 'guest:'||a.token_hash=s.identity_ref AND a.user_id=s.user_id AND a.expires_at>now())))`,
    [userId, identity, episodeId],
    db,
  );
  if (count >= limit('PLAYBACK_MAX_DEVICES', 2))
    throw new ApiError(
      409,
      'PLAYBACK_DEVICE_LIMIT',
      '最多两台设备同时播放，请先停止其他设备',
    );
  return position;
}
export function playbackQualities(
  width: number,
  height: number,
  hasLow: boolean,
): PlaybackQuality[] {
  if (hasLow) return ['720p', '480p'];
  if (Math.min(width, height) > 480 || Math.max(width, height) > 854)
    return ['720p'];
  if (Math.min(width, height) >= 480 || Math.max(width, height) >= 854)
    return ['480p'];
  return [];
}

function playbackIdentity(identity: Identity, bearer: string) {
  return identity.sessionId
    ? 'session:' + identity.sessionId
    : 'guest:' + digest(bearer.slice(7));
}

// The session ID is a visible trace reference. Only its originating login
// or guest device may release it, even when two devices share an account.
export async function releasePlayback(
  identity: Identity,
  bearer: string,
  id: string,
) {
  await query(
    'UPDATE playback_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND identity_ref=$3 AND revoked_at IS NULL',
    [id, identity.userId, playbackIdentity(identity, bearer)],
  );
}

export async function createPlayback(
  identity: Identity,
  bearer: string,
  episodeId: string,
  preferAndroidPeer = false,
) {
  return budget('media', 4, async () => {
    const origin = mediaOrigin();
    const token = randomBytes(32).toString('hex'),
      id = randomUUID();
    const ref = playbackIdentity(identity, bearer);
    const checkPeers =
      preferAndroidPeer && !!identity.sessionId && androidPeerAvailable();
    const freePeers = peerServiceEnabled();
    const result = await transaction(async (db) => {
      const [user] = await query(
        "SELECT id FROM users WHERE id=$1 AND status='active' FOR UPDATE",
        [identity.userId],
        db,
      );
      if (!user) throw new ApiError(401, 'SESSION_EXPIRED', '登录已失效');
      const [media] = await query<{
        versionId: string;
        durationMs: number;
        accessPolicy: string;
        dramaId: string;
        width: number;
        height: number;
        hasLow: boolean;
        adaptive: boolean;
        trialId: string | null;
        trialSeconds: number;
        peerReady: boolean;
        freePeerReady: boolean;
      }>(
        `SELECT (SELECT t.id FROM episode_trial_clips t WHERE t.version_id=v.id AND t.seconds=e.trial_seconds) AS "trialId",
        e.trial_seconds AS "trialSeconds",d.id AS "dramaId",v.id AS "versionId",o.duration_ms::float8 AS "durationMs",e.access_policy AS "accessPolicy",o.width,o.height,(h.low_segment_count IS NOT NULL) AS "hasLow",(h.variant_rates IS NOT NULL) AS adaptive,
         ($5::boolean AND e.access_policy='free' AND EXISTS (SELECT 1 FROM media_segment_digests f WHERE f.media_version_id=v.id)) AS "freePeerReady",
         ($2::boolean AND e.access_policy='paid' AND NOT h.ever_free
           AND EXISTS (SELECT 1 FROM media_segment_digests f WHERE f.media_version_id=v.id)
           AND EXISTS (SELECT 1 FROM user_sessions a JOIN verified_devices vd
             ON vd.id=a.verified_device_id AND vd.user_id=a.user_id AND vd.platform='android' AND vd.revoked_at IS NULL
             WHERE a.id=$3 AND a.user_id=$4 AND a.revoked_at IS NULL AND a.access_expires_at>now()
               AND a.expires_at>now())) AS "peerReady"
         FROM episodes e JOIN dramas d ON d.id=e.drama_id JOIN media_versions v ON v.id=e.active_media_version_id JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls' JOIN media_hls h ON h.media_version_id=v.id WHERE e.id=$1 AND e.status='published' AND d.status='published' AND v.status='ready' FOR SHARE OF e,d,v`,
        [
          episodeId,
          checkPeers,
          identity.sessionId ?? null,
          identity.userId,
          freePeers,
        ],
        db,
      );
      if (!media) {
        const [published] = await query(
          "SELECT e.id FROM episodes e JOIN dramas d ON d.id=e.drama_id WHERE e.id=$1 AND e.status='published' AND d.status='published'",
          [episodeId],
          db,
        );
        if (!published)
          throw new ApiError(404, 'CONTENT_UNAVAILABLE', '本集暂不可播放');
        throw new ApiError(
          409,
          'SECURE_MEDIA_REQUIRED',
          '内容正在安全升级，请稍后重试',
        );
      }
      if (requiresProtectedPlayback(media.dramaId, media.accessPolicy))
        throw new ApiError(
          403,
          'DEVICE_PROOF_REQUIRED',
          '请升级应用并验证设备后播放',
        );
      // The same transaction sees the content policy and entitlement; request-time reads check them again.
      const trial =
        media.accessPolicy === 'paid' &&
        !(await hasEntitlement(identity.userId, media.dramaId, episodeId, db));
      if (trial && !media.trialId)
        throw new ApiError(
          403,
          'PURCHASE_REQUIRED',
          '请购买本集或整剧后继续观看',
        );
      if (!trial && media.peerReady)
        throw new ApiError(
          409,
          'PEER_DEVICE_PROOF_REQUIRED',
          '请使用设备证明申请付费互传播放',
        );
      const position = await playbackSlots(db, identity.userId, ref, episodeId);
      await db.query(
        'UPDATE playback_sessions SET revoked_at=now() WHERE user_id=$1 AND identity_ref=$2 AND revoked_at IS NULL',
        [identity.userId, ref],
      );
      await db.query(
        `INSERT INTO playback_sessions(id,user_id,episode_id,token_hash,identity_ref,media_version_id,expires_at,absolute_expires_at,created_at,start_position_ms,trial_id) VALUES($1,$2,$3,$4,$5,$6,now()+interval '180 seconds',now()+interval '2 hours',clock_timestamp(),$7,$8)`,
        [
          id,
          identity.userId,
          episodeId,
          mediaHash(token),
          ref,
          media.versionId,
          trial ? 0 : position,
          trial ? media.trialId : null,
        ],
      );
      return {
        versionId: trial && media.trialId ? media.trialId : media.versionId,
        ...(trial ? { trialSeconds: media.trialSeconds } : {}),
        durationMs: trial ? media.trialSeconds * 1000 : media.durationMs,
        videoWidth: media.width,
        videoHeight: media.height,
        positionMs: trial ? 0 : position,
        adaptive: !trial && media.adaptive,
        qualities: trial
          ? []
          : playbackQualities(media.width, media.height, media.hasLow),
        ...(media.freePeerReady ? { p2p: 'free' as const } : {}),
      };
    });
    return {
      ...result,
      protocol: 'hls' as const,
      url: origin + '/media/' + token + '/index.m3u8',
      episodeId,
      playbackSessionId: id,
      expiresAt: new Date(Date.now() + 180000).toISOString(),
      renewAfterSeconds: 60,
    };
  });
}
export async function createPreview(
  actor: Actor,
  adminToken: string,
  versionId: string,
) {
  const [ready] = await query(
    "SELECT v.id FROM media_versions v JOIN media_hls h ON h.media_version_id=v.id WHERE v.id=$1 AND v.status='ready'",
    [versionId],
  );
  if (!ready)
    throw new ApiError(
      409,
      'SECURE_MEDIA_REQUIRED',
      '需要重新处理为加密视频后才能预览',
    );
  const token = randomBytes(32).toString('hex');
  await query(
    'INSERT INTO media_preview_sessions(token_hash,media_version_id,actor_id,admin_token_hash) VALUES($1,$2,$3,$4)',
    [mediaHash(token), versionId, actor.id, digest(adminToken)],
  );
  return {
    url: mediaOrigin() + '/media/' + token + '/index.m3u8',
    protocol: 'hls',
    expiresAt: new Date(Date.now() + 1800000).toISOString(),
  };
}
interface AuthorizedResource {
  id: string;
  userId: string | null;
  versionId: string;
  episodeId: string | null;
  bucket: string;
  objectKey: string;
}
export interface AuthorizedMedia extends AuthorizedResource {
  playlist: string;
  lowPlaylist: string | null;
  wrappedKey: WrappedKey;
  variantRates: number[] | null;
  positionMs: number;
}
export function authorizeMedia(token: string): Promise<AuthorizedMedia>;
export function authorizeMedia(
  token: string,
  segment: string,
): Promise<AuthorizedResource & { nextSegment: string | null }>;
export async function authorizeMedia(token: string, segment?: string) {
  if (!/^[a-f0-9]{64}$/.test(token))
    throw new ApiError(401, 'MEDIA_UNAUTHORIZED', '播放凭证无效');
  // One authoritative lookup covers playback and administrator preview. A
  // preview still revalidates the administrator session below on every request.
  const filename = segment && /^seg(\d{5})\.ts$/.exec(segment);
  if (segment !== undefined && !filename)
    throw new ApiError(404, 'NOT_FOUND', '分片不存在');
  const sequence = filename ? Number(filename[1]) : null;
  const next =
    sequence === null ? null : `seg${String(sequence + 1).padStart(5, '0')}.ts`;
  const [media] = await query<
    AuthorizedMedia & {
      actorId: string | null;
      adminTokenHash: string | null;
      segmentExists: boolean;
      nextExists: boolean;
    }
  >(
    `WITH playback AS (SELECT s.id,s.user_id AS "userId",s.media_version_id AS "versionId",s.trial_id AS "trialId",s.episode_id AS "episodeId",o.bucket,o.object_key AS "objectKey",s.start_position_ms::float8 AS "positionMs" FROM playback_sessions s JOIN users u ON u.id=s.user_id AND u.status='active' JOIN episodes e ON e.id=s.episode_id AND e.active_media_version_id=s.media_version_id AND e.status='published' JOIN dramas d ON d.id=e.drama_id AND d.status='published' AND (d.playback_revoked_at IS NULL OR s.created_at>d.playback_revoked_at) JOIN media_versions v ON v.id=s.media_version_id AND v.status='ready' JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls' JOIN media_hls h ON h.media_version_id=v.id WHERE s.token_hash=$1 AND s.verified_device_id IS NULL AND (e.access_policy='free' OR ($4 <> 'all' AND $4 <> d.id::text)) AND s.revoked_at IS NULL AND s.expires_at>now() AND s.absolute_expires_at>now() AND ((s.identity_ref LIKE 'session:%' AND EXISTS(SELECT 1 FROM user_sessions a WHERE 'session:'||a.id=s.identity_ref AND a.user_id=s.user_id AND a.revoked_at IS NULL AND a.expires_at>now())) OR (s.identity_ref LIKE 'guest:%' AND EXISTS(SELECT 1 FROM user_devices a WHERE 'guest:'||a.token_hash=s.identity_ref AND a.user_id=s.user_id AND a.expires_at>now()))) AND ((s.trial_id IS NOT NULL AND e.access_policy='paid' AND EXISTS(SELECT 1 FROM episode_trial_clips clip WHERE clip.id=s.trial_id AND clip.version_id=v.id AND clip.seconds=e.trial_seconds)) OR
 (s.trial_id IS NULL AND (e.access_policy='free' OR EXISTS(SELECT 1 FROM entitlement_grants g JOIN commerce_products p ON p.id=g.product_id JOIN payment_transactions t ON t.id=g.transaction_id WHERE g.user_id=s.user_id AND g.revoked_at IS NULL AND NOT t.refunded AND p.drama_id=e.drama_id AND (p.kind='drama' OR p.episode_id=e.id)))))), candidates AS (
SELECT playback.*,NULL::text AS "actorId",NULL::text AS "adminTokenHash" FROM playback
UNION ALL
SELECT s.id,NULL::uuid AS "userId",s.media_version_id AS "versionId",NULL::uuid AS "trialId",NULL::uuid AS "episodeId",o.bucket,o.object_key AS "objectKey",0::float8 AS "positionMs",s.actor_id AS "actorId",s.admin_token_hash AS "adminTokenHash" FROM media_preview_sessions s JOIN media_versions v ON v.id=s.media_version_id AND v.status='ready' JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls' WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT EXISTS(SELECT 1 FROM playback))
SELECT c.id,c."userId",c."episodeId",c."actorId",c."adminTokenHash",c."positionMs",
  COALESCE(t.id,c."versionId") AS "versionId",COALESCE(t.bucket,c.bucket) AS bucket,COALESCE(t.object_key,c."objectKey") AS "objectKey",
  CASE WHEN $2::text IS NULL THEN COALESCE(t.playlist,h.playlist) END AS playlist,
  CASE WHEN t.id IS NULL AND $2::text IS NULL THEN h.low_playlist END AS "lowPlaylist",
  CASE WHEN $2::text IS NULL THEN COALESCE(t.wrapped_key,h.wrapped_key) END AS "wrappedKey",
  CASE WHEN t.id IS NULL AND $2::text IS NULL THEN h.variant_rates END AS "variantRates",
  CASE WHEN $2::text IS NOT NULL THEN CASE
    WHEN t.id IS NOT NULL THEN $2=ANY(regexp_split_to_array(t.playlist,E'\\\\r?\\\\n'))
    WHEN $3::int>=10000 THEN $3::int-10000<h.low_segment_count AND $2=ANY(regexp_split_to_array(h.low_playlist,E'\\\\r?\\\\n'))
    ELSE $3::int<h.segment_count AND $2=ANY(regexp_split_to_array(h.playlist,E'\\\\r?\\\\n'))
  END END AS "segmentExists",
  CASE WHEN t.id IS NULL AND $5::text IS NOT NULL AND c."userId" IS NOT NULL THEN CASE
    WHEN $3::int>=10000 THEN $3::int-10000+1<h.low_segment_count AND $5=ANY(regexp_split_to_array(h.low_playlist,E'\\\\r?\\\\n'))
    ELSE $3::int+1<h.segment_count AND $5=ANY(regexp_split_to_array(h.playlist,E'\\\\r?\\\\n'))
  END END AS "nextExists"
FROM candidates c JOIN media_hls h ON h.media_version_id=c."versionId"
 LEFT JOIN episode_trial_clips t ON t.id=c."trialId"
 WHERE c."trialId" IS NULL OR t.id IS NOT NULL`,
    [
      mediaHash(token),
      segment ?? null,
      sequence,
      process.env.MEDIA_DEVICE_POLICY ?? '',
      next,
    ],
  );
  if (!media)
    throw new ApiError(401, 'MEDIA_UNAUTHORIZED', '播放凭证已过期或内容不可用');
  if (media.actorId !== null) {
    if (!media.adminTokenHash)
      throw new ApiError(401, 'MEDIA_UNAUTHORIZED', '播放凭证无效');
    const preview = media;
    const admin = await authenticateHash(media.adminTokenHash);
    if (
      admin.actor.id !== preview.actorId ||
      !admin.actor.permissions.some(
        (p) => p === 'media:upload' || p === 'content:publish',
      )
    )
      throw new ApiError(403, 'FORBIDDEN', '没有预览权限');
  }
  if (segment !== undefined && !media.segmentExists)
    throw new ApiError(404, 'NOT_FOUND', '分片不存在');
  return { ...media, nextSegment: media.nextExists ? next : null };
}
export async function renewPlayback(
  identity: Identity,
  bearer: string,
  id: string,
) {
  return budget('media', 4, async () => {
    const ref = playbackIdentity(identity, bearer);
    return transaction(async (db) => {
      const [session] = await query<{
        trial_id: string | null;
        episode_id: string;
        drama_id: string;
        access_policy: string;
      }>(
        `SELECT s.trial_id,s.episode_id,e.drama_id,e.access_policy FROM playback_sessions s JOIN episodes e ON e.id=s.episode_id AND e.active_media_version_id=s.media_version_id JOIN dramas d ON d.id=e.drama_id JOIN media_versions v ON v.id=s.media_version_id WHERE s.id=$1 AND s.user_id=$2 AND s.identity_ref=$3 AND s.verified_device_id IS NULL AND s.revoked_at IS NULL AND s.expires_at>now() AND s.absolute_expires_at>now() AND e.status='published' AND d.status='published' AND (d.playback_revoked_at IS NULL OR s.created_at>d.playback_revoked_at) AND v.status='ready' AND (s.trial_id IS NULL OR (e.access_policy='paid' AND EXISTS(SELECT FROM episode_trial_clips t WHERE t.id=s.trial_id AND t.version_id=v.id AND t.seconds=e.trial_seconds))) FOR UPDATE OF s FOR SHARE OF e,d,v`,
        [id, identity.userId, ref],
        db,
      );
      if (!session)
        throw new ApiError(401, 'MEDIA_UNAUTHORIZED', '播放会话已结束');
      if (requiresProtectedPlayback(session.drama_id, session.access_policy))
        throw new ApiError(
          403,
          'DEVICE_PROOF_REQUIRED',
          '请升级应用并验证设备后播放',
        );
      if (!session.trial_id)
        await playbackEntitlement(identity.userId, session.episode_id, db);
      const [lease] = await query<{ expiresAt: string }>(
        `UPDATE playback_sessions SET expires_at=LEAST(absolute_expires_at,now()+interval '180 seconds') WHERE id=$1 RETURNING (to_jsonb(expires_at)#>>'{}') AS "expiresAt"`,
        [id],
        db,
      );
      return requireRow(lease);
    });
  });
}
export async function segmentUpstream(
  media: Pick<AuthorizedResource, 'bucket' | 'objectKey'>,
  file: string,
) {
  const prefix = media.objectKey.slice(0, media.objectKey.lastIndexOf('/') + 1);
  return storage.internalReadUrl(media.bucket, prefix + file);
}
export async function nextEpisodeWarm(
  media: AuthorizedMedia,
  low: boolean,
  expected: string,
) {
  if (!media.userId || !media.episodeId) return null;
  // Restrict speculation to the next published episode in the current drama.
  // The query only prepares bytes for free episodes. No playback session is created.
  const [target] = await query<{
    versionId: string;
    bucket: string;
    objectKey: string;
    playlist: string;
    positionMs: number;
  }>(
    `WITH following AS (
       SELECT e.* FROM episodes current_episode JOIN episodes e ON e.drama_id=current_episode.drama_id
       JOIN dramas d ON d.id=e.drama_id AND d.status='published'
       WHERE current_episode.id=$1 AND e.episode_no>current_episode.episode_no AND e.status='published'
       ORDER BY e.episode_no LIMIT 1
     ) SELECT v.id AS "versionId",o.bucket,o.object_key AS "objectKey",
       CASE WHEN $3 THEN COALESCE(h.low_playlist,h.playlist) ELSE h.playlist END AS playlist,
       COALESCE(p.position_ms,0)::float8 AS "positionMs"
     FROM following e JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
     JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls'
     JOIN media_hls h ON h.media_version_id=v.id
     LEFT JOIN watch_progress p ON p.episode_id=e.id AND p.user_id=$2
     WHERE e.access_policy='free' AND e.id=$4`,
    [media.episodeId, media.userId, low, expected],
  );
  if (!target) return null;
  const file = hlsStartSegment(target.playlist, target.positionMs);
  return file
    ? {
        resource: target.versionId + '/' + file,
        upstream: await segmentUpstream(target, file),
      }
    : null;
}
export function mediaKey(media: AuthorizedMedia) {
  return unwrapMediaKey(media.wrappedKey, media.versionId);
}
export function mediaPlaylist(playlist: string): string {
  const lines = playlist.split(/\r?\n/);
  for (const line of lines) {
    if (line && !line.startsWith('#') && !/^seg\d{5}\.ts$/.test(line))
      throw new ApiError(503, 'INVALID_MEDIA', '媒体索引无效');
    if (
      line.startsWith('#') &&
      !/^(?:#EXTM3U|#EXT-X-VERSION:\d+|#EXT-X-TARGETDURATION:\d+|#EXT-X-MEDIA-SEQUENCE:\d+|#EXT-X-PLAYLIST-TYPE:VOD|#EXT-X-ENDLIST|#EXTINF:\d+(?:\.\d+)?,|#EXT-X-KEY:METHOD=AES-128,URI="key"(?:,IV=0x[a-f0-9]{32})?)$/i.test(
        line,
      )
    )
      throw new ApiError(503, 'INVALID_MEDIA', '媒体索引无效');
  }
  return lines.join('\n');
}

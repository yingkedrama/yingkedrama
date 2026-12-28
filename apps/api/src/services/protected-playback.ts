import { brand } from '../brand';
import { androidPeerAvailable } from './media-p2p-config';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { budget } from '@shortvideo/runtime/security';
import { unwrapMediaKey } from '@shortvideo/runtime/media-crypto';
import type { WrappedKey } from '@shortvideo/runtime/media-crypto';
import { ApiError, requireRow } from '../errors';
import { playbackEntitlement } from './commerce';
import type { Identity } from './identity';
import { mediaOrigin, playbackQualities, playbackSlots } from './media';
import {
  consumeDeviceChallenge,
  deviceForSession,
  lockDeviceAccount,
  verifyDeviceAction,
} from './verified-devices';
import type { DeviceActionProof, VerifiedDevice } from './verified-devices';
import { hlsStartSegment } from '@shortvideo/runtime/hls';

const objectPrefix = /^videos\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/$/;
function leaseSecret() {
  const value = process.env.MEDIA_DEVICE_LEASE_SECRET ?? '';
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new ApiError(
      503,
      'SECURE_PLAYBACK_UNAVAILABLE',
      '设备播放服务尚未配置',
    );
  return Buffer.from(value, 'hex');
}

export function requiresProtectedPlayback(
  dramaId: string,
  accessPolicy: string,
) {
  const policy = process.env.MEDIA_DEVICE_POLICY;
  return accessPolicy !== 'free' && (policy === 'all' || policy === dramaId);
}

interface PlaybackSource {
  dramaId: string;
  accessPolicy: string;
  peerReady: boolean;
  versionId: string;
  bucket: string;
  objectKey: string;
  durationMs: number;
  playlist: string;
  wrappedKey: WrappedKey;
  segmentCount: number;
  lowSegmentCount: number | null;
  lowPlaylist: string | null;
  variantRates: number[] | null;
  width: number;
  height: number;
}
async function source(
  db: Db,
  id: string,
  sessionId: string | null = null,
  checkPeers = false,
) {
  const [source] = await query<PlaybackSource>(
    `SELECT d.id AS "dramaId",e.access_policy AS "accessPolicy",v.id AS "versionId",
       ($3::boolean AND NOT h.ever_free AND EXISTS(SELECT 1 FROM media_segment_digests f WHERE f.media_version_id=v.id)) AS "peerReady",
       o.bucket,o.object_key AS "objectKey",o.duration_ms::float8 AS "durationMs",
       h.playlist,h.wrapped_key AS "wrappedKey",h.segment_count AS "segmentCount",
       h.low_segment_count AS "lowSegmentCount",h.low_playlist AS "lowPlaylist",h.variant_rates AS "variantRates",o.width,o.height
     FROM episodes e JOIN dramas d ON d.id=e.drama_id AND d.status='published'
     JOIN media_versions v ON v.id=e.active_media_version_id AND v.status='ready'
     JOIN media_outputs o ON o.media_version_id=v.id AND o.format='hls'
     JOIN media_hls h ON h.media_version_id=v.id
     WHERE e.id=$1 AND e.status='published' AND e.deleted_at IS NULL AND (
       $2::uuid IS NULL OR EXISTS (
         SELECT FROM playback_sessions s WHERE s.id=$2 AND s.episode_id=e.id
         AND (d.playback_revoked_at IS NULL OR s.created_at>d.playback_revoked_at)
       )
     ) FOR SHARE OF e,d,v`,
    [id, sessionId, checkPeers],
    db,
  );
  if (!source || source.accessPolicy !== 'paid')
    throw new ApiError(
      403,
      'SECURE_PLAYBACK_UNAVAILABLE',
      '此内容暂不可使用设备播放',
    );
  if (
    !process.env.S3_BUCKET_MEDIA ||
    source.bucket !== process.env.S3_BUCKET_MEDIA
  )
    throw new ApiError(503, 'SECURE_PLAYBACK_UNAVAILABLE', '媒体来源尚未配置');
  return source;
}

function requireStrictBridge(peerStrict: boolean, strictBridge: boolean) {
  if (peerStrict && !strictBridge)
    throw new ApiError(
      403,
      'PLAYBACK_UPGRADE_REQUIRED',
      '请更新' + brand.name + ' App 后重新打开本集',
    );
}

function tokens(
  secret: Buffer,
  device: VerifiedDevice,
  value: PlaybackSource,
  sessionId: string,
  expiresAt: Date,
  positionMs: number,
  peerStrict: boolean,
) {
  const prefix = value.objectKey.slice(0, value.objectKey.lastIndexOf('/') + 1);
  const segmentNames = value.playlist
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'));
  if (
    value.segmentCount < 1 ||
    value.segmentCount > 1000 ||
    segmentNames.length !== value.segmentCount ||
    !objectPrefix.test(prefix) ||
    prefix.split('/')[2] !== value.versionId ||
    segmentNames.some(
      (file, index) => file !== `seg${String(index).padStart(5, '0')}.ts`,
    )
  )
    throw new ApiError(503, 'INVALID_MEDIA', '媒体索引无效');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(Buffer.from('yk-media-lease-v1'));
  const contentKey = unwrapMediaKey(value.wrappedKey, value.versionId);
  try {
    const ciphertext = Buffer.concat([
      cipher.update(
        JSON.stringify({
          version: value.versionId,
          session: sessionId,
          revalidate:
            process.env.MEDIA_DEVICE_DELIVERY === 'per-request' || peerStrict,
          exp: Math.floor(expiresAt.getTime() / 1000),
          prefix,
          count: value.segmentCount,
          start: hlsStartSegment(value.playlist, positionMs),
          ...(value.lowPlaylist
            ? { lowStart: hlsStartSegment(value.lowPlaylist, positionMs) }
            : {}),
          ...(value.variantRates ? { rates: value.variantRates } : {}),
          ...(value.lowSegmentCount === null
            ? {}
            : { lowCount: value.lowSegmentCount }),
          publicKey: device.mediaPublicKey,
          key: contentKey.toString('hex'),
        }),
      ),
      cipher.final(),
    ]);
    return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString(
      'base64url',
    );
  } finally {
    contentKey.fill(0);
  }
}

export async function protectedPlayback(
  identity: Identity,
  episodeId: string,
  proof: DeviceActionProof,
  strictBridge = false,
) {
  const secret = leaseSecret();
  const origin = mediaOrigin();
  const purpose = strictBridge ? 'play-p2p' : 'play';
  await consumeDeviceChallenge(
    proof.challenge,
    purpose,
    identity.sessionId ?? undefined,
  );
  return budget('media:protected', 4, () =>
    transaction(async (db) => {
      await lockDeviceAccount(db, identity.userId);
      const device = await deviceForSession(db, identity, proof);
      await verifyDeviceAction(db, device, proof, purpose, episodeId);
      const canPeer =
        strictBridge && device.platform === 'android' && androidPeerAvailable();
      const media = await source(db, episodeId, null, canPeer);
      const peerStrict = canPeer && media.peerReady;
      const required = requiresProtectedPlayback(
        media.dramaId,
        media.accessPolicy,
      );
      if (!peerStrict && !required)
        throw new ApiError(
          409,
          'PEER_PLAYBACK_UNAVAILABLE',
          '本集继续使用普通授权播放',
        );
      await playbackEntitlement(identity.userId, episodeId, db);
      // Locally verifiable credentials may outlive database revocation by up to 60s.
      // Keep the slot reserved until those credentials expire even after logout.
      const [active] = await query(
        'SELECT 1 FROM playback_sessions WHERE user_id=$1 AND verified_device_id<>$2 AND expires_at>clock_timestamp() LIMIT 1',
        [identity.userId, device.id],
        db,
      );
      if (active)
        throw new ApiError(
          409,
          'PLAYBACK_DEVICE_LIMIT',
          '另一台设备正在播放，请稍等后重试',
        );
      const sessionId = randomUUID();
      const ref = 'session:' + identity.sessionId;
      const positionMs = required
        ? ((
            await query<{ position: number }>(
              'SELECT position_ms::float8 AS position FROM watch_progress WHERE user_id=$1 AND episode_id=$2',
              [identity.userId, episodeId],
              db,
            )
          )[0]?.position ?? 0)
        : await playbackSlots(db, identity.userId, ref, episodeId);
      await db.query(
        'UPDATE playback_sessions SET revoked_at=now() WHERE user_id=$1 AND (verified_device_id=$2 OR (verified_device_id IS NULL AND ($4::boolean OR identity_ref=$3))) AND revoked_at IS NULL',
        [identity.userId, device.id, ref, required],
      );
      const lease = requireRow(
        (
          await query<{ expiresAt: Date }>(
            `INSERT INTO playback_sessions(id,user_id,episode_id,identity_ref,media_version_id,expires_at,absolute_expires_at,verified_device_id,created_at,start_position_ms,peer_strict)
       VALUES($1,$2,$3,$4,$5,now()+interval '60 seconds',clock_timestamp()+interval '2 hours',$6,clock_timestamp(),$7,$8)
       RETURNING expires_at AS "expiresAt"`,
            [
              sessionId,
              identity.userId,
              episodeId,
              ref,
              media.versionId,
              device.id,
              positionMs,
              peerStrict,
            ],
            db,
          )
        )[0],
      );
      return {
        protocol: 'hls' as const,
        url: origin + '/media/v2/' + media.versionId + '/index.m3u8',
        playbackSessionId: sessionId,
        episodeId,
        versionId: media.versionId,
        durationMs: media.durationMs,
        videoWidth: media.width,
        videoHeight: media.height,
        qualities: playbackQualities(
          media.width,
          media.height,
          media.lowSegmentCount !== null,
        ),
        positionMs,
        adaptive: media.variantRates !== null,
        expiresAt: lease.expiresAt.toISOString(),
        renewAfterSeconds: 45,
        ...(peerStrict ? { p2pStrict: true, p2p: 'paid' as const } : {}),
        mediaLease: tokens(
          secret,
          device,
          media,
          sessionId,
          lease.expiresAt,
          positionMs,
          peerStrict,
        ),
      };
    }),
  );
}

export async function renewProtectedPlayback(
  identity: Identity,
  sessionId: string,
  proof: DeviceActionProof,
  strictBridge = false,
) {
  const secret = leaseSecret();
  const purpose = strictBridge ? 'renew-p2p' : 'renew';
  await consumeDeviceChallenge(
    proof.challenge,
    purpose,
    identity.sessionId ?? undefined,
  );
  return budget('media:protected', 4, () =>
    transaction(async (db) => {
      await lockDeviceAccount(db, identity.userId);
      const device = await deviceForSession(db, identity, proof);
      await verifyDeviceAction(db, device, proof, purpose, sessionId);
      const [session] = await query<{
        episode_id: string;
        media_version_id: string;
        position: number;
        peer_strict: boolean;
      }>(
        `SELECT episode_id,media_version_id,peer_strict,start_position_ms::float8 AS position FROM playback_sessions WHERE id=$1 AND user_id=$2 AND verified_device_id=$3
       AND identity_ref=$4 AND revoked_at IS NULL AND expires_at>clock_timestamp()
       AND absolute_expires_at>clock_timestamp() FOR UPDATE`,
        [
          sessionId,
          identity.userId,
          device.id,
          'session:' + identity.sessionId,
        ],
        db,
      );
      if (!session)
        throw new ApiError(401, 'MEDIA_UNAUTHORIZED', '播放会话已结束');
      const media = await source(db, session.episode_id, sessionId);
      requireStrictBridge(session.peer_strict, strictBridge);
      if (
        media.versionId !== session.media_version_id ||
        (!session.peer_strict &&
          !requiresProtectedPlayback(media.dramaId, media.accessPolicy))
      )
        throw new ApiError(
          401,
          'MEDIA_UNAUTHORIZED',
          '视频版本已更新，请重新播放',
        );
      await playbackEntitlement(identity.userId, session.episode_id, db);
      const lease = requireRow(
        (
          await query<{ expiresAt: Date }>(
            `UPDATE playback_sessions SET expires_at=LEAST(absolute_expires_at,now()+interval '60 seconds')
       WHERE id=$1 RETURNING expires_at AS "expiresAt"`,
            [sessionId],
            db,
          )
        )[0],
      );
      return {
        expiresAt: lease.expiresAt.toISOString(),
        mediaLease: tokens(
          secret,
          device,
          media,
          sessionId,
          lease.expiresAt,
          session.position,
          session.peer_strict,
        ),
      };
    }),
  );
}

// Called after the gateway validates the encrypted lease and device signature.
export async function revalidateProtectedPlayback(
  sessionId: string,
  versionId: string,
) {
  const [session] = await query(
    `SELECT 1
     FROM playback_sessions s
     JOIN users u ON u.id=s.user_id AND u.status='active'
     JOIN verified_devices vd ON vd.id=s.verified_device_id AND vd.user_id=s.user_id AND vd.revoked_at IS NULL
     JOIN user_sessions a ON 'session:'||a.id=s.identity_ref AND a.user_id=s.user_id
       AND a.verified_device_id=vd.id AND a.revoked_at IS NULL
       AND a.access_expires_at>now() AND a.expires_at>now()
     JOIN episodes e ON e.id=s.episode_id AND e.active_media_version_id=s.media_version_id AND e.status='published' AND e.deleted_at IS NULL
     JOIN dramas d ON d.id=e.drama_id AND d.status='published'
       AND (d.playback_revoked_at IS NULL OR s.created_at>d.playback_revoked_at)
     JOIN media_versions v ON v.id=s.media_version_id AND v.status='ready'
     WHERE s.id=$1 AND s.media_version_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.absolute_expires_at>now()
       AND (s.peer_strict OR $3='all' OR $3=d.id::text) AND e.access_policy='paid'
       AND EXISTS (
         SELECT 1 FROM entitlement_grants g JOIN commerce_products p ON p.id=g.product_id
         JOIN payment_transactions t ON t.id=g.transaction_id
         WHERE g.user_id=s.user_id AND g.revoked_at IS NULL AND NOT t.refunded AND p.drama_id=e.drama_id
           AND (p.kind='drama' OR p.episode_id=e.id)
       )`,
    [sessionId, versionId, process.env.MEDIA_DEVICE_POLICY ?? ''],
  );
  if (!session) throw new ApiError(403, 'MEDIA_UNAUTHORIZED', '播放会话已结束');
}

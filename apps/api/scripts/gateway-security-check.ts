// Run only through pnpm infra:services:test against this checkout's isolated local stack.
import assert from 'node:assert/strict';
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createHash,
} from 'node:crypto';
import { query, pool } from '@shortvideo/database';
import {
  env,
  digest,
  storage,
  redis,
  key,
  connectRuntime,
  closeRuntime,
} from '@shortvideo/runtime';
import { wrapMediaKey } from '@shortvideo/runtime/media-crypto';
import { createPlayback } from '../src/services/media';
import { uploadRelayUrl } from '../src/services/upload-relay';
import { assetUrl } from '../src/services/asset-delivery';
import { initializeAuth, login, logout } from '../src/services/auth';
const origin = 'http://127.0.0.1:' + (process.env.GATEWAY_PORT ?? '4087');
const prefix = 'gateway-check-' + randomUUID();
const ids = {
  otherUser: randomUUID(),
  otherSession: randomUUID(),
  user: randomUUID(),
  session: randomUUID(),
  asset: randomUUID(),
  drama: randomUUID(),
  upload: randomUUID(),
  media: randomUUID(),
  version: randomUUID(),
  episode: randomUUID(),
  nextVersion: randomUUID(),
  nextEpisode: randomUUID(),
  relayUpload: randomUUID(),
  release: randomUUID(),
};
const bearer = randomBytes(32).toString('hex');
const encryptionKey = randomBytes(16);
const bucket = env.S3_BUCKET_MEDIA,
  objectPrefix = 'videos/' + prefix + '/',
  nextPrefix = objectPrefix + 'next/';
const cipher = createCipheriv('aes-128-cbc', encryptionKey, Buffer.alloc(16));
const segment = Buffer.concat([
  cipher.update(Buffer.alloc(188 * 4, 0x47)),
  cipher.final(),
]);
const cleanResponse = async (response: Response) => {
  const text = await response.text();
  const headerValues: string[] = [];
  response.headers.forEach((value, name) =>
    headerValues.push(name + ':' + value),
  );
  const headers = headerValues.join('\n');
  for (const secret of [
    objectPrefix,
    bucket + '/',
    'X-Amz-',
    'minio:',
    'X-Media-Upstream',
  ]) {
    assert.equal(
      (text + headers).toLowerCase().includes(secret.toLowerCase()),
      false,
      'Origin detail escaped',
    );
  }
  return text;
};
let rateKey: string | undefined;
let relayAdminToken = '';
let relayCapability = '';
await connectRuntime();
try {
  assert.equal((await fetch(origin + '/health')).status, 200);
  const nonces = new Set<string>();
  for (let count = 0; count < 2; count++) {
    const page = await fetch(origin + '/');
    assert.equal(page.status, 200);
    const policy = page.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
    assert.ok(nonce, 'Administrator page requires a nonce CSP');
    assert.ok(policy.includes("'strict-dynamic'"));
    const html = await page.text();
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    assert.ok(scripts.length > 0);
    assert.ok(scripts.every((tag) => tag.includes('nonce="' + nonce + '"')));
    nonces.add(nonce);
  }
  assert.equal(nonces.size, 2, 'Administrator nonce must change per response');
  for (const spoof of ['203.0.113.9', '2001:db8::1234']) {
    const forgedKey = key('rate:public:' + digest(spoof));
    const before = await redis.get(forgedKey);
    assert.equal(
      (
        await fetch(origin + '/api/app/categories', {
          headers: { 'x-forwarded-for': spoof, 'x-gateway-secret': 'forged' },
        })
      ).status,
      200,
    );
    assert.equal(
      await redis.get(forgedKey),
      before,
      'Forwarded client headers cannot choose the rate-limit identity',
    );
  }
  await initializeAuth();
  relayAdminToken = (
    await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD, prefix)
  ).token;
  const relayBytes = Buffer.alloc(3 * 1024 * 1024, 0x5a);
  await query(
    "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at,mime_type) VALUES($1,'image',$2,$3,$4,'system_admin',now()+interval '1 hour','image/png')",
    [
      ids.relayUpload,
      bucket,
      'assets/' + ids.relayUpload + '/image',
      relayBytes.length,
    ],
  );
  const previousRelayOrigin = process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
  process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = origin;
  const relay = await uploadRelayUrl(relayAdminToken, ids.relayUpload, null);
  if (previousRelayOrigin === undefined)
    delete process.env.UPLOAD_RELAY_PUBLIC_BASE_URL;
  else process.env.UPLOAD_RELAY_PUBLIC_BASE_URL = previousRelayOrigin;
  assert.ok(relay);
  relayCapability = new URL(relay).pathname.split('/')[2] ?? '';
  const preflight = await fetch(relay, {
    method: 'OPTIONS',
    headers: {
      Origin: env.ADMIN_ORIGIN,
      'Access-Control-Request-Method': 'PUT',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('access-control-allow-origin'),
    env.ADMIN_ORIGIN,
  );
  assert.equal(
    (
      await fetch(relay, {
        method: 'PUT',
        headers: { Origin: 'https://attacker.invalid' },
        body: 'test',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(relay, {
        method: 'PUT',
        headers: { Origin: env.ADMIN_ORIGIN },
        body: 'wrong',
      })
    ).status,
    403,
  );
  const uploaded = await fetch(relay, {
    method: 'PUT',
    headers: { Origin: env.ADMIN_ORIGIN, 'content-type': 'image/png' },
    body: relayBytes,
  });
  assert.equal(uploaded.status, 200);
  assert.ok(uploaded.headers.get('etag'));
  await cleanResponse(uploaded);
  const relayObject = await storage.get(
    bucket,
    'assets/' + ids.relayUpload + '/image',
  );
  assert.ok(relayObject.Body);
  assert.deepEqual(
    Buffer.from(await relayObject.Body.transformToByteArray()),
    relayBytes,
  );
  await logout(relayAdminToken);
  assert.equal(
    (
      await fetch(relay, {
        method: 'PUT',
        headers: { Origin: env.ADMIN_ORIGIN },
        body: relayBytes,
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(origin + '/internal/uploads/authorize')).status,
    404,
  );
  await query(
    "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','gateway check')",
    [ids.user],
  );
  await query(
    "INSERT INTO user_sessions(id,user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,$4,'gateway check',now()+interval '15 minutes',now()+interval '1 day')",
    [ids.session, ids.user, digest(bearer), digest(randomUUID())],
  );
  await query(
    "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,created_by_actor,name) VALUES($1,'generated',$3,$2,'image/png',1,1,1,'test','test')",
    [ids.asset, 'assets/' + prefix, bucket],
  );
  await storage.put(
    bucket,
    'assets/' + prefix,
    Buffer.from('image fixture'),
    'image/png',
  );
  const priorMediaOrigin = process.env.MEDIA_PUBLIC_BASE_URL;
  process.env.MEDIA_PUBLIC_BASE_URL = origin;
  const imageUrl = await assetUrl(ids.asset, bucket, 'assets/' + prefix);
  if (priorMediaOrigin === undefined) delete process.env.MEDIA_PUBLIC_BASE_URL;
  else process.env.MEDIA_PUBLIC_BASE_URL = priorMediaOrigin;
  const image = await fetch(imageUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(await cleanResponse(image), 'image fixture');
  assert.equal(
    (await fetch(imageUrl + '?url=https://attacker.invalid')).status,
    403,
  );
  await query("UPDATE operation_assets SET status='archived' WHERE id=$1", [
    ids.asset,
  ]);
  assert.equal(
    (await fetch(imageUrl)).status,
    403,
    'Image readiness is checked on every read',
  );
  await query("UPDATE operation_assets SET status='ready' WHERE id=$1", [
    ids.asset,
  ]);
  // A gateway fixture exercises immutable bytes without issuing a real APK.
  // Supply the same test certificate to infra:security and this process.
  if (process.env.APP_ANDROID_CERT_SHA256) {
    const apk = randomBytes(2 * 1024 * 1024),
      sha = createHash('sha256').update(apk).digest('hex'),
      apkKey = 'app-releases/' + ids.release + '/gateway-fixture.apk';
    await storage.put(
      env.S3_BUCKET_ORIGINALS,
      apkKey,
      apk,
      'application/vnd.android.package-archive',
    );
    await query(
      `INSERT INTO app_releases(id,package_name,version_code,version_name,size_bytes,sha256,certificate_sha256,min_sdk,bucket,object_key,status,published_at)
       VALUES($1,$2,1,'gateway-fixture',$3,$4,$5,23,$6,$7,'published',now())`,
      [
        ids.release,
        'gateway.fixture.p' + ids.release.replaceAll('-', ''),
        apk.length,
        sha,
        process.env.APP_ANDROID_CERT_SHA256,
        env.S3_BUCKET_ORIGINALS,
        apkKey,
      ],
    );
    const expires = Math.floor(Date.now() / 1000) + 1700;
    const download = (expiry: number) =>
      origin +
      '/app-downloads/' +
      ids.release +
      '/' +
      expiry +
      '/' +
      digest(`app-download:v1:${ids.release}:${expiry}`);
    const first = await fetch(download(expires), {
      headers: { Range: 'bytes=1024-2047' },
    });
    assert.equal(first.status, 206);
    assert.equal(
      first.headers.get('content-range'),
      `bytes 1024-2047/${apk.length}`,
    );
    assert.deepEqual(
      Buffer.from(await first.arrayBuffer()),
      apk.subarray(1024, 2048),
    );
    const full = await fetch(download(expires));
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), apk);
    assert.equal(full.headers.get('x-download-cache'), 'HIT');
    const freshCredential = await fetch(download(expires + 1), {
      headers: { Range: 'bytes=1048576-' },
    });
    assert.equal(freshCredential.status, 206);
    assert.equal(freshCredential.headers.get('x-download-cache'), 'HIT');
    assert.equal(freshCredential.headers.get('x-asset-resource'), null);
    assert.equal(freshCredential.headers.get('x-asset-upstream'), null);
    assert.equal(freshCredential.headers.get('location'), null);
    assert.equal(
      freshCredential.headers.get('cache-control'),
      'private, no-store',
    );
    assert.deepEqual(
      Buffer.from(await freshCredential.arrayBuffer()),
      apk.subarray(1048576),
    );
    const head = await fetch(download(expires), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), apk.length);
    assert.equal(head.headers.get('x-download-cache'), 'HIT');
    assert.equal(
      (await fetch(download(expires), { headers: { Range: 'bytes=0-2,8-9' } }))
        .status,
      400,
    );
    assert.equal(
      (
        await fetch(download(expires), {
          headers: { Range: `bytes=${apk.length}-` },
        })
      ).status,
      416,
    );
    assert.equal(
      (await fetch(download(expires).slice(0, -1) + 'z')).status,
      404,
    );
    const forged =
      download(expires).slice(0, -1) +
      (download(expires).endsWith('0') ? '1' : '0');
    assert.equal((await fetch(forged)).status, 403);
    assert.equal(
      (await fetch(download(expires) + '?source=ignored')).status,
      403,
    );
    assert.equal(
      (await fetch(download(Math.floor(Date.now() / 1000) - 1))).status,
      403,
    );
    await query("UPDATE app_releases SET status='revoked' WHERE id=$1", [
      ids.release,
    ]);
    assert.equal(
      (await fetch(download(expires))).status,
      403,
      'APK cache cannot bypass withdrawal',
    );
    console.log(
      'APK gateway passed: first Range, shared immutable cache across credentials, resume bytes, HEAD, invalid ranges, expiry and cached revocation.',
    );
  }
  await query(
    "INSERT INTO dramas(id,title,cover_asset_id,status,published_at) VALUES($1,$2,$3,'published',now())",
    [ids.drama, prefix, ids.asset],
  );
  await query(
    "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,created_by_actor,expires_at) VALUES($1,'video','test',$2,1,'test',now()+interval '1 hour')",
    [ids.upload, prefix],
  );
  await query('INSERT INTO media_assets(id,upload_session_id) VALUES($1,$2)', [
    ids.media,
    ids.upload,
  ]);
  await query(
    "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,1,'test','ready')",
    [ids.version, ids.media],
  );
  await query(
    "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'hls','hls',$3,$2,100,9000,240,426,'h264')",
    [ids.version, objectPrefix + 'index.m3u8', bucket],
  );
  await query(
    `INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,$2,'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg00000.ts\n#EXT-X-ENDLIST',1)`,
    [ids.version, JSON.stringify(wrapMediaKey(encryptionKey, ids.version))],
  );
  await query(
    "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$2,1,'test',$3,$4,'published',now(),'free')",
    [ids.episode, ids.drama, ids.media, ids.version],
  );

  await storage.put(
    bucket,
    objectPrefix + 'seg00000.ts',
    segment,
    'video/mp2t',
  );
  const playback = await createPlayback(
    { userId: ids.user, sessionId: ids.session, registered: true },
    'Bearer ' + bearer,
    ids.episode,
  );
  const path = new URL('.', playback.url).pathname;
  for (const name of ['master.m3u8', 'index.m3u8']) {
    const response = await fetch(origin + path + name);
    assert.equal(response.status, 200);
    await cleanResponse(response);
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 2000));
  await storage.remove(bucket, objectPrefix + 'seg00000.ts');
  assert.equal((await fetch(origin + path + '480p.m3u8')).status, 404);
  const lowPlaylist =
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10000\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg10000.ts\n#EXTINF:4,\nseg10001.ts\n#EXT-X-ENDLIST';
  await query(
    'UPDATE media_hls SET low_playlist=$2,low_segment_count=2 WHERE media_version_id=$1',
    [ids.version, lowPlaylist],
  );
  const low = await fetch(origin + path + '480p.m3u8');
  assert.equal(low.status, 200);
  assert.equal(await low.text(), lowPlaylist);
  await query(
    'UPDATE media_hls SET variant_rates=ARRAY[1800000,1200000,700000,500000] WHERE media_version_id=$1',
    [ids.version],
  );
  const master = await fetch(origin + path + 'master-low.m3u8');
  assert.equal(master.status, 200);
  assert.match(
    await master.text(),
    /BANDWIDTH=700000,AVERAGE-BANDWIDTH=500000\n480p.m3u8\n.*\nindex.m3u8/,
  );
  await storage.put(
    bucket,
    objectPrefix + 'seg10000.ts',
    segment,
    'video/mp2t',
  );
  await storage.put(
    bucket,
    objectPrefix + 'seg10001.ts',
    segment,
    'video/mp2t',
  );
  const lowSegment = await fetch(origin + path + 'seg10000.ts');
  assert.equal(lowSegment.status, 200);
  assert.deepEqual(Buffer.from(await lowSegment.arrayBuffer()), segment);
  assert.equal(lowSegment.headers.get('x-media-next-upstream'), null);
  assert.equal(lowSegment.headers.get('x-media-next-resource'), null);
  // Give the independent gateway warmer one scheduling window and time for local storage.
  await new Promise<void>((resolve) => setTimeout(resolve, 2000));
  await storage.remove(bucket, objectPrefix + 'seg10001.ts');
  const warmed = await fetch(origin + path + 'seg10001.ts');
  assert.equal(warmed.status, 200);
  assert.equal(warmed.headers.get('x-media-cache'), 'HIT');
  assert.deepEqual(Buffer.from(await warmed.arrayBuffer()), segment);
  // The ordinary gateway maps an out-of-playlist auth subrequest to a media error.
  const beyondLow = await fetch(origin + path + 'seg10002.ts');
  assert.equal(beyondLow.status, 503);
  await cleanResponse(beyondLow);
  const keyResponse = await fetch(origin + path + 'key');
  assert.equal(keyResponse.status, 200);
  assert.deepEqual(Buffer.from(await keyResponse.arrayBuffer()), encryptionKey);
  const first = await fetch(origin + path + 'seg00000.ts');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-media-cache'), 'HIT');
  assert.match(
    first.headers.get('server-timing') ?? '',
    /^media_auth;dur=\d+(?:\.\d+)?$/,
  );
  assert.match(first.headers.get('x-media-auth-seconds') ?? '', /^\d+\.\d+$/);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), segment);
  await query(
    "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,2,'test','ready')",
    [ids.nextVersion, ids.media],
  );
  await query(
    "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'hls','hls',$2,$3,100,9000,240,426,'h264')",
    [ids.nextVersion, bucket, nextPrefix + 'index.m3u8'],
  );
  await query(
    'INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) SELECT $1,$2,playlist,segment_count FROM media_hls WHERE media_version_id=$3',
    [
      ids.nextVersion,
      JSON.stringify(wrapMediaKey(encryptionKey, ids.nextVersion)),
      ids.version,
    ],
  );
  await query(
    "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$2,2,'test',$3,$4,'published',now(),'free')",
    [ids.nextEpisode, ids.drama, ids.media, ids.nextVersion],
  );
  await storage.put(bucket, nextPrefix + 'seg00000.ts', segment, 'video/mp2t');
  const prepared = await fetch(
    origin + path + 'prepare/720p/' + ids.nextEpisode,
  );
  assert.equal(prepared.status, 204);
  await cleanResponse(prepared);
  const [lease] = await query<{ revoked_at: Date | null }>(
    'SELECT revoked_at FROM playback_sessions WHERE id=$1',
    [playback.playbackSessionId],
  );
  assert.equal(
    lease?.revoked_at,
    null,
    'Warmup must preserve the current lease',
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 2000));
  await storage.remove(bucket, nextPrefix + 'seg00000.ts');
  const otherToken = randomBytes(32).toString('hex');
  await query(
    "INSERT INTO users(id,account_kind,display_name) VALUES($1,'registered','gateway other')",
    [ids.otherUser],
  );
  await query(
    "INSERT INTO user_sessions(id,user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,$4,'gateway other',now()+interval '15 minutes',now()+interval '1 day')",
    [ids.otherSession, ids.otherUser, digest(otherToken), digest(randomUUID())],
  );
  const next = await createPlayback(
    { userId: ids.otherUser, sessionId: ids.otherSession, registered: true },
    'Bearer ' + otherToken,
    ids.nextEpisode,
  );
  const nextSegment = await fetch(
    origin + new URL('.', next.url).pathname + 'seg00000.ts',
  );
  assert.equal(nextSegment.status, 200);
  assert.equal(nextSegment.headers.get('x-media-cache'), 'HIT');
  assert.deepEqual(Buffer.from(await nextSegment.arrayBuffer()), segment);
  // A first partial read must fill the full-object cache, not repeatedly fetch
  // uncached 206 responses from private storage when a native player seeks.
  await storage.put(
    bucket,
    objectPrefix + 'seg00001.ts',
    segment,
    'video/mp2t',
  );
  await query(
    `UPDATE media_hls SET playlist=replace(playlist,'#EXT-X-ENDLIST',$2),segment_count=2 WHERE media_version_id=$1`,
    [ids.version, '#EXTINF:4,\nseg00001.ts\n#EXT-X-ENDLIST'],
  );
  const rangeFirst = await fetch(origin + path + 'seg00001.ts', {
    headers: { range: 'bytes=188-375', 'accept-encoding': 'identity' },
  });
  assert.equal(rangeFirst.status, 206);
  assert.equal(rangeFirst.headers.get('x-media-cache'), 'MISS');
  assert.deepEqual(
    Buffer.from(await rangeFirst.arrayBuffer()),
    segment.subarray(188, 376),
  );
  await storage.remove(bucket, objectPrefix + 'seg00001.ts');
  const fullAfterRange = await fetch(origin + path + 'seg00001.ts', {
    headers: { 'accept-encoding': 'gzip, deflate' },
  });
  assert.equal(fullAfterRange.status, 200);
  assert.equal(fullAfterRange.headers.get('x-media-cache'), 'HIT');
  assert.deepEqual(Buffer.from(await fullAfterRange.arrayBuffer()), segment);
  const suffix = await fetch(origin + path + 'seg00001.ts', {
    headers: { range: 'bytes=-16' },
  });
  assert.equal(suffix.status, 206);
  assert.deepEqual(
    Buffer.from(await suffix.arrayBuffer()),
    segment.subarray(-16),
  );
  const changedRange = await fetch(origin + path + 'seg00001.ts', {
    headers: { range: 'bytes=0-15', 'if-range': '"different-etag"' },
  });
  assert.equal(changedRange.status, 200);
  assert.deepEqual(Buffer.from(await changedRange.arrayBuffer()), segment);
  const outsideRange = await fetch(origin + path + 'seg00001.ts', {
    headers: { range: 'bytes=999999-' },
  });
  assert.equal(outsideRange.status, 416);
  await cleanResponse(outsideRange);
  // Keep the missing-object and cache-revocation assertions below independent.
  await query(
    "UPDATE media_hls SET playlist=replace(playlist,'seg00001.ts','seg00002.ts'),segment_count=3 WHERE media_version_id=$1",
    [ids.version],
  );
  await storage.remove(bucket, objectPrefix + 'seg00000.ts');
  const hit = await fetch(origin + path + 'seg00000.ts');
  assert.equal(
    hit.status,
    200,
    'Previously cached segment should survive origin removal',
  );
  assert.equal(hit.headers.get('x-media-cache'), 'HIT');
  assert.deepEqual(Buffer.from(await hit.arrayBuffer()), segment);
  const missing = await fetch(origin + path + 'seg00002.ts');
  assert.equal(missing.status, 503);
  await cleanResponse(missing);
  const range = await fetch(origin + path + 'seg00000.ts', {
    headers: { range: 'bytes=0-1,3-4' },
  });
  assert.equal(range.status, 400);
  rateKey = key('rate:media:segment:' + playback.playbackSessionId);
  await redis.set(rateKey, '240', 'EX', 60);
  const limited = await fetch(origin + path + 'seg00000.ts');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  await cleanResponse(limited);
  await redis.del(rateKey);
  await query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [
    ids.session,
  ]);
  const denied = await fetch(origin + path + 'seg00000.ts');
  assert.equal(denied.status, 403, 'Cache hit must recheck session revocation');
  await cleanResponse(denied);
  const warmDenied = await fetch(origin + path + 'seg10001.ts');
  assert.equal(
    warmDenied.status,
    403,
    'Warm cache must recheck session revocation',
  );
  await cleanResponse(warmDenied);
  assert.equal((await fetch(origin + path + 'key')).status, 401);
  assert.equal((await fetch(origin + '/internal/media/authorize')).status, 404);
  await query('UPDATE user_sessions SET revoked_at=NULL WHERE id=$1', [
    ids.session,
  ]);

  const playKey = key('rate:play:' + ids.user);
  await redis.set(playKey, '60', 'EX', 60);
  try {
    assert.equal(
      (
        await fetch(origin + '/api/app/me/playback/' + ids.episode, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + bearer },
        })
      ).status,
      429,
    );
    assert.equal(
      (
        await fetch(origin + '/api/app/me/playback/' + ids.episode, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + otherToken },
        })
      ).status,
      200,
      'BFF preserves separate account budgets',
    );
  } finally {
    await redis.del(playKey);
  }

  await query('UPDATE user_sessions SET revoked_at=NULL WHERE id=$1', [
    ids.session,
  ]);
  const fresh = await createPlayback(
    { userId: ids.user, sessionId: ids.session, registered: true },
    'Bearer ' + bearer,
    ids.episode,
  );
  assert.equal(
    (
      await fetch(
        origin + '/api/app/me/playback-sessions/' + fresh.playbackSessionId,
        { method: 'DELETE', headers: { authorization: 'Bearer ' + bearer } },
      )
    ).status,
    200,
  );
  const released = await fetch(origin + new URL(fresh.url).pathname);
  assert.equal(released.status, 401);
  const anonymous = await fetch(
    env.S3_PUBLIC_ENDPOINT + '/' + bucket + '/' + objectPrefix + 'seg00000.ts',
  );
  assert.ok([403, 404].includes(anonymous.status));
  console.log(
    'Gateway integration passed: encrypted bytes, next-segment warming, private key, cache reauthorization, rate Retry-After, revocation, origin errors, ranges, private origin.',
  );
} finally {
  await query('DELETE FROM app_releases WHERE id=$1', [ids.release]);
  await storage.remove(
    env.S3_BUCKET_ORIGINALS,
    'app-releases/' + ids.release + '/gateway-fixture.apk',
  );
  if (relayAdminToken) await logout(relayAdminToken);
  if (relayCapability)
    await redis.del(
      key(
        'upload-relay:' +
          (await import('node:crypto'))
            .createHash('sha256')
            .update(relayCapability)
            .digest('hex'),
      ),
    );
  await storage.remove(bucket, 'assets/' + ids.relayUpload + '/image');
  await storage.remove(bucket, 'assets/' + prefix);
  await query('DELETE FROM upload_sessions WHERE id=$1', [ids.relayUpload]);
  if (rateKey) await redis.del(rateKey);
  await storage.remove(bucket, objectPrefix + 'seg10000.ts');
  await storage.remove(bucket, objectPrefix + 'seg10001.ts');
  await storage.remove(bucket, objectPrefix + 'seg00000.ts');
  await storage.remove(bucket, objectPrefix + 'seg00001.ts');
  await storage.remove(bucket, nextPrefix + 'seg00000.ts');
  await query('DELETE FROM playback_sessions WHERE user_id=ANY($1::uuid[])', [
    [ids.user, ids.otherUser],
  ]);
  await query('DELETE FROM episodes WHERE id=ANY($1::uuid[])', [
    [ids.episode, ids.nextEpisode],
  ]);
  await query('DELETE FROM dramas WHERE id=$1', [ids.drama]);
  await query('DELETE FROM media_hls WHERE media_version_id=ANY($1::uuid[])', [
    [ids.version, ids.nextVersion],
  ]);
  await query(
    'DELETE FROM media_outputs WHERE media_version_id=ANY($1::uuid[])',
    [[ids.version, ids.nextVersion]],
  );
  await query('DELETE FROM media_versions WHERE id=ANY($1::uuid[])', [
    [ids.version, ids.nextVersion],
  ]);
  await query('DELETE FROM media_assets WHERE id=$1', [ids.media]);
  await query('DELETE FROM upload_sessions WHERE id=$1', [ids.upload]);
  await query('DELETE FROM operation_assets WHERE id=$1', [ids.asset]);
  await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
    [ids.user, ids.otherUser],
  ]);
  encryptionKey.fill(0);
  await closeRuntime();
  await pool.end();
}

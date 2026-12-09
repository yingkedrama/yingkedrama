import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  createCipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import { chmod, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(
  new URL('../packages/runtime/package.json', import.meta.url),
);
const {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} = require('@aws-sdk/client-s3');

export async function prepareLeaseSmoke({
  docker,
  image,
  project,
  temporary,
  args,
  env,
}) {
  const version = randomUUID();
  const name = `${project}-origin-${version}`;
  const host = 'lease-' + version + '.test';
  const prefix = `videos/${randomUUID()}/${version}/${randomUUID()}/`;
  const contentKey = randomBytes(16);
  const compatibilityId = randomUUID();
  const secret = randomBytes(32);
  const bucket = process.env.S3_BUCKET_MEDIA;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  const region = process.env.S3_REGION;
  if (new URL(process.env.S3_ENDPOINT).hostname !== '127.0.0.1')
    throw new Error('The gateway smoke origin must use checkout-local MinIO');
  const storage = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    region,
    credentials: { accessKeyId, secretAccessKey },
  });
  const cert = join(temporary, 'origin.crt');
  const key = join(temporary, 'origin.key');
  const config = join(temporary, 'origin.conf');
  const load = process.env.LOCAL_MEDIA_LOAD === '1';
  const segment = load
    ? randomBytes(320 * 1024)
    : Buffer.from('local ciphertext fixture');
  const playlist =
    '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\nseg00000.ts\n#EXT-X-ENDLIST\n';
  const lowPlaylist = playlist
    .replace('seg00000.ts', 'seg10000.ts')
    .replace('#EXT-X-ENDLIST', '#EXTINF:4,\nseg10001.ts\n#EXT-X-ENDLIST');
  let running = false;
  const files = new Set();
  async function clean() {
    try {
      if (running) docker(['rm', '-f', name], true);
    } finally {
      try {
        await Promise.all(
          [...files].map((Key) =>
            storage.send(new DeleteObjectCommand({ Bucket: bucket, Key })),
          ),
        );
      } finally {
        storage.destroy();
      }
    }
  }
  try {
    const generated = spawnSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=' + host,
        '-addext',
        'subjectAltName=DNS:' + host,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    if (generated.status !== 0)
      throw new Error('Could not create local TLS fixture');
    await chmod(key, 0o444);
    await writeFile(
      config,
      `pid /tmp/origin.pid;
events {}
http {
  log_format device_check 'device compatibility status=\$status';
  access_log off;
  error_log /dev/stderr crit;
  client_body_temp_path /tmp/client;
  proxy_temp_path /tmp/proxy;
  fastcgi_temp_path /tmp/fastcgi;
  uwsgi_temp_path /tmp/uwsgi;
  scgi_temp_path /tmp/scgi;
  server {
    listen 443 ssl;
    ssl_certificate /fixture.crt;
    ssl_certificate_key /fixture.key;
    location / { proxy_set_header Host \$http_host; proxy_pass http://minio:9000; }
  }
  server {
    listen 8081;
    location = /internal/media/device-revalidate {
      access_log /dev/stdout device_check;
      if (\$args = 'session=${compatibilityId}&version=${version}') { return 204; }
      return 403;
    }
  }
}`,
      { mode: 0o444 },
    );
    for (const [file, body, type] of [
      ['seg00000.ts', segment, 'video/mp2t'],
      ['seg10000.ts', segment, 'video/mp2t'],
      ['seg10001.ts', segment, 'video/mp2t'],
      ['480p.m3u8', lowPlaylist, 'application/vnd.apple.mpegurl'],
      ['index.m3u8', playlist, 'application/vnd.apple.mpegurl'],
    ]) {
      const Key = prefix + file;
      files.add(Key);
      await storage.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key,
          Body: body,
          ContentType: type,
        }),
      );
    }
    docker(
      [
        'run',
        '--detach',
        '--name',
        name,
        '--network',
        project + '_default',
        '--network-alias',
        host,
        '--label',
        'shortvideo.checkout=' + project,
        '--read-only',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,size=16m',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--memory',
        '128m',
        '--pids-limit',
        '32',
        '--mount',
        `type=bind,src=${cert},dst=/fixture.crt,readonly`,
        '--mount',
        `type=bind,src=${key},dst=/fixture.key,readonly`,
        '--mount',
        `type=bind,src=${config},dst=/fixture.conf,readonly`,
        '--entrypoint',
        'nginx',
        image,
        '-c',
        '/fixture.conf',
        '-g',
        'daemon off;',
      ],
      true,
    );
    running = true;
    args.push(
      '--mount',
      `type=bind,src=${cert},dst=/etc/ssl/certs/ca-certificates.crt,readonly`,
    );
    if (load)
      Object.assign(env, {
        GATEWAY_RATE: '2500r/s',
        GATEWAY_BURST: '2000',
        GATEWAY_CONNECTIONS: '512',
      });
    Object.assign(env, {
      MEDIA_DEVICE_LEASE_SECRET: secret.toString('hex'),
      GATEWAY_MEDIA_S3_ORIGIN: 'https://' + host,
      GATEWAY_MEDIA_S3_BUCKET: bucket,
      GATEWAY_MEDIA_S3_REGION: region,
      GATEWAY_MEDIA_S3_ACCESS_KEY: accessKeyId,
      GATEWAY_MEDIA_S3_SECRET_KEY: secretAccessKey,
      GATEWAY_MEDIA_S3_PATH_STYLE: 'true',
      API_UPSTREAM_HOST: host,
      API_UPSTREAM_PORT: '8081',
    });
  } catch (error) {
    await clean();
    throw error;
  }

  async function check(mapping) {
    const sha = (value) => createHash('sha256').update(value).digest('hex');
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const issue = (expires, device = keys, compatibilitySession, lowCount) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(Buffer.from('yk-media-lease-v1'));
      return Buffer.concat([
        iv,
        cipher.update(
          JSON.stringify({
            version,
            session: compatibilitySession ?? randomUUID(),
            revalidate: !!compatibilitySession,
            exp: expires,
            prefix,
            count: 1,
            lowCount,
            ...(lowCount
              ? {
                  lowStart: 'seg10000.ts',
                  rates: [1800000, 1200000, 700000, 500000],
                }
              : {}),
            publicKey: device.publicKey
              .export({ format: 'der', type: 'spki' })
              .toString('base64url'),
            key: contentKey.toString('hex'),
          }),
        ),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString('base64url');
    };
    const now = () => Math.floor(Date.now() / 1000);
    const token = issue(now() + 60);
    const path = (file) => '/media/v2/' + version + '/' + file;
    const headers = (
      file,
      lease = token,
      signer = keys,
      method = 'GET',
      time = String(now()),
    ) => {
      const nonce = randomBytes(16).toString('hex');
      const proof = [
        'yk-media-proof-v1',
        method,
        path(file),
        time,
        nonce,
        sha(lease),
      ].join('\n');
      return {
        'X-Media-Lease': lease,
        'X-Media-Time': time,
        'X-Media-Nonce': nonce,
        'X-Media-Proof': sign('sha256', Buffer.from(proof), {
          key: signer.privateKey,
          dsaEncoding: 'ieee-p1363',
        }).toString('base64url'),
      };
    };
    const fetchFile = (file, h, method = 'GET') =>
      fetch('http://' + mapping + path(file), {
        headers: h,
        method,
        signal: AbortSignal.timeout(5000),
      });
    const reject = async (file, h) => {
      const response = await fetchFile(file, h);
      assert.equal(response.status, 403, file + ' should deny proof');
      await response.body?.cancel();
    };
    await reject('seg00000.ts', {});
    await reject('seg00000.ts', headers('seg00000.ts', token, other));
    await reject('seg00000.ts', headers('seg00000.ts', issue(now() - 1)));
    await reject(
      'seg00000.ts',
      headers('seg00000.ts', token, keys, 'GET', String(now() - 6)),
    );
    await reject('seg00000.ts', headers('index.m3u8'));
    await reject('seg00001.ts', headers('seg00001.ts'));
    const index = await fetchFile('index.m3u8', headers('index.m3u8'));
    assert.equal(index.status, 200);
    assert.equal(await index.text(), playlist);
    await reject('480p.m3u8', headers('480p.m3u8'));
    await reject('seg10000.ts', headers('seg10000.ts'));
    const dual = issue(now() + 60, keys, undefined, 2);
    await reject('master-low.m3u8', {});
    const master = await fetchFile(
      'master-low.m3u8',
      headers('master-low.m3u8', dual),
    );
    assert.equal(master.status, 200);
    assert.match(
      await master.text(),
      /BANDWIDTH=700000,AVERAGE-BANDWIDTH=500000\n480p.m3u8\n.*\nindex.m3u8/,
    );
    const low = await fetchFile('480p.m3u8', headers('480p.m3u8', dual));
    assert.equal(low.status, 200);
    assert.equal(await low.text(), lowPlaylist);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await storage.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: prefix + 'seg10000.ts' }),
    );
    const lowSegment = await fetchFile(
      'seg10000.ts',
      headers('seg10000.ts', dual),
    );
    assert.equal(lowSegment.status, 200);
    assert.equal(lowSegment.headers.get('x-media-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await lowSegment.arrayBuffer()), segment);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await storage.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: prefix + 'seg10001.ts' }),
    );
    const warmed = await fetchFile('seg10001.ts', headers('seg10001.ts', dual));
    assert.equal(warmed.status, 200);
    assert.equal(warmed.headers.get('x-media-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await warmed.arrayBuffer()), segment);
    await reject('seg10001.ts', headers('seg10001.ts'));
    await reject('seg10002.ts', headers('seg10002.ts', dual));
    const keyHeaders = headers('key');
    const key = await fetchFile('key', keyHeaders);
    assert.equal(key.status, 200);
    assert.equal(key.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await key.arrayBuffer()), contentKey);
    await reject('key', keyHeaders);
    const head = await fetchFile(
      'key',
      headers('key', token, keys, 'HEAD'),
      'HEAD',
    );
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const signed = headers('seg00000.ts');
    const miss = await fetchFile('seg00000.ts', {
      ...signed,
      Range: 'bytes=0-4',
    });
    assert.equal(miss.status, 206);
    assert.equal(miss.headers.get('x-media-cache'), 'MISS');
    assert.deepEqual(
      Buffer.from(await miss.arrayBuffer()),
      segment.subarray(0, 5),
    );
    await reject('seg00000.ts', signed);
    await storage.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: prefix + 'seg00000.ts' }),
    );
    const hit = await fetchFile(
      'seg00000.ts',
      headers('seg00000.ts', issue(now() + 60, other), other),
    );
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('x-media-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await hit.arrayBuffer()), segment);
    assert.doesNotMatch(
      docker(['logs', name], true),
      /device compatibility status=/,
    );
    await reject(
      'seg00000.ts',
      headers('seg00000.ts', issue(now() + 60, keys, randomUUID())),
    );
    const fallback = await fetchFile(
      'seg00000.ts',
      headers('seg00000.ts', issue(now() + 60, keys, compatibilityId)),
    );
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get('x-media-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), segment);
    assert.match(
      docker(['logs', name], true),
      /device compatibility status=403[\s\S]*device compatibility status=204/,
    );
    if (load) {
      const { runLeaseLoad } = await import('./gateway-lease-load.mjs');
      const loadLease = issue(now() + 60);
      await runLeaseLoad(
        () => fetchFile('seg00000.ts', headers('seg00000.ts', loadLease)),
        segment.length,
      );
      assert.equal(
        (
          docker(['logs', name], true).match(/device compatibility status=/g) ??
          []
        ).length,
        2,
      );
    }
    console.log(
      'Protected media gateway passed private TLS origin, shared ciphertext cache, binary key, proof scope, expiry, replay and callbacks in compatibility mode only.',
    );
  }
  return { check, clean };
}

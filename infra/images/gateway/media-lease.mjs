import fs from 'fs';
import hashing from 'crypto';

const uuid = '[a-f0-9-]{36}';
const leaseId = new RegExp('^' + uuid + '$');
const target = new RegExp(
  '^/media/v2/(' +
    uuid +
    ')/(index\\.m3u8|480p\\.m3u8|key|seg([0-9]{5})\\.ts)$',
);
const sourcePrefix = new RegExp(
  '^videos/' + uuid + '/(' + uuid + ')/' + uuid + '/$',
);
const leasePattern = /^[A-Za-z0-9_-]{100,1024}$/;
const signaturePattern = /^[A-Za-z0-9_-]{86}$/;
const noncePattern = /^[a-f0-9]{32}$/;

let localConfig;
let decryptKey;
const hmac = (key, message) =>
  hashing.createHmac('sha256', key).update(message).digest();
const digest = (message) =>
  hashing.createHash('sha256').update(message).digest('hex');

function configuration() {
  if (!localConfig) {
    localConfig = JSON.parse(fs.readFileSync('/tmp/media-lease.conf', 'utf8'));
  }
  return localConfig;
}

async function verifyLease(config, request, now, replay) {
  const match = target.exec(request.path);
  if (
    !match ||
    !['GET', 'HEAD'].includes(request.method) ||
    !leasePattern.test(request.lease) ||
    !signaturePattern.test(request.signature) ||
    !noncePattern.test(request.nonce) ||
    !/^\d{10}$/.test(request.time) ||
    Math.abs(now - Number(request.time)) > 5
  )
    throw new Error('Invalid media proof');
  const packed = Buffer.from(request.lease, 'base64url');
  if (packed.toString('base64url') !== request.lease)
    throw new Error('Invalid lease');
  if (!decryptKey)
    decryptKey = crypto.subtle.importKey(
      'raw',
      Buffer.from(config.secret, 'hex'),
      'AES-GCM',
      false,
      ['decrypt'],
    );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: packed.subarray(0, 12),
      additionalData: Buffer.from('yk-media-lease-v1'),
    },
    await decryptKey,
    packed.subarray(12),
  );
  const lease = JSON.parse(Buffer.from(plaintext).toString());
  const prefix = sourcePrefix.exec(lease.prefix);
  if (
    lease.version !== match[1] ||
    !prefix ||
    prefix[1] !== lease.version ||
    !leaseId.test(lease.session) ||
    !Number.isInteger(lease.exp) ||
    lease.exp <= now ||
    lease.exp - now > 60 ||
    !Number.isInteger(lease.count) ||
    lease.count < 1 ||
    lease.count > 1000 ||
    !/^[a-f0-9]{32}$/.test(lease.key) ||
    !/^[A-Za-z0-9_-]{122}$/.test(lease.publicKey) ||
    (lease.lowCount !== undefined &&
      (!Number.isInteger(lease.lowCount) ||
        lease.lowCount < 1 ||
        lease.lowCount > 1000))
  )
    throw new Error('Invalid lease scope');
  const file = match[2];
  const segment = match[3] === undefined ? -1 : Number(match[3]);
  if (
    (file === '480p.m3u8' && !lease.lowCount) ||
    (segment >= 10000
      ? segment - 10000 >= (lease.lowCount || 0)
      : segment >= lease.count)
  )
    throw new Error('Invalid rendition scope');
  const publicKey = await crypto.subtle.importKey(
    'spki',
    Buffer.from(lease.publicKey, 'base64url'),
    {
      name: 'ECDSA',
      namedCurve: 'P-256',
    },
    false,
    ['verify'],
  );
  const proof = [
    'yk-media-proof-v1',
    request.method,
    request.path,
    request.time,
    request.nonce,
    digest(request.lease),
  ].join('\n');
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    Buffer.from(request.signature, 'base64url'),
    Buffer.from(proof),
  );
  if (!verified || !replay(digest(lease.publicKey + ':' + request.nonce)))
    throw new Error('Invalid or replayed media proof');
  lease.file = file;
  return lease;
}

function originUrl(config, object, now) {
  // Endpoint, bucket and read-only credentials come from deployment config.
  // The authenticated object key consists only of ASCII UUIDs and fixed suffixes.
  const host = config.pathStyle
    ? config.host
    : config.bucket + '.' + config.host;
  const path = '/' + (config.pathStyle ? config.bucket + '/' : '') + object;
  const time = (now || new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = time.slice(0, 8);
  const scope = date + '/' + config.region + '/s3/aws4_request';
  const params =
    'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=' +
    encodeURIComponent(config.accessKey + '/' + scope) +
    '&X-Amz-Date=' +
    time +
    '&X-Amz-Expires=30&X-Amz-SignedHeaders=host';
  const canonical = [
    'GET',
    path,
    params,
    'host:' + host + '\n',
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', time, scope, digest(canonical)].join(
    '\n',
  );
  const signingKey = hmac(
    hmac(hmac(hmac('AWS4' + config.secretKey, date), config.region), 's3'),
    'aws4_request',
  );
  return (
    config.scheme +
    '://' +
    host +
    path +
    '?' +
    params +
    '&X-Amz-Signature=' +
    hmac(signingKey, toSign).toString('hex')
  );
}

async function readLease(r) {
  const cfg = configuration();
  if (!cfg.enabled) throw new Error('Device playback is disabled');
  const lease = await verifyLease(
    cfg,
    {
      path: r.variables.request_uri,
      method: r.variables.request_method,
      lease: r.headersIn['X-Media-Lease'] || '',
      time: r.headersIn['X-Media-Time'] || '',
      nonce: r.headersIn['X-Media-Nonce'] || '',
      signature: r.headersIn['X-Media-Proof'] || '',
    },
    Math.floor(Date.now() / 1000),
    (key) => ngx.shared.mediaReplay.add(key, '1'),
  );
  if (lease.revalidate === true) {
    const result = await r.subrequest(
      '/_device_media_auth',
      'session=' + lease.session + '&version=' + lease.version,
    );
    if (result.status !== 204 || lease.exp <= Math.floor(Date.now() / 1000))
      throw new Error('Inactive media lease');
  }
  return lease;
}

async function authorize(r) {
  try {
    const lease = await readLease(r);
    if (lease.file === 'key') return r.return(403);
    r.variables.protected_upstream = originUrl(
      configuration(),
      lease.prefix + lease.file,
    );
    r.variables.protected_resource = 'device:v1:' + lease.prefix + lease.file;
  } catch (error) {
    r.return(403);
  }
}

async function contentKey(r) {
  try {
    const lease = await readLease(r);
    if (lease.file !== 'key') return r.return(403);
    r.return(200, r.method === 'HEAD' ? '' : Buffer.from(lease.key, 'hex'));
  } catch (error) {
    r.return(403);
  }
}

export default { authorize, contentKey, verifyLease, originUrl };

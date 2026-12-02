import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import assert from 'node:assert/strict';

const document = JSON.parse(await readFile('/app/manifest.json', 'utf8'));
const manifest = document.objects;
const configs = JSON.parse(process.env.REGION_COPY_TARGETS);
assert.equal(configs.project, document.project);
assert.equal(configs.storageCell, document.storageCell);
assert.match(configs.storageCell, /^c-\d+$/);
const abort = new AbortController();
process.on('SIGTERM', () => {
  abort.abort();
  process.exit(0);
});
process.on('SIGINT', () => {
  abort.abort();
  process.exit(0);
});
function client(endpoint, region, accessKeyId, secretAccessKey) {
  return new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
    requestHandler: { connectionTimeout: 5000, requestTimeout: 60000 },
  });
}
const source = {
  uploads: client(
    process.env.S3_ENDPOINT,
    process.env.S3_REGION,
    process.env.S3_ACCESS_KEY_ID,
    process.env.S3_SECRET_ACCESS_KEY,
  ),
  media: client(
    process.env.S3_MEDIA_ENDPOINT,
    process.env.S3_REGION,
    process.env.S3_MEDIA_ACCESS_KEY_ID,
    process.env.S3_MEDIA_SECRET_ACCESS_KEY,
  ),
};
const target = Object.fromEntries(
  Object.entries(configs.identities).map(([name, env]) => {
    const endpoint = new URL(env.AWS_ENDPOINT_URL_S3);
    assert.equal(endpoint.protocol, 'https:');
    assert.ok(
      endpoint.hostname.endsWith(
        '.storage.' + configs.storageCell + '.ap-southeast-1.aws.neon.tech',
      ),
    );
    return [
      name,
      client(
        endpoint.origin,
        env.AWS_REGION,
        env.AWS_ACCESS_KEY_ID,
        env.AWS_SECRET_ACCESS_KEY,
      ),
    ];
  }),
);
async function send(c, command) {
  return c.send(command, { abortSignal: abort.signal });
}
async function digest(body, expectedSize) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    assert.ok(size <= expectedSize);
    hash.update(chunk);
  }
  assert.equal(size, expectedSize);
  return hash.digest('hex');
}
async function denied(operation) {
  await assert.rejects(operation, (e) => e.$metadata?.httpStatusCode === 403);
}
try {
  const id = randomUUID();
  const body = Buffer.from('region migration identity verification');
  const upload = {
    Bucket: 'yingke-originals',
    Key: 'originals/migration-check-' + id,
  };
  const media = { Bucket: 'yingke-media', Key: 'videos/migration-check-' + id };
  const probes = [
    ['upload-writer', 'upload-reader', upload],
    ['media-writer', 'media-reader', media],
  ];
  try {
    for (const [writer, reader, object] of probes) {
      await send(
        target[writer],
        new PutObjectCommand({
          ...object,
          Body: body,
          ContentLength: body.length,
        }),
      );
      const got = await send(target[reader], new GetObjectCommand(object));
      assert.equal(
        await digest(got.Body, body.length),
        createHash('sha256').update(body).digest('hex'),
      );
      await denied(() =>
        send(
          target[reader],
          new PutObjectCommand({
            ...object,
            Body: body,
            ContentLength: body.length,
          }),
        ),
      );
      const env = configs.identities[writer];
      const r = await fetch(
        env.AWS_ENDPOINT_URL_S3 + '/' + object.Bucket + '/' + object.Key,
        { redirect: 'error', signal: AbortSignal.timeout(10000) },
      );
      assert.equal(r.status, 403);
      await r.body?.cancel();
    }
    const uw = configs.identities['upload-writer'],
      mw = configs.identities['media-writer'];
    const crossUpload = client(
      mw.AWS_ENDPOINT_URL_S3,
      'ap-southeast-1',
      uw.AWS_ACCESS_KEY_ID,
      uw.AWS_SECRET_ACCESS_KEY,
    );
    const crossMedia = client(
      uw.AWS_ENDPOINT_URL_S3,
      'ap-southeast-1',
      mw.AWS_ACCESS_KEY_ID,
      mw.AWS_SECRET_ACCESS_KEY,
    );
    try {
      await denied(() => send(crossUpload, new GetObjectCommand(media)));
      await denied(() => send(crossMedia, new GetObjectCommand(upload)));
    } finally {
      crossUpload.destroy();
      crossMedia.destroy();
    }
  } finally {
    for (const [writer, , object] of probes)
      await send(target[writer], new DeleteObjectCommand(object));
  }
  console.log(
    JSON.stringify({
      event: 'REGION_STORAGE_ISOLATION_VERIFIED',
      region: 'sin1',
      identities: 4,
      anonymousDenied: true,
      siblingDenied: true,
    }),
  );
  let count = 0,
    bytes = 0;
  for (const item of manifest) {
    const c =
      target[item.branchName === 'uploads' ? 'upload-writer' : 'media-writer'];
    const object = { Bucket: item.bucket, Key: item.key };
    let exists = false;
    try {
      await send(c, new HeadObjectCommand(object));
      exists = true;
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404) throw error;
    }
    if (!exists) {
      const etag = item.etag.startsWith('"')
        ? item.etag
        : '"' + item.etag + '"';
      const original = await send(
        source[item.branchName],
        new GetObjectCommand({ ...object, IfMatch: etag }),
      );
      assert.equal(Number(original.ContentLength), item.size);
      const hash = createHash('sha256');
      let copiedBytes = 0;
      const check = new Transform({
        transform(chunk, _, cb) {
          copiedBytes += chunk.length;
          if (copiedBytes > item.size)
            return cb(new Error('Source exceeded manifest size'));
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      original.Body.on('error', (error) => check.destroy(error));
      await send(
        c,
        new PutObjectCommand({
          ...object,
          Body: original.Body.pipe(check),
          ContentLength: item.size,
          ContentType: original.ContentType ?? 'application/octet-stream',
          Metadata: original.Metadata,
          CacheControl: original.CacheControl,
          IfNoneMatch: '*',
        }),
      );
      assert.equal(copiedBytes, item.size);
      assert.equal(hash.digest('hex'), item.sha256);
    }
    const readback = await send(c, new GetObjectCommand(object));
    assert.equal(await digest(readback.Body, item.size), item.sha256);
    if (item.key.includes('/parts/'))
      assert.equal(
        readback.ETag?.replaceAll('"', ''),
        item.etag.replaceAll('"', ''),
      );
    count++;
    bytes += item.size;
    console.log(
      JSON.stringify({
        event: 'REGION_OBJECT_VERIFIED',
        count,
        total: manifest.length,
        bytes,
      }),
    );
  }
  const digestValue = createHash('sha256')
    .update(
      JSON.stringify(
        manifest.map((x) => [x.branchName, x.bucket, x.key, x.size, x.sha256]),
      ),
    )
    .digest('hex');
  console.log(
    JSON.stringify({
      event: 'REGION_OBJECT_COPY_COMPLETE',
      count,
      bytes,
      sha256: digestValue,
      region: 'sin1',
    }),
  );
  setInterval(() => {}, 30000);
} catch (error) {
  console.error(
    JSON.stringify({
      event: 'REGION_OBJECT_COPY_FAILED',
      code: error.code ?? error.name,
      status: error.$metadata?.httpStatusCode ?? null,
      reason: error instanceof assert.AssertionError ? 'validation' : 'storage',
    }),
  );
  // Do not repeat writes indefinitely if a storage or integrity check failed.
  setInterval(() => {}, 30000);
}

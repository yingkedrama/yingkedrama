import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { Agent } from 'node:https';

const require = createRequire(
  new URL('../packages/runtime/package.json', import.meta.url),
);
const s3 = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const ouba =
  process.argv.length === 5 &&
  process.argv[3] === '--brand' &&
  process.argv[4] === 'ouba';
const originals = ouba ? 'ouba-originals' : 'yingke-originals';
const assets = ouba ? 'ouba-media' : 'yingke-media';
const destination = process.argv[3] === '--destination';
if (process.argv[3] && !destination && !ouba)
  throw new Error('Expected no arguments or --destination');
const folder = new URL(
  ouba
    ? '../.local/cloud/ouba/'
    : destination
      ? '../.local/data-migration/destination/'
      : '../.local/cloud/',
  import.meta.url,
);
const {
  uploadBranch,
  mediaBranch,
  adminOrigin,
  creatorOrigin = 'https://hulaquan.tv',
} = JSON.parse(await readFile(new URL('storage-layout.json', folder), 'utf8'));
if (
  ![uploadBranch, mediaBranch].every((name) => /^br-[a-z0-9-]+$/.test(name)) ||
  uploadBranch === mediaBranch ||
  ![adminOrigin, creatorOrigin].every(
    (origin) =>
      new URL(origin).origin === origin && origin.startsWith('https://'),
  )
)
  throw new Error('Invalid private storage layout');
if (ouba) {
  const { destination: target } = JSON.parse(
    await readFile(new URL('plan.json', folder), 'utf8'),
  );
  assert.equal(uploadBranch, target.branches.uploads);
  assert.equal(mediaBranch, target.branches.media);
  assert.equal(adminOrigin, 'https://admin.oouba.tv');
  assert.equal(creatorOrigin, 'https://creator.oouba.tv');
}
const uploadOrigins = [...new Set([adminOrigin, creatorOrigin])];
const clients = [];
async function identity(path, branch) {
  const values = parseEnv(await readFile(new URL(path, folder), 'utf8'));
  const endpoint = new URL(values.AWS_ENDPOINT_URL_S3);
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    !endpoint.hostname.startsWith(branch + '.storage.') ||
    !endpoint.hostname.endsWith('.aws.neon.tech')
  )
    throw new Error('Unexpected storage destination');
  return {
    endpoint: endpoint.origin,
    region: values.AWS_REGION,
    forcePathStyle: true,
    maxAttempts: 1,
    requestHandler: {
      connectionTimeout: 5000,
      requestTimeout: 10000,
      httpsAgent: new Agent({ proxyEnv: process.env }),
    },
    credentials: {
      accessKeyId: values.AWS_ACCESS_KEY_ID,
      secretAccessKey: values.AWS_SECRET_ACCESS_KEY,
    },
  };
}
const configs = {
  uploadWriter: await identity('api/upload-writer.env', uploadBranch),
  uploadReader: await identity('media-worker/upload-reader.env', uploadBranch),
  mediaWriter: await identity('media-worker/media-writer.env', mediaBranch),
  mediaReader: await identity('api/media-reader.env', mediaBranch),
};
function client(config) {
  const c = new s3.S3Client(config);
  clients.push(c);
  return c;
}
const uw = client(configs.uploadWriter),
  ur = client(configs.uploadReader);
const mw = client(configs.mediaWriter),
  mr = client(configs.mediaReader);
const crossUpload = client({
  ...configs.uploadWriter,
  endpoint: configs.mediaWriter.endpoint,
});
const crossMedia = client({
  ...configs.mediaWriter,
  endpoint: configs.uploadWriter.endpoint,
});
const id = randomUUID();
const original = {
  Bucket: originals,
  Key: 'originals/security-check-' + id,
};
const media = { Bucket: assets, Key: 'videos/security-check-' + id };
const payload = Buffer.from('private cloud storage verification ' + id);
const cleanup = [];
let step = 'initialize';
async function denied(operation) {
  await assert.rejects(
    operation,
    (error) => error.$metadata?.httpStatusCode === 403,
  );
}
try {
  step = 'list upload buckets';
  await uw.send(new s3.ListBucketsCommand({}));
  step = 'upload writer';
  cleanup.push([uw, original]);
  await uw.send(new s3.PutObjectCommand({ ...original, Body: payload }));
  step = 'upload reader';
  assert.equal(
    await (
      await ur.send(new s3.GetObjectCommand(original))
    ).Body.transformToString(),
    payload.toString(),
  );
  await denied(() =>
    ur.send(new s3.PutObjectCommand({ ...original, Body: payload })),
  );
  step = 'streamed media writer';
  cleanup.push([mw, media]);
  await mw.send(
    new s3.PutObjectCommand({
      ...media,
      Body: Readable.from([payload]),
      ContentLength: payload.length,
    }),
  );
  step = 'media reader';
  assert.equal(
    await (
      await mr.send(new s3.GetObjectCommand(media))
    ).Body.transformToString(),
    payload.toString(),
  );
  await denied(() =>
    mr.send(new s3.PutObjectCommand({ ...media, Body: payload })),
  );
  step = 'sibling isolation';
  await denied(() => crossUpload.send(new s3.GetObjectCommand(media)));
  await denied(() => crossMedia.send(new s3.GetObjectCommand(original)));
  step = 'anonymous rejection';
  for (const [config, object] of [
    [configs.uploadWriter, original],
    [configs.mediaWriter, media],
  ]) {
    const result = await fetch(
      config.endpoint + '/' + object.Bucket + '/' + object.Key,
      { signal: AbortSignal.timeout(10000), redirect: 'error' },
    );
    assert.equal(result.status, 403);
    await result.body?.cancel();
  }
  step = 'presigned upload';
  const signed = await getSignedUrl(
    uw,
    new s3.PutObjectCommand({
      ...original,
      ContentType: 'application/octet-stream',
    }),
    { expiresIn: 60 },
  );
  const result = await fetch(signed, {
    method: 'PUT',
    body: payload,
    headers: { 'content-type': 'application/octet-stream' },
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  assert.equal(result.ok, true);
  await result.body?.cancel();
  step = 'multipart';
  const { UploadId } = await uw.send(
    new s3.CreateMultipartUploadCommand(original),
  );
  assert.ok(UploadId);
  try {
    const url = await getSignedUrl(
      uw,
      new s3.UploadPartCommand({ ...original, UploadId, PartNumber: 1 }),
      { expiresIn: 60 },
    );
    const part = await fetch(url, {
      method: 'PUT',
      body: payload,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    assert.equal(part.ok, true);
    const ETag = part.headers.get('etag');
    assert.ok(ETag);
    await part.body?.cancel();
    await uw.send(
      new s3.CompleteMultipartUploadCommand({
        ...original,
        UploadId,
        MultipartUpload: { Parts: [{ ETag, PartNumber: 1 }] },
      }),
    );
  } catch (error) {
    await uw
      .send(new s3.AbortMultipartUploadCommand({ ...original, UploadId }))
      .catch(() => {});
    throw error;
  }
  step = 'upload CORS';
  for (const Bucket of [originals, assets]) {
    await uw.send(
      new s3.PutBucketCorsCommand({
        Bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: uploadOrigins,
              AllowedMethods:
                Bucket === originals ? ['PUT'] : ['GET', 'HEAD', 'PUT'],
              AllowedHeaders: ['content-type', 'range', 'x-amz-*'],
              ExposeHeaders: ['ETag', 'Content-Length', 'Content-Range'],
              MaxAgeSeconds: 300,
            },
          ],
        },
      }),
    );
    const cors = await uw.send(new s3.GetBucketCorsCommand({ Bucket }));
    assert.deepEqual(
      cors.CORSRules?.[0]?.AllowedOrigins?.sort(),
      [...uploadOrigins].sort(),
    );
  }
  console.log(
    'Verified private storage: read/write isolation, sibling rejection, anonymous rejection, streaming, signed PUT, multipart and exact upload CORS.',
  );
} catch (error) {
  console.error(
    'Cloud storage check failed at ' +
      step +
      ' (' +
      (error.$metadata?.httpStatusCode ?? error.code ?? 'validation') +
      ':' +
      (/^[A-Za-z][A-Za-z0-9_]{0,50}$/.test(error.name ?? '')
        ? error.name
        : 'error') +
      '); secrets were not printed.',
  );
  const response = error.$response;
  console.error(
    'Response type: ' +
      String(response?.headers?.['content-type'] ?? 'unknown'),
  );
  process.exitCode = 1;
} finally {
  for (const [writer, object] of cleanup) {
    try {
      await writer.send(new s3.DeleteObjectCommand(object));
    } catch {
      console.error('Own storage test fixture cleanup pending');
      process.exitCode = 1;
    }
  }
  for (const c of clients) c.destroy();
}

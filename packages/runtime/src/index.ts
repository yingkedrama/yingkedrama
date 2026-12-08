import { validateMediaKeyring } from './media-crypto';
import { inspectBucket } from './storage-probe';
import { configureBucketCors } from './storage-cors';
import { createRedisConnector } from './redis-connection';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { Redis } from 'ioredis';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Queue } from 'bullmq';
import { z } from 'zod';

const environmentSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.url(),
  CACHE_NAMESPACE: z.string().min(5),
  BULLMQ_PREFIX: z.string().min(5),
  S3_ENDPOINT: z.url(),
  S3_PUBLIC_ENDPOINT: z.url(),
  S3_MEDIA_ENDPOINT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.url().optional(),
  ),
  S3_REGION: z.string(),
  S3_ACCESS_KEY_ID: z.string(),
  S3_SECRET_ACCESS_KEY: z.string(),
  S3_BUCKET_ORIGINALS: z.string(),
  S3_BUCKET_MEDIA: z.string(),
  ADMIN_ORIGIN: z.url(),
  ADMIN_USERNAME: z.string().min(3),
  ADMIN_PASSWORD: z.string().min(16),
  SESSION_SECRET: z.string().min(32),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4017),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  MEDIA_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  S3_FORCE_PATH_STYLE: z.string().default('true'),
  WORKER_UPLOAD_CLEANUP: z.enum(['true', 'false']).default('true'),
});
type Environment = z.infer<typeof environmentSchema>;
// Validate only the configuration this process actually uses. Never require API credentials in workers.
export const env = new Proxy({} as Environment, {
  get(_target, property: keyof Environment) {
    const file = process.env[property + '_FILE'];
    const value = file
      ? readFileSync(file, 'utf8').trim()
      : process.env[property];
    return environmentSchema.shape[property].parse(value);
  },
});
const resources = new Map<string, object>();
function lazy<T extends object>(name: string, create: () => T): T {
  const instance = (): T => {
    let value = resources.get(name) as T | undefined;
    if (!value) {
      value = create();
      resources.set(name, value);
    }
    return value;
  };
  return new Proxy({} as T, {
    get(_target, property) {
      const value = instance();
      const field = Reflect.get(value, property, value);
      return typeof field === 'function' ? field.bind(value) : field;
    },
    ownKeys: () => Reflect.ownKeys(instance()),
    getOwnPropertyDescriptor: (_target, property) => {
      const descriptor = Object.getOwnPropertyDescriptor(instance(), property);
      return descriptor ? { ...descriptor, configurable: true } : undefined;
    },
    has: (_target, property) => Reflect.has(instance(), property),
  });
}
export const redis = lazy('redis', () => {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
    connectTimeout: 1000,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: (times) => Math.min(times * 200, 2000),
  });
  client.on('error', () => {});
  return client;
});
export const key = (suffix: string) => `${env.CACHE_NAMESPACE}:${suffix}`;
export const digest = (value: string) =>
  createHmac('sha256', env.SESSION_SECRET).update(value).digest('hex');
export const queueConnection = lazy('queueOptions', () => {
  const u = new URL(env.REDIS_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    password: decodeURIComponent(u.password),
    db: Number(u.pathname.slice(1) || 0),
    maxRetriesPerRequest: null,
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
  };
});
export const transcodes = lazy(
  'queue',
  () =>
    new Queue('transcodes', {
      connection: queueConnection,
      prefix: env.BULLMQ_PREFIX,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    }),
);
const s3Options = () => ({
  region: env.S3_REGION,
  requestChecksumCalculation: 'WHEN_REQUIRED' as const,
  forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  },
});
export const s3 = lazy(
  's3',
  () => new S3Client({ ...s3Options(), endpoint: env.S3_ENDPOINT }),
);
const publicS3 = lazy(
  'publicS3',
  () => new S3Client({ ...s3Options(), endpoint: env.S3_PUBLIC_ENDPOINT }),
);
const mediaS3 = lazy(
  'mediaS3',
  () =>
    new S3Client({
      ...s3Options(),
      endpoint: env.S3_MEDIA_ENDPOINT ?? env.S3_ENDPOINT,
      credentials: {
        accessKeyId: process.env.S3_MEDIA_ACCESS_KEY_ID ?? env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_MEDIA_SECRET_KEY_FILE
          ? readFileSync(process.env.S3_MEDIA_SECRET_KEY_FILE, 'utf8').trim()
          : (process.env.S3_MEDIA_SECRET_ACCESS_KEY ??
            env.S3_SECRET_ACCESS_KEY),
      },
    }),
);
const objectClient = (bucket: string, objectKey: string, browser = false) =>
  bucket === env.S3_BUCKET_MEDIA && objectKey.startsWith('videos/')
    ? mediaS3
    : browser
      ? publicS3
      : s3;

const uploadSiteOrigins = () => [
  ...new Set(
    [env.ADMIN_ORIGIN, process.env.CREATOR_WEB_ORIGIN].filter(
      (origin): origin is string => !!origin,
    ),
  ),
];

export const storage = {
  inspect: async () => ({
    originals: await inspectBucket(
      s3,
      env.S3_BUCKET_ORIGINALS,
      uploadSiteOrigins(),
    ),
    assets: await inspectBucket(s3, env.S3_BUCKET_MEDIA, uploadSiteOrigins()),
    media: await inspectBucket(mediaS3, env.S3_BUCKET_MEDIA, env.ADMIN_ORIGIN),
    uploadOriginsMatch: env.S3_ENDPOINT === env.S3_PUBLIC_ENDPOINT,
  }),
  configureUploadCors: async () => {
    const origins = uploadSiteOrigins();
    for (const origin of origins) {
      const url = URL.parse(origin);
      if (url?.origin !== origin || url.protocol !== 'https:')
        throw new Error('Upload CORS requires exact HTTPS site origins');
    }
    for (const Bucket of new Set([
      env.S3_BUCKET_ORIGINALS,
      env.S3_BUCKET_MEDIA,
    ]))
      await configureBucketCors(s3, Bucket, [
        {
          AllowedOrigins: origins,
          AllowedMethods:
            Bucket === env.S3_BUCKET_ORIGINALS && Bucket !== env.S3_BUCKET_MEDIA
              ? ['PUT']
              : ['GET', 'HEAD', 'PUT'],
          AllowedHeaders: ['content-type', 'range', 'x-amz-*'],
          ExposeHeaders: ['ETag', 'Content-Length', 'Content-Range'],
          MaxAgeSeconds: 300,
        },
      ]);
  },
  internalReadUrl: async (bucket: string, objectKey: string) =>
    getSignedUrl(
      objectClient(bucket, objectKey),
      new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
      { expiresIn: 30 },
    ),
  remove: async (
    bucket: string,
    objectKey: string,
    abortSignal?: AbortSignal,
  ) =>
    objectClient(bucket, objectKey).send(
      new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }),
      abortSignal ? { abortSignal } : {},
    ),
  get: async (
    bucket: string,
    objectKey: string,
    ifMatch?: string,
    abortSignal?: AbortSignal,
  ) =>
    objectClient(bucket, objectKey).send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        ...(ifMatch ? { IfMatch: ifMatch } : {}),
      }),
      abortSignal ? { abortSignal } : {},
    ),
  head: async (bucket: string, objectKey: string) =>
    objectClient(bucket, objectKey).send(
      new HeadObjectCommand({ Bucket: bucket, Key: objectKey }),
    ),
  put: async (
    bucket: string,
    objectKey: string,
    body: Uint8Array,
    mimeType: string,
    abortSignal?: AbortSignal,
  ) =>
    objectClient(bucket, objectKey).send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: body,
        ContentType: mimeType,
      }),
      abortSignal ? { abortSignal } : {},
    ),
  putStream: async (
    bucket: string,
    objectKey: string,
    body: Readable,
    sizeBytes: number,
    mimeType: string,
  ) =>
    objectClient(bucket, objectKey).send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: body,
        ContentLength: sizeBytes,
        ContentType: mimeType,
      }),
    ),
  readUrl: async (bucket: string, objectKey: string) =>
    getSignedUrl(
      objectClient(bucket, objectKey, true),
      new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
      { expiresIn: 300 },
    ),
  putUrl: async (
    bucket: string,
    objectKey: string,
    mimeType: string,
    internal = false,
    contentLength?: number,
    expiresIn = 900,
  ) =>
    getSignedUrl(
      objectClient(bucket, objectKey, !internal),
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        ContentType: mimeType,
        ...(contentLength === undefined
          ? {}
          : { ContentLength: contentLength }),
      }),
      { expiresIn },
    ),
  multipart: async (bucket: string, objectKey: string, mimeType: string) =>
    objectClient(bucket, objectKey).send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: objectKey,
        ContentType: mimeType,
      }),
    ),
  partUrl: async (
    bucket: string,
    objectKey: string,
    uploadId: string,
    partNumber: number,
    internal = false,
    contentLength?: number,
  ) =>
    getSignedUrl(
      objectClient(bucket, objectKey, !internal),
      new UploadPartCommand({
        Bucket: bucket,
        Key: objectKey,
        UploadId: uploadId,
        PartNumber: partNumber,
        ...(contentLength === undefined
          ? {}
          : { ContentLength: contentLength }),
      }),
      { expiresIn: 900 },
    ),
  complete: async (
    bucket: string,
    objectKey: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ) =>
    objectClient(bucket, objectKey).send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: objectKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    ),
  abort: async (
    bucket: string,
    objectKey: string,
    uploadId: string,
    signal?: AbortSignal,
  ) =>
    objectClient(bucket, objectKey).send(
      new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: objectKey,
        UploadId: uploadId,
      }),
      ...(signal ? [{ abortSignal: signal }] : []),
    ),
};
export class RateLimitError extends Error {
  constructor(public retryAfter: number) {
    super('请求过于频繁，请稍后重试');
  }
}
export async function rateLimit(name: string, max: number, seconds: number) {
  if (
    !Number.isSafeInteger(max) ||
    max < 1 ||
    max > 100000 ||
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 86400
  )
    throw new Error('Invalid rate budget');
  const result = (await redis.eval(
    "local n=redis.call('INCR',KEYS[1]);if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end;local t=redis.call('TTL',KEYS[1]);if t<0 then redis.call('EXPIRE',KEYS[1],ARGV[1]);t=tonumber(ARGV[1]) end;return {n,t}",
    1,
    key('rate:' + name),
    seconds,
  )) as [number, number];
  if (Number(result[0]) > max)
    throw new RateLimitError(Math.max(1, Number(result[1])));
  return true;
}
const connectRedis = createRedisConnector(redis);
export async function connectRuntime() {
  if (process.env.SERVICE_ROLE === 'payments') return;
  await connectRedis();
}
export async function closeRuntime() {
  const queue = resources.get('queue') as Queue | undefined;
  if (queue) await queue.close();
  (resources.get('redis') as Redis | undefined)?.disconnect();
  for (const name of ['s3', 'publicS3', 'mediaS3'])
    (resources.get(name) as S3Client | undefined)?.destroy();
  resources.clear();
}

export function validateRuntime(role: 'api' | 'worker' | 'payments') {
  const required: (keyof Environment)[] =
    role === 'payments'
      ? ['DATABASE_URL']
      : role === 'worker'
        ? [
            'DATABASE_URL',
            'REDIS_URL',
            'BULLMQ_PREFIX',
            'CACHE_NAMESPACE',
            'S3_ENDPOINT',
            'S3_REGION',
            'S3_ACCESS_KEY_ID',
            'S3_SECRET_ACCESS_KEY',
            'S3_BUCKET_ORIGINALS',
            'S3_BUCKET_MEDIA',
            'WORKER_UPLOAD_CLEANUP',
          ]
        : [
            'DATABASE_URL',
            'REDIS_URL',
            'CACHE_NAMESPACE',
            'BULLMQ_PREFIX',
            'ADMIN_USERNAME',
            'ADMIN_PASSWORD',
            'ADMIN_ORIGIN',
            'SESSION_SECRET',
            'S3_ENDPOINT',
            'S3_PUBLIC_ENDPOINT',
            'S3_REGION',
            'S3_ACCESS_KEY_ID',
            'S3_SECRET_ACCESS_KEY',
            'S3_BUCKET_ORIGINALS',
            'S3_BUCKET_MEDIA',
          ];
  for (const field of required) void env[field];
  if (
    role !== 'payments' &&
    env.S3_MEDIA_ENDPOINT &&
    (!process.env.S3_MEDIA_ACCESS_KEY_ID ||
      (!process.env.S3_MEDIA_SECRET_ACCESS_KEY &&
        !process.env.S3_MEDIA_SECRET_KEY_FILE))
  )
    throw new Error(
      'Separate media endpoint requires explicit media credentials',
    );
  if (role !== 'payments') validateMediaKeyring();
  if (role !== 'payments' && !process.env.MEDIA_KEYRING_FILE)
    throw new Error('Missing media keyring file');
  if (
    role === 'api' &&
    env.NODE_ENV === 'production' &&
    !process.env.GATEWAY_AUTH_SECRET_FILE
  )
    throw new Error('Missing gateway secret file');
}

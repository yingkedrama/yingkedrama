import { parseArgs } from 'node:util';
import { pool, query } from '@shortvideo/database';
import { uuid } from '@shortvideo/contracts';
import { env, storage } from '@shortvideo/runtime';
import {
  minDisplaySourceBytes,
  saveDisplayImage,
} from '../src/services/asset-images';

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean' },
    external: { type: 'boolean' },
    after: { type: 'string' },
  },
});
const after = values.after === undefined ? null : uuid.parse(values.after);
const localHosts = ['localhost', '127.0.0.1'];
if (
  values.apply &&
  !values.external &&
  (!localHosts.includes(new URL(env.DATABASE_URL).hostname) ||
    !localHosts.includes(new URL(env.S3_ENDPOINT).hostname))
)
  throw new Error(
    'Pass --external to apply against a managed database or storage.',
  );

try {
  const rows = await query<{
    id: string;
    bucket: string;
    objectKey: string;
    sizeBytes: string;
  }>(
    `SELECT id,bucket,object_key AS "objectKey",size_bytes::text AS "sizeBytes"
     FROM operation_assets WHERE status='ready' AND has_display_image IS NULL
       AND mime_type IN ('image/jpeg','image/png','image/webp')
       AND ($1::uuid IS NULL OR id>$1::uuid)
     ORDER BY id LIMIT 25`,
    [after],
  );
  const result = {
    selected: rows.length,
    optimized: 0,
    keptOriginal: 0,
    failed: [] as string[],
    nextCursor: rows.at(-1)?.id ?? null,
  };
  if (values.apply)
    for (const row of rows) {
      try {
        const size = Number(row.sizeBytes);
        let optimized = false;
        if (size > minDisplaySourceBytes && size <= 20 * 1024 * 1024) {
          const controller = new AbortController();
          const object = await storage.get(
            row.bucket,
            row.objectKey,
            undefined,
            AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          );
          if (!object.Body || object.ContentLength !== size) {
            controller.abort();
            throw new Error('Unexpected source image size.');
          }
          optimized = await saveDisplayImage(
            row.bucket,
            row.objectKey,
            await object.Body.transformToByteArray(),
          );
        }
        const updated = await query<{ id: string }>(
          `UPDATE operation_assets SET has_display_image=$3
           WHERE id=$1 AND object_key=$2 AND has_display_image IS NULL
             AND status='ready' RETURNING id`,
          [row.id, row.objectKey, optimized],
        );
        if (updated.length && optimized) result.optimized++;
        if (updated.length && !optimized) result.keptOriginal++;
      } catch {
        result.failed.push(row.id);
      }
    }
  console.log(JSON.stringify(result));
  if (result.failed.length) process.exitCode = 1;
} finally {
  await pool.end();
}

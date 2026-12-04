import { query } from '@shortvideo/database';
import { storage } from '@shortvideo/runtime';
import {
  minDisplaySourceBytes,
  saveCardImage,
  saveDisplayImage,
} from './asset-images';

export async function backfillAssetImages(
  after: string | null,
  apply: boolean,
  limit: 2 | 25,
) {
  const rows = await query<{
    id: string;
    bucket: string;
    objectKey: string;
    sizeBytes: string;
    hasDisplayImage: boolean | null;
    hasCardImage: boolean | null;
  }>(
    `SELECT id,bucket,object_key AS "objectKey",size_bytes::text AS "sizeBytes",
       has_display_image AS "hasDisplayImage",has_card_image AS "hasCardImage"
     FROM operation_assets a WHERE status='ready' AND (has_display_image IS NULL OR (has_card_image IS NULL
       AND EXISTS (SELECT 1 FROM dramas d WHERE d.cover_asset_id=a.id)))
       AND mime_type IN ('image/jpeg','image/png','image/webp')
       AND ($1::uuid IS NULL OR id>$1::uuid)
     ORDER BY id LIMIT $2`,
    [after, limit],
  );
  const result = {
    selected: rows.length,
    optimized: 0,
    cardsOptimized: 0,
    keptOriginal: 0,
    failed: [] as { id: string; stage: string; status?: number }[],
    nextCursor: rows.at(-1)?.id ?? null,
  };
  if (apply)
    for (const row of rows) {
      let stage = 'read';
      try {
        const size = Number(row.sizeBytes);
        let optimized = row.hasDisplayImage ?? false;
        let cardOptimized = row.hasCardImage ?? false;
        if (size > minDisplaySourceBytes && size <= 20 * 1024 * 1024) {
          const controller = new AbortController();
          const object = await storage.get(
            row.bucket,
            row.objectKey,
            undefined,
            AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          );
          if (!object.Body || object.ContentLength !== size) {
            controller.abort();
            throw new Error('Unexpected source image size.');
          }
          const bytes = await object.Body.transformToByteArray();
          stage = 'convert-or-store';
          if (row.hasDisplayImage === null)
            optimized = await saveDisplayImage(
              row.bucket,
              row.objectKey,
              bytes,
            );
          if (row.hasCardImage === null)
            cardOptimized = await saveCardImage(
              row.bucket,
              row.objectKey,
              bytes,
            );
        }
        stage = 'record';
        const updated = await query<{ id: string }>(
          `UPDATE operation_assets SET has_display_image=COALESCE(has_display_image,$3),
             has_card_image=COALESCE(has_card_image,$4)
           WHERE id=$1 AND object_key=$2 AND (has_display_image IS NULL OR has_card_image IS NULL)
             AND status='ready' RETURNING id`,
          [row.id, row.objectKey, optimized, cardOptimized],
        );
        if (updated.length && row.hasCardImage === null && cardOptimized)
          result.cardsOptimized++;
        if (updated.length && (optimized || cardOptimized)) result.optimized++;
        if (updated.length && !optimized) result.keptOriginal++;
      } catch (error) {
        const status = (
          error as { $metadata?: { httpStatusCode?: number } } | null
        )?.$metadata?.httpStatusCode;
        result.failed.push({
          id: row.id,
          stage,
          ...(typeof status === 'number' ? { status } : {}),
        });
      }
    }
  return result;
}

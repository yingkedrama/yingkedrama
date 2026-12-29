import sharp from 'sharp';
import { storage } from '@shortvideo/runtime';
import { budget, limitedBody } from '@shortvideo/runtime/security';
import { publishedDramaShare } from '../repositories/content';
import { cardImageKey, displayImageKey } from './asset-images';

export const readDramaShare = (id: string) =>
  budget('share:metadata', 4, () => publishedDramaShare(id));

type ShareCover = NonNullable<
  NonNullable<Awaited<ReturnType<typeof readDramaShare>>>['cover']
>;
const maxSourceBytes = 20 * 1024 * 1024;

export async function readDramaShareCover(cover: ShareCover) {
  const key = cover.hasCardImage
    ? cardImageKey(cover.objectKey)
    : cover.hasDisplayImage
      ? displayImageKey(cover.objectKey)
      : cover.objectKey;
  return budget('share:cover', 2, async () => {
    const image = await storage
      .get(cover.bucket, key, undefined, AbortSignal.timeout(5000))
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'NoSuchKey') return null;
        throw error;
      });
    if (!image?.Body) return null;
    const body = image.Body.transformToWebStream();
    if ((image.ContentLength ?? 0) > maxSourceBytes) {
      await body.cancel();
      return null;
    }
    const bytes = await limitedBody(
      { headers: new Headers(), body },
      maxSourceBytes,
      5000,
    );
    return sharp(bytes, { limitInputPixels: 40_000_000 })
      .autoOrient()
      .resize(600, 800, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 85 })
      .timeout({ seconds: 3 })
      .toBuffer();
  });
}

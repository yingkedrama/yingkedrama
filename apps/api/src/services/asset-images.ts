import sharp from 'sharp';
import { storage } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';

export const displayImageMimeType = 'image/webp';
export const minDisplaySourceBytes = 64 * 1024;
export const displayImageKey = (objectKey: string) =>
  `${objectKey}-display-v1.webp`;

export const cardImageKey = (objectKey: string) => `${objectKey}-card-v1.webp`;

async function saveResizedImage(
  bucket: string,
  objectKey: string,
  bytes: Uint8Array,
  variant: 'display' | 'card',
): Promise<boolean> {
  if (bytes.byteLength <= minDisplaySourceBytes) return false;

  return budget('asset:display-image', 2, async () => {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) > 1) return false;
    // libvips can read APNG as a still. Keep PNGs containing its animation marker.
    if (
      metadata.format === 'png' &&
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
        'acTL',
        8,
        'ascii',
      )
    )
      return false;

    const display = await image
      .autoOrient()
      .resize({
        width: variant === 'card' ? 480 : 960,
        height: variant === 'card' ? 640 : 1280,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .timeout({ seconds: 5 })
      .toBuffer();
    if (display.byteLength >= bytes.byteLength * 0.9) return false;

    await storage.put(
      bucket,
      variant === 'card' ? cardImageKey(objectKey) : displayImageKey(objectKey),
      display,
      displayImageMimeType,
      AbortSignal.timeout(5000),
    );
    return true;
  });
}

export const saveDisplayImage = (
  bucket: string,
  objectKey: string,
  bytes: Uint8Array,
) => saveResizedImage(bucket, objectKey, bytes, 'display');
export const saveCardImage = (
  bucket: string,
  objectKey: string,
  bytes: Uint8Array,
) => saveResizedImage(bucket, objectKey, bytes, 'card');

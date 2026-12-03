import sharp from 'sharp';
import { storage } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';

export const displayImageMimeType = 'image/webp';
export const minDisplaySourceBytes = 64 * 1024;
export const displayImageKey = (objectKey: string) =>
  `${objectKey}-display-v1.webp`;

export async function saveDisplayImage(
  bucket: string,
  objectKey: string,
  bytes: Uint8Array,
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
        width: 960,
        height: 1280,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .timeout({ seconds: 5 })
      .toBuffer();
    if (display.byteLength >= bytes.byteLength * 0.9) return false;

    await storage.put(
      bucket,
      displayImageKey(objectKey),
      display,
      displayImageMimeType,
      AbortSignal.timeout(5000),
    );
    return true;
  });
}

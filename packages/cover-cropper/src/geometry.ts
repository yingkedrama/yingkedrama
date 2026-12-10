export type Crop = { x: number; y: number; zoom: number };
export const centerCrop = (): Crop => ({ x: 0.5, y: 0.5, zoom: 1 });
export const clamp = (n: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, n));
export function cropRect(
  width: number,
  height: number,
  ratio: number,
  crop: Crop,
) {
  if (
    ![width, height, ratio, crop.x, crop.y, crop.zoom].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    ratio <= 0
  )
    throw new Error('图片尺寸无效');
  const w = Math.min(width, height * ratio) / clamp(crop.zoom, 1, 3);
  const h = w / ratio;
  return {
    x: (width - w) * clamp(crop.x),
    y: (height - h) * clamp(crop.y),
    width: w,
    height: h,
  };
}
export function panCrop(
  crop: Crop,
  sourceWidth: number,
  sourceHeight: number,
  ratio: number,
  dx: number,
  dy: number,
  viewWidth: number,
): Crop {
  const rect = cropRect(sourceWidth, sourceHeight, ratio, crop);
  const scale = rect.width / viewWidth;
  return {
    ...crop,
    x:
      sourceWidth > rect.width
        ? clamp(crop.x - (dx * scale) / (sourceWidth - rect.width))
        : crop.x,
    y:
      sourceHeight > rect.height
        ? clamp(crop.y - (dy * scale) / (sourceHeight - rect.height))
        : crop.y,
  };
}

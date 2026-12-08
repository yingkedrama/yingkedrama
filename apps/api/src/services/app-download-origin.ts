import { ApiError } from '../errors';

// An APK delivery experiment must never change the video/media origin.
export function appDownloadOrigin(fallback: string): string {
  const value = process.env.APP_DOWNLOAD_PUBLIC_BASE_URL;
  if (!value) return fallback;
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    throw new ApiError(503, 'UPDATE_NOT_CONFIGURED', '应用下载入口配置无效');
  }
  if (origin.protocol !== 'https:' || origin.origin !== value)
    throw new ApiError(503, 'UPDATE_NOT_CONFIGURED', '应用下载入口配置无效');
  return origin.origin;
}

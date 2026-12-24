import sharp from 'sharp';
import { maxAvatarBytes } from '@shortvideo/contracts';
import { rateLimit } from '@shortvideo/runtime';
import { budget } from '@shortvideo/runtime/security';
import { ApiError, requireRow } from '../errors';
import { avatarImage, updateAvatar } from '../repositories/identity';
import type { Identity } from './identity';

const invalidImage = () =>
  new ApiError(400, 'INVALID_AVATAR', '请选择有效的静态 JPG、PNG 或 WebP 图片');

export async function normalizeAvatar(request: Request, background = false) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;'))
    throw invalidImage();
  const form = await request.formData().catch(() => {
    throw invalidImage();
  });
  const file = form.get(background ? 'background' : 'avatar');
  let fields = 0;
  form.forEach(() => {
    fields++;
  });
  if (!(file instanceof File) || file.size === 0 || fields !== 1)
    throw invalidImage();
  if (file.size > maxAvatarBytes)
    throw new ApiError(
      413,
      'AVATAR_TOO_LARGE',
      background ? '背景图最大 3 MB' : '头像图片最大 3 MB',
    );

  try {
    const image = sharp(await file.arrayBuffer(), {
      limitInputPixels: 25_000_000,
    });
    const { format, pages } = await image.metadata();
    if (
      (format !== 'jpeg' && format !== 'png' && format !== 'webp') ||
      (pages ?? 1) > 1
    )
      throw invalidImage();
    const normalized = await image
      .autoOrient()
      .resize(background ? 1179 : 256, background ? 909 : 256, { fit: 'cover' })
      .webp({ quality: 82 })
      .toBuffer();
    if (normalized.length > (background ? 1048576 : 131072))
      throw invalidImage();
    return normalized;
  } catch {
    throw invalidImage();
  }
}

export async function replaceAvatar(
  actor: Identity,
  request: Request,
  creatorWeb = false,
) {
  await rateLimit('avatar:write:' + actor.userId, 10, 600);
  const normalized = await budget('avatar:encode', 2, () =>
    normalizeAvatar(request),
  );
  const updated = await updateAvatar(
    actor.userId,
    actor.sessionId,
    normalized,
    creatorWeb,
  );
  if (!updated)
    throw creatorWeb
      ? new ApiError(403, 'CREATOR_REQUIRED', '此账号尚未开通创作者身份')
      : new ApiError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
  return updated;
}

export function readAvatar(id: string) {
  return budget('avatar:read', 4, async () =>
    requireRow(await avatarImage(id), '头像不存在'),
  );
}

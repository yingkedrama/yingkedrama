import type { CreatorCoverSlot } from '@shortvideo/contracts';

export const previewUrl = (dramaId: string, slot: CreatorCoverSlot) =>
  '/api/creator/studio/dramas/' +
  encodeURIComponent(dramaId) +
  '/covers/' +
  slot;

export class PortalError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : '服务暂不可用，请稍后重试';

export async function request<T>(
  path: string,
  body?: object | FormData,
  signal?: AbortSignal,
  write?: { method?: 'POST' | 'PATCH'; key?: string },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/creator/' + path, {
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      ...(body
        ? {
            method: write?.method ?? 'POST',
            headers: {
              ...(body instanceof FormData
                ? {}
                : { 'Content-Type': 'application/json' }),
              ...(write?.key ? { 'Idempotency-Key': write.key } : {}),
            },
            body: body instanceof FormData ? body : JSON.stringify(body),
          }
        : {}),
    });
  } catch {
    throw new PortalError('连接暂不可用，请稍后重试', 503);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new PortalError(
      data?.error?.message ?? '请求失败，请重试',
      response.status,
      data?.error?.code,
      Number(response.headers.get('retry-after')) || undefined,
    );
  return data as T;
}

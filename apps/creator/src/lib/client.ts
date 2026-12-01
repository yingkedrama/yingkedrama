export class PortalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : '服务暂不可用，请稍后重试';

export async function request<T>(
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/creator/' + path, {
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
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
    );
  return data as T;
}

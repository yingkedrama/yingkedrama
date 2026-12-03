'use client';
import { useEffect, useState, useCallback } from 'react';
import type {
  Session,
  ApiErrorBody,
  UploadTicket,
} from '@shortvideo/contracts';

let csrfToken = '';
export const setSession = (s: Session) => {
  csrfToken = s.csrfToken;
};
export class RequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    key?: string;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  if (options.key) headers['idempotency-key'] = options.key;
  const response = await fetch('/api/admin' + path, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const result = (await response.json()) as ApiErrorBody;
    if (
      response.status === 401 &&
      path !== '/auth/login' &&
      path !== '/session'
    )
      window.dispatchEvent(new Event('session-expired'));
    throw new RequestError(
      response.status,
      result.error.code,
      result.error.message,
    );
  }
  return response.json() as Promise<T>;
}
export function useResource<T>(path: string | null, refreshMs = 0) {
  const [resource, setResource] = useState<{
    path: string | null;
    data: T | null;
    error: string;
    loading: boolean;
  }>({ path, data: null, error: '', loading: !!path });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!path) {
      setResource({ path, data: null, error: '', loading: false });
      return;
    }
    const controller = new AbortController();
    setResource((previous) => ({
      path,
      data: previous.path === path ? previous.data : null,
      error: '',
      // Keep an existing view mounted during polling, especially its video.
      loading: previous.path !== path || previous.data === null,
    }));
    api<T>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setResource({ path, data, error: '', loading: false });
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setResource((previous) => ({
            ...previous,
            error: e instanceof Error ? e.message : '加载失败',
            loading: false,
          }));
      });
    return () => controller.abort();
  }, [path, version]);
  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs, reload]);
  const current =
    resource.path === path
      ? resource
      : { data: null, error: '', loading: !!path };
  return {
    data: current.data,
    error: current.error,
    loading: current.loading,
    reload,
  };
}
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : '操作失败，请重试';
export const dateText = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(value))
    : '—';
export const duration = (ms: number | null) =>
  ms
    ? `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
    : '—';
export function uploadFile(
  file: File,
  kind: 'image' | 'video',
  onProgress: (n: number) => void,
  episodeId?: string,
): Promise<string> {
  return createFileUpload(file, kind, episodeId)(onProgress);
}
export function createFileUpload(
  file: File,
  kind: 'image' | 'video',
  episodeId?: string,
) {
  let complete: (() => Promise<{ assetId: string }>) | undefined;
  return async (onProgress: (n: number) => void) => {
    complete ??= await transferFile(file, kind, onProgress, episodeId);
    onProgress(95);
    try {
      const { assetId } = await complete();
      onProgress(100);
      return assetId;
    } catch (error) {
      if (
        error instanceof RequestError &&
        error.status < 500 &&
        error.status !== 429
      )
        complete = undefined;
      throw error;
    }
  };
}
async function transferFile(
  file: File,
  kind: 'image' | 'video',
  onProgress: (n: number) => void,
  episodeId?: string,
) {
  if (!file.size) throw new Error('文件为空，请重新选择。');
  const mimeType =
    kind === 'video'
      ? /\.mov$/i.test(file.name)
        ? 'video/quicktime'
        : /\.mp4$/i.test(file.name)
          ? 'video/mp4'
          : file.type || 'video/mp4'
      : file.type || 'image/jpeg';
  const ticket = await api<UploadTicket>('/uploads', {
    method: 'POST',
    key: crypto.randomUUID(),
    body: {
      kind,
      name: file.name,
      mimeType,
      sizeBytes: file.size,
      ...(episodeId ? { episodeId } : {}),
    },
  });
  const send = (url: string, blob: Blob, progress: (n: number) => void) =>
    new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      if (kind === 'image') xhr.setRequestHeader('Content-Type', file.type);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) progress(e.loaded / e.total);
      };
      xhr.timeout = 300000;
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300)
          resolve(xhr.getResponseHeader('etag') ?? '');
        else reject(new Error('文件上传失败，请重试'));
      };
      xhr.onerror = () =>
        reject(new Error('文件传输中断，请检查网络和存储 CORS 配置'));
      xhr.ontimeout = () => reject(new Error('上传超时，请重试'));
      xhr.send(blob);
    });
  const parts: { partNumber: number; etag: string }[] = [];
  if (ticket.method === 'PUT' && ticket.url)
    await send(ticket.url, file, (n) => onProgress(Math.round(n * 95)));
  else
    for (let i = 0; i < ticket.partCount; i++) {
      const { url } = await api<{ url: string }>(
        `/uploads/${ticket.id}/parts/${i + 1}`,
      );
      const etag = await send(
        url,
        file.slice(
          i * ticket.chunkBytes,
          Math.min(file.size, (i + 1) * ticket.chunkBytes),
        ),
        (n) => onProgress(Math.round(((i + n) / ticket.partCount) * 95)),
      );
      if (!etag) throw new Error('存储未返回 ETag，请检查 CORS ExposeHeaders');
      parts.push({ partNumber: i + 1, etag });
    }
  const key = crypto.randomUUID();
  return () =>
    api<{ assetId: string }>(`/uploads/${ticket.id}/complete`, {
      method: 'POST',
      key,
      body: { parts },
    });
}

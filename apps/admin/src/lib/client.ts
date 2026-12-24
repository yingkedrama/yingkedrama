'use client';
import { useEffect, useState, useCallback } from 'react';
import {
  blobMultipartQuery,
  hashUploadPart,
  maxUploadPartBatch,
  videoFilename,
  wholeFileRetryDelay,
} from '@shortvideo/contracts';
import { createBlobMultipartTransfer } from '@shortvideo/contracts/blob-multipart-upload';
import type {
  Session,
  ApiErrorBody,
  BlobMultipartGrant,
  UploadTicket,
  UploadPartUrl,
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
    public retryAfter = 0,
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
      Number(response.headers.get('Retry-After')),
    );
  }
  return response.json() as Promise<T>;
}
export function useResource<T>(
  path: string | null,
  refreshMs = 0,
  postBody?: object,
) {
  const [resource, setResource] = useState<{
    path: string | null;
    postBody: object | undefined;
    data: T | null;
    error: string;
    loading: boolean;
  }>({ path, postBody, data: null, error: '', loading: !!path });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!path) {
      setResource({ path, postBody, data: null, error: '', loading: false });
      return;
    }
    const controller = new AbortController();
    setResource((previous) => {
      const sameRequest =
        previous.path === path && previous.postBody === postBody;
      return {
        path,
        postBody,
        data: sameRequest ? previous.data : null,
        error: '',
        // Keep an existing view mounted during polling, especially its video.
        loading: !sameRequest || previous.data === null,
      };
    });
    api<T>(path, {
      signal: controller.signal,
      ...(postBody ? { method: 'POST', body: postBody } : {}),
    })
      .then((data) => {
        if (!controller.signal.aborted)
          setResource({ path, postBody, data, error: '', loading: false });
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
  }, [path, postBody, version]);
  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs, reload]);
  const current =
    resource.path === path && resource.postBody === postBody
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
  episodeRowVersion?: string,
) {
  let ticket: UploadTicket | undefined;
  let createKey = crypto.randomUUID();
  let completeKey = crypto.randomUUID();
  let fileUploaded = false;
  let wholeFileAttempted = false;
  let inFlight: Promise<string> | undefined;
  let assetId: string | undefined;
  const parts = new Map<number, string>();
  let directFailed = false;
  let blobTransfer: ReturnType<typeof createBlobMultipartTransfer> | undefined;

  async function upload(onProgress: (n: number) => void, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!file.size) throw new Error('文件为空，请重新选择。');
    const mimeType =
      kind === 'video'
        ? (videoFilename(file.name)?.mimeType ?? (file.type || 'video/mp4'))
        : file.type || 'image/jpeg';
    const getTicket = () =>
      api<UploadTicket>(
        kind === 'video'
          ? '/uploads?fileGrant=1&' + blobMultipartQuery
          : '/uploads',
        {
          method: 'POST',
          key: createKey,
          ...(signal ? { signal } : {}),
          body: {
            kind,
            name: file.name,
            mimeType,
            sizeBytes: file.size,
            ...(episodeId ? { episodeId } : {}),
          },
        },
      );
    let current = (ticket ??= await getTicket());
    const submit = () =>
      api<{ assetId: string }>(`/uploads/${current.id}/complete`, {
        method: 'POST',
        key: completeKey,
        ...(signal ? { signal } : {}),
        body: {
          episodeRowVersion,
          parts: [...parts]
            .sort(([a], [b]) => a - b)
            .map(([partNumber, checksum]) =>
              current.partChecksum === 'sha256'
                ? { partNumber, sha256: checksum }
                : { partNumber, etag: checksum },
            ),
        },
      });
    if (current.directFile && wholeFileAttempted && !fileUploaded) {
      try {
        assetId = (await submit()).assetId;
        onProgress(100);
        return assetId;
      } catch (error) {
        if (
          !(error instanceof RequestError) ||
          error.code !== 'INCOMPLETE_UPLOAD'
        )
          throw error;
        current = ticket = await getTicket();
      }
    }
    if (current.blobMultipart) {
      blobTransfer ??= createBlobMultipartTransfer(
        file,
        current.chunkBytes,
        current.blobMultipart,
      );
      await blobTransfer(
        () =>
          api<BlobMultipartGrant>(`/uploads/${current.id}/renew`, {
            method: 'POST',
            ...(signal ? { signal } : {}),
          }),
        onProgress,
        signal,
      );
    } else if (current.method === 'PUT') {
      if (!fileUploaded && current.url) {
        wholeFileAttempted = !!current.directFile;
        await sendUpload(
          current.url,
          file,
          mimeType,
          (bytes) =>
            onProgress(Math.min(94, Math.round((bytes / file.size) * 95))),
          false,
          !current.directFile,
          current.directFile,
          signal,
        );
        fileUploaded = true;
      }
    } else {
      await uploadParts(
        file,
        current,
        parts,
        onProgress,
        async () => {
          ticket = await getTicket();
          return ticket;
        },
        directFailed,
        () => {
          directFailed = true;
        },
      );
    }
    onProgress(95);
    const result = await submit();
    assetId = result.assetId;
    onProgress(100);
    return assetId;
  }

  async function uploadWithRecovery(
    onProgress: (n: number) => void,
    signal?: AbortSignal,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await upload(onProgress, signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (!ticket?.directFile) throw error;
        const seconds =
          error instanceof UploadTransferError || error instanceof RequestError
            ? wholeFileRetryDelay(attempt, error.status, error.retryAfter)
            : error instanceof TypeError
              ? wholeFileRetryDelay(attempt, 0)
              : undefined;
        if (seconds === undefined) throw error;
        await new Promise<void>((resolve) =>
          setTimeout(resolve, seconds * 1000),
        );
        // Re-enter with the same session and idempotency keys. A lost PUT
        // response is reconciled by the server before another full-file PUT.
      }
    }
  }

  return (onProgress: (n: number) => void, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (assetId) {
      onProgress(100);
      return Promise.resolve(assetId);
    }
    return (inFlight ??= uploadWithRecovery(onProgress, signal)
      .catch((error: unknown) => {
        if (
          (kind === 'image' || ticket?.fileGrant) &&
          error instanceof UploadTransferError &&
          [401, 403].includes(error.status)
        )
          ticket = undefined;
        if (
          error instanceof RequestError &&
          [
            'UPLOAD_EXPIRED',
            'UPLOAD_RESTART_REQUIRED',
            'SOURCE_CHANGED',
            'INCOMPLETE_UPLOAD',
          ].includes(error.code) &&
          (error.code !== 'INCOMPLETE_UPLOAD' || !blobTransfer)
        ) {
          ticket = undefined;
          createKey = crypto.randomUUID();
          completeKey = crypto.randomUUID();
          parts.clear();
          fileUploaded = false;
          wholeFileAttempted = false;
          directFailed = false;
          blobTransfer = undefined;
        }
        throw error;
      })
      .finally(() => {
        inFlight = undefined;
      }));
  };
}

async function uploadParts(
  file: File,
  ticket: UploadTicket,
  complete: Map<number, string>,
  onProgress: (n: number) => void,
  refreshTicket: () => Promise<UploadTicket>,
  directFailed: boolean,
  onDirectFailure: () => void,
) {
  const sizeOf = (part: number) =>
    Math.min(ticket.chunkBytes, file.size - (part - 1) * ticket.chunkBytes);
  let confirmed = [...complete.keys()].reduce(
    (sum, part) => sum + sizeOf(part),
    0,
  );
  const active = new Map<number, number>();
  const report = () => {
    const sent = [...active.values()].reduce(
      (sum, bytes) => sum + bytes,
      confirmed,
    );
    onProgress(Math.min(94, Math.round((sent / file.size) * 95)));
  };
  const pending = Array.from(
    { length: ticket.partCount },
    (_, i) => i + 1,
  ).filter((part) => !complete.has(part));
  report();
  let current = ticket;
  const directOnly = ticket.partChecksum === 'sha256';
  let useDirect = directOnly || (!!ticket.directParts && !directFailed);
  for (let i = 0; i < pending.length; i += maxUploadPartBatch) {
    const partNumbers = pending.slice(i, i + maxUploadPartBatch);
    if (current.fileGrant && current.fileGrant.expiresAt - Date.now() < 60000)
      current = await refreshTicket();
    const grant = current.fileGrant;
    const path = `/uploads/${ticket.id}/parts`;
    const urls =
      !useDirect && !grant && current.batchParts
        ? new Map(
            (
              await api<{ parts: UploadPartUrl[] }>(path, {
                method: 'POST',
                body: { partNumbers },
              })
            ).parts.map(({ partNumber, url }) => [partNumber, url]),
          )
        : null;

    let halted = false;
    const worker = async () => {
      while (!halted) {
        const part = partNumbers.shift();
        if (part === undefined) return;
        try {
          const start = (part - 1) * ticket.chunkBytes;
          const blob = file.slice(start, start + sizeOf(part));
          const sha256 =
            ticket.partChecksum === 'sha256' ? await hashUploadPart(blob) : '';
          const progress = (bytes: number) => {
            active.set(part, bytes);
            report();
          };
          const partPath = `${path}/${part}`;
          const fallback = async () => {
            const url = grant
              ? grant.url + '&part=' + part
              : (urls?.get(part) ?? (await api<{ url: string }>(partPath)).url);
            return sendUpload(url, blob, undefined, progress);
          };
          let checksum = '';
          if (useDirect) {
            const attempts = directOnly ? 3 : 2;
            for (let attempt = 0; attempt < attempts && useDirect; attempt++) {
              try {
                const { url } = await api<{ url: string }>(
                  partPath + '?direct=1',
                );
                const etag = await sendUpload(
                  url,
                  blob,
                  'application/octet-stream',
                  progress,
                  true,
                  !sha256,
                );
                checksum = sha256 || etag;
                if (checksum) break;
              } catch (error) {
                if (error instanceof UploadTransferError) {
                  if ([401, 403].includes(error.status) && !directOnly) break;
                  if ([400, 413].includes(error.status)) throw error;
                } else if (
                  !directOnly ||
                  (error instanceof RequestError &&
                    error.status < 500 &&
                    error.status !== 429)
                ) {
                  throw error;
                }
                if (directOnly && attempt === attempts - 1) throw error;
                if (attempt < attempts - 1 && useDirect)
                  await new Promise<void>((resolve) =>
                    setTimeout(resolve, (attempt + 1) * 1000),
                  );
              }
            }
            if (!checksum) {
              useDirect = false;
              onDirectFailure();
            }
          }
          if (!checksum) {
            const etag = await fallback();
            checksum = sha256 || etag;
          }
          if (!checksum) throw new Error('存储未返回 ETag，请联系管理员');
          complete.set(part, checksum);
          confirmed += blob.size;
        } catch (error) {
          halted = true;
          throw error;
        } finally {
          active.delete(part);
          report();
        }
      }
    };
    const outcomes = await Promise.allSettled([worker(), worker(), worker()]);
    const failure = outcomes.find((outcome) => outcome.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

async function sendUpload(
  url: string,
  blob: Blob,
  contentType: string | undefined,
  onProgress: (bytes: number) => void,
  direct = false,
  readEtag = true,
  wholeFile = false,
  signal?: AbortSignal,
) {
  async function send() {
    signal?.throwIfAborted();
    onProgress(0);
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      if (contentType) xhr.setRequestHeader('Content-Type', contentType);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded);
      };
      xhr.timeout = wholeFile ? 60 * 60_000 : direct ? 120000 : 300000;
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(readEtag ? (xhr.getResponseHeader('etag') ?? '') : '');
          return;
        }
        const text =
          xhr.status === 413
            ? '上传入口拒绝了文件大小，请联系管理员'
            : xhr.status === 429
              ? '上传频率达到上限，请稍后继续'
              : xhr.status === 401 || xhr.status === 403
                ? '上传凭证无效或已过期，请重试'
                : '文件上传失败，请重试';
        reject(
          new UploadTransferError(
            xhr.status,
            text,
            Number(xhr.getResponseHeader('Retry-After')),
          ),
        );
      };
      xhr.onerror = () =>
        reject(new UploadTransferError(0, '网络中断，请重试上传'));
      xhr.ontimeout = () =>
        reject(new UploadTransferError(408, '上传超时，请重试'));
      const abort = () => xhr.abort();
      xhr.onabort = () =>
        reject(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      xhr.onloadend = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      xhr.send(blob);
    });
  }
  if (direct || wholeFile) return send();
  try {
    return await send();
  } catch (error) {
    if (
      !(error instanceof UploadTransferError) ||
      (error.status < 500 && ![0, 408, 429].includes(error.status))
    )
      throw error;
    const seconds = error.status === 429 ? error.retryAfter || 60 : 1;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, 1000 * Math.min(60, seconds) + 500),
    );
    return send();
  }
}

class UploadTransferError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfter = 0,
  ) {
    super(message);
  }
}

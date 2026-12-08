import type { BlobMultipartGrant, UploadTicket } from '@shortvideo/contracts';
import {
  blobMultipartQuery,
  hashUploadPart,
  maxCreatorVideoBytes,
  videoFilename,
  wholeFileRetryDelay,
} from '@shortvideo/contracts';
import { createBlobMultipartTransfer } from '@shortvideo/contracts/blob-multipart-upload';
import { PortalError, request } from './client';

const types = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function send(
  url: string,
  blob: Blob,
  mime: string,
  progress: (value: number) => void,
  signal: AbortSignal,
  direct = false,
  readEtag = true,
  wholeFile = false,
) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.timeout = wholeFile ? 60 * 60_000 : direct ? 120000 : 300000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300)
        resolve(readEtag ? (xhr.getResponseHeader('etag') ?? '') : '');
      else if (xhr.status === 429)
        reject(
          new PortalError(
            '上传过于频繁，请稍后重试',
            429,
            undefined,
            Number(xhr.getResponseHeader('Retry-After')) || undefined,
          ),
        );
      else reject(new PortalError('文件传输失败，请重试', xhr.status));
    };
    xhr.onerror = () => reject(new PortalError('连接上传服务失败，请重试', 0));
    xhr.ontimeout = () => reject(new PortalError('文件传输超时，请重试', 408));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(blob);
  });
}

async function retryRateLimit<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  onWait?: (seconds: number) => void,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof PortalError) || error.status !== 429) throw error;
    signal.throwIfAborted();
    const seconds = Math.max(1, Math.min(60, error.retryAfter ?? 60));
    onWait?.(seconds);
    await wait(seconds * 1000 + 250, signal);
    onWait?.(0);
    return work();
  }
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function validateUploadFile(file: File, kind: 'video' | 'image') {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const mime =
    kind === 'video'
      ? videoFilename(file.name)?.mimeType
      : types[ext as keyof typeof types];
  if (!mime)
    throw new Error(
      kind === 'video'
        ? '请选择 MP4 或 MOV 视频'
        : '请选择 JPG、PNG 或 WebP 图片',
    );
  if (
    !file.size ||
    file.size > (kind === 'video' ? maxCreatorVideoBytes : 20 * 1024 ** 2)
  )
    throw new Error(
      kind === 'video'
        ? '请选择非空且不超过 900 MB 的视频'
        : '图片大小必须在 0 到 20 MiB 之间',
    );
  if (file.name.length > 200) throw new Error('文件名最长 200 个字符');

  return mime;
}

type UploadProgressHandler = (value: number, restarting: boolean) => void;

export function prepareUpload(
  dramaPath: string,
  file: File,
  episodeId?: string,
  episodeRowVersion?: string,
) {
  const kind = episodeId ? 'video' : 'image';
  const mime = validateUploadFile(file, kind);
  const base = dramaPath + '/uploads';
  let key = crypto.randomUUID();
  let completionKey = crypto.randomUUID();
  const input = {
    kind,
    name: file.name,
    mimeType: mime,
    sizeBytes: file.size,
    ...(episodeId ? { episodeId } : {}),
  };
  let ticket: UploadTicket | undefined;
  let transferredFile = false;
  let wholeFileAttempted = false;
  let useDirect = false;
  let restarting = false;
  let blobTransfer: ReturnType<typeof createBlobMultipartTransfer> | undefined;
  const parts: (
    | { partNumber: number; etag: string }
    | { partNumber: number; sha256: string }
  )[] = [];

  async function upload(
    progress: UploadProgressHandler,
    signal: AbortSignal,
    onWait?: (seconds: number) => void,
  ) {
    const withRetry = <T>(work: () => Promise<T>) =>
      ticket?.directFile ? work() : retryRateLimit(work, signal, onWait);
    const getTicket = () =>
      withRetry(async () => {
        const next = await request<UploadTicket>(
          base + (kind === 'video' ? '?' + blobMultipartQuery : ''),
          input,
          signal,
          { key },
        );
        if (!next?.id)
          throw new PortalError('暂时无法确认上传凭证，请重试', 503);
        return next;
      });
    if (
      !ticket ||
      (ticket.method === 'PUT' && !ticket.directFile && !transferredFile)
    ) {
      ticket = await getTicket();
      useDirect = ticket.partChecksum === 'sha256' || !!ticket.directParts;
    }
    const path = base + '/' + ticket.id;
    const submit = async () => {
      progress(95, false);
      const result = await withRetry(() =>
        request<{ assetId: string }>(
          path + '/complete',
          { parts, episodeRowVersion },
          signal,
          {
            key: completionKey,
          },
        ),
      );
      if (!result?.assetId)
        throw new PortalError('暂时无法确认上传结果，请重试', 503);
      progress(100, false);
      return result.assetId;
    };
    if (ticket.directFile && wholeFileAttempted && !transferredFile) {
      try {
        return await submit();
      } catch (error) {
        if (
          !(error instanceof PortalError) ||
          error.code !== 'INCOMPLETE_UPLOAD'
        )
          throw error;
        ticket = await getTicket();
        restarting = true;
      }
    }
    if (ticket.method === 'PUT' && !transferredFile) {
      if (ticket.url) {
        wholeFileAttempted = !!ticket.directFile;
        if (wholeFileAttempted) progress(0, restarting);
        await send(
          ticket.url,
          file,
          mime,
          (fraction) =>
            progress(Math.min(94, Math.round(fraction * 94)), restarting),
          signal,
          false,
          !ticket.directFile,
          ticket.directFile,
        );
      } else if (!ticket.directFile) {
        throw new Error('封面上传地址不可用，请重新选择文件');
      }
      transferredFile = true;
    }
    if (ticket.blobMultipart) {
      blobTransfer ??= createBlobMultipartTransfer(
        file,
        ticket.chunkBytes,
        ticket.blobMultipart,
      );
      await blobTransfer(
        () =>
          withRetry(() =>
            request<BlobMultipartGrant>(path + '/renew', {}, signal, {
              key: crypto.randomUUID(),
            }),
          ),
        (value) => progress(value, false),
        signal,
      );
    } else if (ticket.method === 'MULTIPART') {
      const { chunkBytes, partCount } = ticket;
      for (let i = parts.length; i < partCount; i++) {
        const partNumber = i + 1;
        const partPath = path + '/parts/' + partNumber;
        const blob = file.slice(i * chunkBytes, partNumber * chunkBytes);
        const sha256 =
          ticket.partChecksum === 'sha256' ? await hashUploadPart(blob) : '';
        const sendPart = async (direct: boolean) => {
          const { url } = await request<{ url: string }>(
            partPath + (direct ? '?direct=1' : ''),
            undefined,
            signal,
          );
          const etag = await send(
            url,
            blob,
            'application/octet-stream',
            (fraction) =>
              progress(
                Math.min(94, Math.round(((i + fraction) / partCount) * 94)),
                false,
              ),
            signal,
            direct,
            !sha256,
          );
          return sha256 || etag;
        };
        let checksum = '';
        if (useDirect) {
          const attempts = sha256 ? 3 : 2;
          for (let attempt = 0; attempt < attempts; attempt++) {
            try {
              checksum = await withRetry(() => sendPart(true));
              if (checksum) break;
            } catch (error) {
              signal.throwIfAborted();
              if (sha256 && attempt === attempts - 1) throw error;
              if (
                error instanceof PortalError &&
                [401, 404, 413].includes(error.status)
              ) {
                if (sha256) throw error;
                break;
              }
              if (
                !sha256 &&
                error instanceof PortalError &&
                error.status === 403
              )
                break;
              if (attempt < attempts - 1)
                await wait((attempt + 1) * 1000, signal);
            }
          }
          if (!checksum) useDirect = false;
        }
        checksum ||= await withRetry(() => sendPart(false));
        if (!checksum) throw new Error('存储未返回视频分片校验值，请重试');
        parts.push(
          sha256
            ? { partNumber, sha256: checksum }
            : { partNumber, etag: checksum },
        );
      }
    }
    return submit();
  }

  return async (
    progress: UploadProgressHandler,
    signal: AbortSignal,
    onWait?: (seconds: number) => void,
  ) => {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await upload(progress, signal, onWait);
      } catch (error) {
        signal.throwIfAborted();
        if (!ticket?.directFile || !(error instanceof PortalError)) throw error;
        if (
          error.code === 'UPLOAD_EXPIRED' ||
          error.code === 'UPLOAD_RESTART_REQUIRED'
        ) {
          ticket = undefined;
          key = crypto.randomUUID();
          completionKey = crypto.randomUUID();
          transferredFile = false;
          wholeFileAttempted = false;
          restarting = true;
          throw error;
        }
        const seconds = wholeFileRetryDelay(
          attempt,
          transferredFile && error.code === 'INCOMPLETE_UPLOAD'
            ? 503
            : error.status,
          error.retryAfter,
        );
        if (seconds === undefined) throw error;
        const rateLimited = error.status === 429;
        if (rateLimited) onWait?.(seconds);
        await wait(seconds * 1000, signal);
        if (rateLimited) onWait?.(0);
      }
    }
  };
}

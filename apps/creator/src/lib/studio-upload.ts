import type { UploadTicket } from '@shortvideo/contracts';
import { request } from './client';

const types = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};

function send(
  url: string,
  blob: Blob,
  mime: string,
  progress: (value: number) => void,
  signal: AbortSignal,
) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.timeout = 300000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300)
        resolve(xhr.getResponseHeader('etag') ?? '');
      else reject(new Error('文件传输失败，请重试'));
    };
    xhr.onerror = () => reject(new Error('连接上传服务失败，请重试'));
    xhr.ontimeout = () => reject(new Error('文件传输超时，请重试'));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(blob);
  });
}

export function prepareUpload(
  dramaPath: string,
  file: File,
  episodeId?: string,
) {
  const kind = episodeId ? 'video' : 'image';
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const mime = types[ext as keyof typeof types];
  if (!mime?.startsWith(kind + '/'))
    throw new Error(
      kind === 'video'
        ? '请选择 MP4 或 MOV 视频'
        : '请选择 JPG、PNG 或 WebP 图片',
    );
  if (!file.size || file.size > (episodeId ? 2 * 1024 ** 3 : 20 * 1024 ** 2))
    throw new Error(
      episodeId
        ? '视频大小必须在 0 到 2 GiB 之间'
        : '图片大小必须在 0 到 20 MiB 之间',
    );
  if (file.name.length > 200) throw new Error('文件名最长 200 个字符');

  const base = dramaPath + '/uploads';
  const key = crypto.randomUUID();
  const completionKey = crypto.randomUUID();
  const input = {
    kind,
    name: file.name,
    mimeType: mime,
    sizeBytes: file.size,
    ...(episodeId ? { episodeId } : {}),
  };
  let ticket: UploadTicket | undefined;
  let transferredImage = false;
  const parts: { partNumber: number; etag: string }[] = [];

  return async (progress: (value: number) => void, signal: AbortSignal) => {
    if (!ticket || (ticket.method === 'PUT' && !transferredImage)) {
      // Refresh the cover URL on retry while preserving the reservation.
      ticket = await request<UploadTicket>(base, input, signal, { key });
    }
    const path = base + '/' + ticket.id;
    if (ticket.method === 'PUT' && !transferredImage) {
      if (!ticket.url) throw new Error('封面上传地址不可用，请重新选择文件');
      await send(
        ticket.url,
        file,
        mime,
        (fraction) => progress(Math.round(fraction * 95)),
        signal,
      );
      transferredImage = true;
    }
    if (ticket.method === 'MULTIPART') {
      const { chunkBytes, partCount } = ticket;
      for (let i = parts.length; i < partCount; i++) {
        const partNumber = i + 1;
        const { url } = await request<{ url: string }>(
          path + '/parts/' + partNumber,
          undefined,
          signal,
        );
        const etag = await send(
          url,
          file.slice(i * chunkBytes, partNumber * chunkBytes),
          'application/octet-stream',
          (fraction) => progress(Math.round(((i + fraction) / partCount) * 95)),
          signal,
        );
        if (!etag) throw new Error('存储未返回视频分片校验值，请重试');
        parts.push({ partNumber, etag });
      }
    }
    progress(95);
    const { assetId } = await request<{ assetId: string }>(
      path + '/complete',
      { parts },
      signal,
      { key: completionKey },
    );
    progress(100);
    return assetId;
  };
}

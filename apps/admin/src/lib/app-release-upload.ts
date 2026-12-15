import { wholeFileRetryDelay, type AppRelease } from '@shortvideo/contracts';
import { api, RequestError } from './client';

const CHUNK = 3 * 1024 * 1024;
export type ReleaseDraft = Pick<AppRelease, 'id' | 'sha256'> & {
  partCount: number;
  completed: number;
};

export function reopenUpload(
  release: Pick<AppRelease, 'id' | 'sha256' | 'sizeBytes' | 'status'>,
): ReleaseDraft {
  if (release.status !== 'uploading') throw new Error('此版本不在待上传状态');
  return {
    id: release.id,
    sha256: release.sha256,
    partCount: Math.ceil(release.sizeBytes / CHUNK),
    completed: 0,
  };
}

async function sendPart(id: string, part: number, data: Blob) {
  for (let attempt = 0; ; attempt++) {
    try {
      const { url } = await api<{ url: string }>(
        `/app-releases/${id}/parts/${part}`,
        { signal: AbortSignal.timeout(30000) },
      );
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: data,
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
      });
      if (response.ok) return;
      throw new RequestError(
        response.status,
        'PART_FAILED',
        '安装包分片上传失败，可重试',
        Number(response.headers.get('Retry-After')),
      );
    } catch (error) {
      const network =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === 'TimeoutError');
      const delay =
        error instanceof RequestError
          ? wholeFileRetryDelay(attempt, error.status, error.retryAfter)
          : network
            ? wholeFileRetryDelay(attempt, 0)
            : undefined;
      if (delay === undefined) {
        if (network)
          throw new Error(`第 ${part} 片网络中断，点击重试可从此处继续`);
        throw error;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay * 1000));
    }
  }
}

export async function uploadRelease(
  file: File,
  details: Pick<AppRelease, 'versionName' | 'versionCode' | 'notes'>,
  draft: ReleaseDraft | null,
  save: (draft: ReleaseDraft) => void,
) {
  if (file.size > 64 * 1024 * 1024 || !file.name.toLowerCase().endsWith('.apk'))
    throw new Error('请选择不超过 64 MiB 的 APK');
  const digest = await crypto.subtle.digest(
    'SHA-256',
    await file.arrayBuffer(),
  );
  const sha256 = Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
  if (draft && draft.sha256 !== sha256)
    throw new Error('继续上传时请选择同一个 APK');
  const ticket = draft ?? {
    ...(await api<{ id: string; partCount: number }>('/app-releases', {
      method: 'POST',
      key: crypto.randomUUID(),
      body: { ...details, sizeBytes: file.size, sha256 },
    })),
    sha256,
    completed: 0,
  };
  save(ticket);
  for (let i = ticket.completed; i < ticket.partCount; i++) {
    await sendPart(ticket.id, i + 1, file.slice(i * CHUNK, (i + 1) * CHUNK));
    save({ ...ticket, completed: i + 1 });
  }
  try {
    await api<AppRelease>(`/app-releases/${ticket.id}/complete`, {
      method: 'POST',
      body: {},
    });
  } catch (error) {
    if (error instanceof RequestError && error.code === 'INCOMPLETE_UPLOAD')
      save({ ...ticket, completed: 0 });
    throw error;
  }
}

import type { BlobMultipartGrant } from './index';

class BlobTransferError extends Error {
  constructor(readonly status: number) {
    super(
      status === 0
        ? '上传连接中断或超时，请重试'
        : status === 413
          ? '上传文件大小超出限制'
          : '存储服务未确认上传，请重试',
    );
  }
}

function send(
  url: string,
  action: 'create' | 'upload' | 'complete',
  headers: Record<string, string>,
  body: Blob | string | null,
  signal: AbortSignal | undefined,
  progress?: (loaded: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('POST', url);
    xhr.timeout = action === 'upload' ? 180_000 : 30_000;
    for (const [key, value] of Object.entries({
      'x-api-version': '13',
      'x-vercel-blob-access': 'private',
      'x-content-type': 'application/octet-stream',
      'x-mpu-action': action,
      ...headers,
    }))
      xhr.setRequestHeader(key, value);
    if (progress) xhr.upload.onprogress = (event) => progress(event.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new BlobTransferError(0));
        }
      } else reject(new BlobTransferError(xhr.status));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new BlobTransferError(0));
    xhr.onabort = () => reject(signal?.reason ?? new BlobTransferError(0));
    xhr.onloadend = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(body);
  });
}

function stringField(value: unknown, key: string) {
  if (typeof value !== 'object' || value === null)
    throw new BlobTransferError(0);
  const field = Reflect.get(value, key);
  if (typeof field !== 'string' || !field) throw new BlobTransferError(0);
  return field;
}

// Each file owns a capability, its provider upload ID and the parts acknowledged so far.
export function createBlobMultipartTransfer(
  file: File,
  chunkBytes: number,
  first: BlobMultipartGrant,
) {
  let grant = first;
  let deadline = performance.now() + first.expiresAt - first.serverTime;
  let renewal: Promise<void> | undefined;
  let upload: { id: string; key: string } | undefined;
  let completed = false;
  const parts = new Map<number, string>();

  return async function transfer(
    renew: () => Promise<BlobMultipartGrant>,
    onProgress: (percent: number) => void,
    signal?: AbortSignal,
  ) {
    if (completed) return;
    const refresh = () =>
      (renewal ??= renew()
        .then((next) => {
          grant = next;
          deadline = performance.now() + next.expiresAt - next.serverTime;
        })
        .finally(() => {
          renewal = undefined;
        }));

    async function request(
      action: Parameters<typeof send>[1],
      headers: Record<string, string>,
      body: Blob | string | null,
      progress?: (loaded: number) => void,
    ) {
      for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted();
        if (deadline - performance.now() < 5000) await refresh();
        const used = grant;
        progress?.(0);
        try {
          return await send(used.url, action, headers, body, signal, progress);
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof BlobTransferError) || attempt >= 3)
            throw error;
          if (
            [401, 403].includes(error.status) &&
            (grant !== used || deadline - performance.now() < 5000)
          ) {
            if (grant === used) await refresh();
          } else if (
            error.status === 0 ||
            error.status === 408 ||
            error.status === 429 ||
            error.status >= 500
          ) {
            await new Promise<void>((resolve) =>
              setTimeout(resolve, attempt * 1000),
            );
          } else throw error;
        }
      }
    }

    if (!upload) {
      const data = await request('create', {}, null);
      upload = {
        id: stringField(data, 'uploadId'),
        key: stringField(data, 'key'),
      };
    }
    const headers = {
      'x-mpu-upload-id': upload.id,
      'x-mpu-key': encodeURIComponent(upload.key),
    };
    const sizeOf = (part: number) =>
      Math.min(chunkBytes, file.size - (part - 1) * chunkBytes);
    let confirmed = [...parts.keys()].reduce(
      (sum, part) => sum + sizeOf(part),
      0,
    );
    const active = new Map<number, number>();
    const report = () =>
      onProgress(
        Math.min(
          94,
          Math.round(
            ((confirmed + [...active.values()].reduce((sum, n) => sum + n, 0)) /
              file.size) *
              95,
          ),
        ),
      );
    const pending = Array.from(
      { length: Math.ceil(file.size / chunkBytes) },
      (_, i) => i + 1,
    ).filter((part) => !parts.has(part));
    let failed = false;
    report();
    async function worker() {
      while (!failed) {
        const part = pending.shift();
        if (part === undefined) return;
        const offset = (part - 1) * chunkBytes;
        const blob = file.slice(offset, offset + sizeOf(part));
        try {
          const data = await request(
            'upload',
            {
              ...headers,
              'x-mpu-part-number': String(part),
              'content-type': 'application/octet-stream',
              'x-content-length': String(blob.size),
            },
            blob,
            (loaded) => {
              active.set(part, loaded);
              report();
            },
          );
          parts.set(part, stringField(data, 'etag'));
          confirmed += blob.size;
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          active.delete(part);
          report();
        }
      }
    }
    const results = await Promise.allSettled([worker(), worker(), worker()]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    const ordered = [...parts]
      .sort(([a], [b]) => a - b)
      .map(([partNumber, etag]) => ({ partNumber, etag }));
    try {
      await request(
        'complete',
        { ...headers, 'content-type': 'application/json' },
        JSON.stringify(ordered),
      );
      completed = true;
    } catch (error) {
      // A repeated complete can report an absent upload ID after the first one committed.
      // The business completion endpoint verifies the private object and its length.
      signal?.throwIfAborted();
      if (
        !(error instanceof BlobTransferError) ||
        ![0, 400, 404, 409].includes(error.status)
      )
        throw error;
    }
  };
}

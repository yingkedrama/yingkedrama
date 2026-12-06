import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFileUpload } from '../src/lib/client';

test('video batches signatures, sends at most three parts and resumes accepted bytes', () =>
  verifyUpload(false));
test('one file grant sends all parts without part URL requests and resumes accepted bytes', () =>
  verifyUpload(true));

test('direct upload refreshes the interrupted part and falls back without resending confirmed parts', async (t) => {
  const issued: string[] = [];
  let directAttempts = 0;
  t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options?: RequestInit) => {
      if (path.includes('fileGrant'))
        return Response.json({
          id: 'fixture',
          method: 'MULTIPART',
          chunkBytes: 4,
          partCount: 2,
          directParts: true,
        });
      if (path.endsWith('/complete')) {
        assert.deepEqual(JSON.parse(String(options?.body)).parts, [
          { partNumber: 1, etag: 'stored-1' },
          { partNumber: 2, etag: 'stored-2' },
        ]);
        return Response.json({ assetId: 'fixture' });
      }
      const part = path.split('/').at(-1);
      issued.push(part ?? '');
      return Response.json({ url: `https://storage.example/${part}` });
    },
  );
  class FixtureXhr {
    url = '';
    status = 200;
    upload = {};
    onload = () => {};
    onerror = () => {};
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader() {}
    getResponseHeader() {
      return 'stored-' + new URL(this.url).pathname.slice(1);
    }
    send() {
      if (this.url.endsWith('2?direct=1')) {
        directAttempts++;
        if (directAttempts === 1) return this.onerror();
        this.status = 403;
      }
      this.onload();
    }
  }
  const xhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FixtureXhr as unknown as typeof XMLHttpRequest;
  t.after(() => {
    globalThis.XMLHttpRequest = xhr;
  });
  const upload = createFileUpload(
    new File([new Uint8Array(8)], 'entry.mp4'),
    'video',
  );
  assert.equal(await upload(() => {}), 'fixture');
  assert.deepEqual(issued, ['1?direct=1', '2?direct=1', '2?direct=1', '2']);
});

async function verifyUpload(hasGrant: boolean) {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;
  const requested: number[][] = [];
  const sent: number[] = [];
  const completed: unknown[] = [];
  const completeKeys: (string | undefined)[] = [];
  let created = 0;
  let active = 0;
  let peak = 0;
  let failPart = true;
  globalThis.fetch = async (path, options) => {
    if (
      path ===
      '/api/admin/uploads?fileGrant=1&direct=1&checksum=sha256&blobMultipart=1'
    ) {
      created++;
      return Response.json({
        id: 'fixture',
        method: 'MULTIPART',
        url: null,
        chunkBytes: 4,
        partCount: 8,
        batchParts: true,
        ...(hasGrant
          ? {
              fileGrant: {
                url: 'https://uploads.example/token?upload=fixture',
                expiresAt: Date.now() + 900000,
              },
            }
          : {}),
      });
    }
    assert.equal(typeof options?.body, 'string');
    const input = JSON.parse(String(options?.body));
    if (path === '/api/admin/uploads/fixture/parts') {
      const partNumbers: number[] = input.partNumbers;
      requested.push(partNumbers);
      return Response.json({
        parts: partNumbers.map((partNumber) => ({
          partNumber,
          url: `https://uploads.example/${partNumber}`,
        })),
      });
    }
    assert.equal(path, '/api/admin/uploads/fixture/complete');
    completed.push(input.parts);
    completeKeys.push(
      new Headers(options?.headers).get('idempotency-key') ?? undefined,
    );
    if (completed.length === 1)
      return Response.json(
        { error: { code: 'BUSY', message: '服务忙' } },
        { status: 503 },
      );
    return Response.json({ assetId: 'asset' });
  };
  class FixtureXhr {
    private part = 0;
    status = 0;
    upload = {
      onprogress: (_event: { lengthComputable: boolean; loaded: number }) => {},
    };
    onload = () => {};
    open(_method: string, url: string) {
      const target = new URL(url);
      this.part = Number(
        target.searchParams.get('part') ?? target.pathname.slice(1),
      );
    }
    getResponseHeader(name: string) {
      return name === 'etag' ? `"etag-${this.part}"` : null;
    }
    send(blob: Blob) {
      sent.push(this.part);
      assert.equal(blob.size, this.part === 8 ? 1 : 4);
      peak = Math.max(peak, ++active);
      const fail = this.part === 2 && failPart;
      if (fail) failPart = false;
      setTimeout(
        () => {
          this.upload.onprogress({ lengthComputable: true, loaded: blob.size });
          this.status = fail ? 413 : 200;
          active--;
          this.onload();
        },
        fail ? 0 : 5,
      );
    }
  }
  globalThis.XMLHttpRequest = FixtureXhr as unknown as typeof XMLHttpRequest;
  try {
    const upload = createFileUpload(
      new File([new Uint8Array(29)], 'episode.mp4'),
      'video',
      'episode',
    );
    await assert.rejects(
      upload(() => {}),
      /文件大小/,
    );
    assert.deepEqual(sent, [1, 2, 3]);
    assert.equal(active, 0);
    await assert.rejects(
      upload(() => {}),
      /服务忙/,
    );
    assert.equal(await upload(() => {}), 'asset');
    assert.deepEqual(
      requested,
      hasGrant
        ? []
        : [
            [1, 2, 3, 4, 5, 6],
            [2, 4, 5, 6, 7, 8],
          ],
    );
    assert.deepEqual(sent, [1, 2, 3, 2, 4, 5, 6, 7, 8]);
    assert.equal(created, 1);
    assert.equal(peak, 3);
    assert.deepEqual(
      completed,
      Array.from({ length: 2 }, () =>
        Array.from({ length: 8 }, (_, i) => ({
          partNumber: i + 1,
          etag: `"etag-${i + 1}"`,
        })),
      ),
    );
    assert.ok(completeKeys[0]);
    assert.equal(completeKeys[0], completeKeys[1]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
  }
}

test('one Blob capability uploads chunks in parallel and retains parts across network retry and renewal', async (t) => {
  const grant = 'https://storage.example/mpu';
  const refreshed = grant + '?renewed';
  const authorize: string[] = [];
  const actions: { action: string; url: string; part: string | undefined }[] =
    [];
  let live = 0;
  let peak = 0;
  let breakPart = true;
  let forceExpiry = false;
  const clock = t.mock.method(performance, 'now', () =>
    forceExpiry ? 80_000 : 0,
  );
  t.after(() => clock.mock.restore());
  t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options?: RequestInit) => {
      authorize.push(path);
      const expiresAt = Date.now() + 60_000;
      if (path.endsWith('/renew'))
        return Response.json({
          url: refreshed,
          expiresAt,
          serverTime: Date.now(),
        });
      if (path.endsWith('/complete')) {
        assert.deepEqual(JSON.parse(String(options?.body)), { parts: [] });
        return Response.json({ assetId: 'blob-asset' });
      }
      assert.match(path, /blobMultipart=1$/);
      return Response.json({
        id: 'blob',
        method: 'MULTIPART',
        chunkBytes: 4,
        partCount: 4,
        blobMultipart: { url: grant, expiresAt, serverTime: Date.now() },
      });
    },
  );
  class FixtureXhr {
    url = '';
    status = 200;
    upload = {};
    headers = new Map<string, string>();
    responseText = '';
    onload = () => {};
    onerror = () => {};
    open(method: string, url: string) {
      assert.equal(method, 'POST');
      this.url = url;
    }
    setRequestHeader(key: string, value: string) {
      this.headers.set(key, value);
    }
    send(body: Blob | string | null) {
      const action = this.headers.get('x-mpu-action') ?? '';
      const part = this.headers.get('x-mpu-part-number');
      actions.push({ action, url: this.url, part });
      if (action === 'create') {
        this.responseText = JSON.stringify({
          key: 'source',
          uploadId: 'provider',
        });
        this.onload();
        return;
      }
      assert.equal(this.headers.get('x-mpu-upload-id'), 'provider');
      if (action === 'complete') {
        assert.deepEqual(
          JSON.parse(String(body)),
          Array.from({ length: 4 }, (_, i) => ({
            partNumber: i + 1,
            etag: 'stored-' + (i + 1),
          })),
        );
        this.responseText = '{}';
        this.onload();
        return;
      }
      assert.ok(body instanceof Blob);
      assert.equal(body.size, part === '4' ? 1 : 4);
      peak = Math.max(peak, ++live);
      setTimeout(
        () => {
          live--;
          if (part === '2' && breakPart) {
            breakPart = false;
            forceExpiry = true;
            this.onerror();
            return;
          }
          this.responseText = JSON.stringify({ etag: 'stored-' + part });
          this.onload();
        },
        part === '2' ? 0 : 10,
      );
    }
  }
  const oldXhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FixtureXhr as unknown as typeof XMLHttpRequest;
  t.after(() => {
    globalThis.XMLHttpRequest = oldXhr;
  });
  const upload = createFileUpload(
    new File([new Uint8Array(13)], 'episode.mp4'),
    'video',
  );
  assert.equal(await upload(() => {}), 'blob-asset');
  assert.equal(peak, 3);
  assert.equal(actions.filter((r) => r.action === 'create').length, 1);
  assert.equal(actions.filter((r) => r.part === '2').length, 2);
  assert.equal(actions.findLast((r) => r.part === '2')?.url, refreshed);
  assert.equal(actions.filter((r) => r.part === '1').length, 1);
  assert.deepEqual(authorize, [
    '/api/admin/uploads?fileGrant=1&direct=1&checksum=sha256&blobMultipart=1',
    '/api/admin/uploads/blob/renew',
    '/api/admin/uploads/blob/complete',
  ]);
});

test('whole-file authorization retries its original session and sends a single complete file per attempt', async (t) => {
  const urls: string[] = [];
  const putSizes: number[] = [];
  const keys: (string | null)[] = [];
  let interrupted = true;
  t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options?: RequestInit) => {
      urls.push(path);
      if (path.endsWith('/complete')) {
        assert.deepEqual(JSON.parse(String(options?.body)), { parts: [] });
        return interrupted
          ? Response.json(
              { error: { code: 'INCOMPLETE_UPLOAD', message: '未完成' } },
              { status: 409 },
            )
          : Response.json({ assetId: 'whole-asset' });
      }
      keys.push(new Headers(options?.headers).get('idempotency-key'));
      return Response.json({
        id: 'whole',
        method: 'PUT',
        url: 'https://storage.example/whole',
        chunkBytes: 13,
        partCount: 1,
        directFile: true,
      });
    },
  );
  class FixtureXhr {
    upload = {};
    status = 200;
    onload = () => {};
    onerror = () => {};
    open(method: string, url: string) {
      assert.equal(method, 'PUT');
      assert.equal(url, 'https://storage.example/whole');
    }
    setRequestHeader(key: string, value: string) {
      assert.deepEqual([key, value], ['Content-Type', 'video/mp4']);
    }
    send(file: Blob) {
      putSizes.push(file.size);
      if (putSizes.length === 1) return this.onerror();
      interrupted = false;
      this.onload();
    }
  }
  const previous = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FixtureXhr as unknown as typeof XMLHttpRequest;
  t.after(() => {
    globalThis.XMLHttpRequest = previous;
  });
  const upload = createFileUpload(
    new File([new Uint8Array(13)], 'episode.mp4'),
    'video',
  );
  await assert.rejects(
    upload(() => {}),
    /网络中断/,
  );
  assert.equal(await upload(() => {}), 'whole-asset');
  assert.deepEqual(putSizes, [13, 13]);
  assert.equal(urls.length, 4);
  assert.equal(urls.filter((p) => p.endsWith('/complete')).length, 2);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

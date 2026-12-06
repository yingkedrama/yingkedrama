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
    if (path === '/api/admin/uploads?fileGrant=1&direct=1&checksum=sha256') {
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

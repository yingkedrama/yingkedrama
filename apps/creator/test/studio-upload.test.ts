import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { maxCreatorVideoBytes } from '@shortvideo/contracts';
import { prepareUpload, validateUploadFile } from '../src/lib/studio-upload';

const base = '/api/creator/studio/dramas/drama/uploads';
const asset = () => Response.json({ assetId: 'confirmed' });
const failure = (status: number, code: string, retryAfter?: string) =>
  Response.json(
    { error: { code, message: code } },
    { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} },
  );

function fixture(
  t: TestContext,
  responses: {
    put: (attempt: number) => number;
    complete: (attempt: number) => Response;
  },
) {
  const calls: string[] = [];
  const createKeys: (string | null)[] = [];
  const completeKeys: (string | null)[] = [];
  const controller = new AbortController();
  let puts = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options?: RequestInit) => {
      const key = new Headers(options?.headers).get('idempotency-key');
      if (path === `${base}/whole/complete`) {
        calls.push('complete');
        assert.deepEqual(JSON.parse(String(options?.body)), { parts: [] });
        completeKeys.push(key);
        return responses.complete(completeKeys.length);
      }
      assert.match(path, new RegExp('^' + base + '\\?direct=1&'));
      calls.push('ticket');
      createKeys.push(key);
      return Response.json({
        id: 'whole',
        method: 'PUT',
        directFile: true,
        url: 'https://storage.example/whole',
        chunkBytes: 13,
        partCount: 1,
      });
    },
  );
  class FixtureXhr {
    upload = {
      onprogress: (_event: {
        lengthComputable: boolean;
        loaded: number;
        total: number;
      }) => {},
    };
    status = 200;
    onload = () => {};
    onerror = () => {};
    ontimeout = () => {};
    onloadend = () => {};
    open(method: string, url: string) {
      assert.equal(method, 'PUT');
      assert.equal(url, 'https://storage.example/whole');
    }
    setRequestHeader(name: string, value: string) {
      assert.deepEqual([name, value], ['Content-Type', 'video/mp4']);
    }
    getResponseHeader() {
      return null;
    }
    send(file: Blob) {
      assert.equal(file.size, 13);
      calls.push('put');
      this.status = responses.put(++puts);
      this.upload.onprogress({
        lengthComputable: true,
        loaded: file.size,
        total: file.size,
      });
      if (this.status === 0) this.onerror();
      else if (this.status === 408) this.ontimeout();
      else this.onload();
      this.onloadend();
    }
  }
  const original = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FixtureXhr as unknown as typeof XMLHttpRequest;
  t.after(() => {
    globalThis.XMLHttpRequest = original;
  });
  const upload = prepareUpload(
    'studio/dramas/drama',
    new File([new Uint8Array(13)], 'episode.mp4'),
    'episode',
  );
  const progress: number[] = [];
  const restarts: number[] = [];
  const waiting: number[] = [];
  return {
    calls,
    createKeys,
    completeKeys,
    controller,
    progress,
    restarts,
    waiting,
    upload: () =>
      upload(
        (value, restarting) => {
          progress.push(value);
          if (restarting && value === 0) restarts.push(progress.length);
        },
        controller.signal,
        (seconds) => waiting.push(seconds),
      ),
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
async function elapse(t: TestContext, ms: number) {
  await flush();
  t.mock.timers.tick(ms);
  await flush();
}

test('an interrupted creator upload confirms storage before refreshing its original ticket and resending', async (t) => {
  const f = fixture(t, {
    put: (attempt) => (attempt === 1 ? 0 : 200),
    complete: (attempt) =>
      attempt === 1 ? failure(409, 'INCOMPLETE_UPLOAD') : asset(),
  });
  const result = f.upload();
  await elapse(t, 1000);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(f.calls, [
    'ticket',
    'put',
    'complete',
    'ticket',
    'put',
    'complete',
  ]);
  assert.ok(f.createKeys[0] && f.completeKeys[0]);
  assert.equal(f.createKeys[0], f.createKeys[1]);
  assert.equal(f.completeKeys[0], f.completeKeys[1]);
  assert.deepEqual(f.progress, [0, 94, 95, 0, 94, 95, 100]);
  assert.deepEqual(f.restarts, [4]);
});

test('a successful PUT with a temporarily missing object repeats verification without reuploading', async (t) => {
  const f = fixture(t, {
    put: () => 200,
    complete: (attempt) =>
      attempt === 1 ? failure(409, 'INCOMPLETE_UPLOAD') : asset(),
  });
  const result = f.upload();
  await elapse(t, 1000);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(f.calls, ['ticket', 'put', 'complete', 'complete']);
  assert.deepEqual(f.progress, [0, 94, 95, 95, 100]);
  assert.deepEqual(f.restarts, []);
});

test('creator video selection accepts exactly 900 MB and rejects one byte over', () => {
  const video = (size: number) =>
    Object.defineProperty(new File([], '分集.mp4'), 'size', { value: size });
  assert.equal(
    validateUploadFile(video(maxCreatorVideoBytes), 'video'),
    'video/mp4',
  );
  assert.throws(
    () => validateUploadFile(video(maxCreatorVideoBytes + 1), 'video'),
    /900 MB/,
  );
});
test('a timed out PUT with an unknown verification result retries confirmation without resending', async (t) => {
  const f = fixture(t, {
    put: () => 408,
    complete: (attempt) => (attempt === 1 ? failure(503, 'BUSY') : asset()),
  });
  const result = f.upload();
  await elapse(t, 1000);
  await elapse(t, 2000);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(f.calls, ['ticket', 'put', 'complete', 'complete']);
  assert.ok(f.completeKeys[0]);
  assert.equal(f.completeKeys[0], f.completeKeys[1]);
});

test('completion honors Retry-After, caps automatic retries, and keeps the session for manual retry', async (t) => {
  const f = fixture(t, {
    put: () => 200,
    complete: (attempt) =>
      attempt < 4 ? failure(429, 'RATE_LIMIT', '90') : asset(),
  });
  const rejected = assert.rejects(f.upload(), { status: 429 });
  await flush();
  assert.deepEqual(f.waiting, [60]);
  await elapse(t, 59999);
  assert.equal(f.completeKeys.length, 1);
  await elapse(t, 1);
  await elapse(t, 60000);
  await rejected;
  assert.deepEqual(f.waiting, [60, 0, 60, 0]);
  assert.equal(await f.upload(), 'confirmed');
  assert.deepEqual(f.calls, [
    'ticket',
    'put',
    'complete',
    'complete',
    'complete',
    'complete',
  ]);
  assert.equal(new Set(f.completeKeys).size, 1);
});

test('a storage permission failure stops immediately', async (t) => {
  const f = fixture(t, { put: () => 403, complete: asset });
  await assert.rejects(f.upload(), { status: 403 });
  assert.deepEqual(f.calls, ['ticket', 'put']);
});

test('an expired session is replaced only when the user manually retries', async (t) => {
  const f = fixture(t, {
    put: () => 200,
    complete: (attempt) =>
      attempt === 1 ? failure(409, 'UPLOAD_EXPIRED') : asset(),
  });
  await assert.rejects(f.upload(), { code: 'UPLOAD_EXPIRED' });
  assert.deepEqual(f.calls, ['ticket', 'put', 'complete']);
  assert.equal(await f.upload(), 'confirmed');
  assert.deepEqual(f.calls, [
    'ticket',
    'put',
    'complete',
    'ticket',
    'put',
    'complete',
  ]);
  assert.equal(new Set(f.createKeys).size, 2);
  assert.equal(new Set(f.completeKeys).size, 2);
});

test('leaving the page aborts a pending recovery before another request', async (t) => {
  const f = fixture(t, { put: () => 0, complete: asset });
  const rejected = assert.rejects(f.upload(), { name: 'AbortError' });
  await flush();
  assert.deepEqual(f.calls, ['ticket', 'put']);
  f.controller.abort();
  await rejected;
  await elapse(t, 2000);
  assert.deepEqual(f.calls, ['ticket', 'put']);
});

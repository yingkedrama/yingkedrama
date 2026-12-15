import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  reopenUpload,
  uploadRelease,
  type ReleaseDraft,
} from '../src/lib/app-release-upload';

const details = { versionName: '1.0.1', versionCode: 101, notes: 'test' };
const chunk = 3 * 1024 * 1024;
const bytes = new Uint8Array(chunk + 101);
const file = new File([bytes], 'release.apk');
const existing = {
  id: 'fixture',
  status: 'uploading' as const,
  sizeBytes: file.size,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const base = '/api/admin/app-releases/fixture';

test('an interrupted APK part gets new grants, then resumes without repeating successful parts', async (t) => {
  const grants: number[] = [];
  const puts: number[] = [];
  let attempts = 0;
  let complete = 0;
  let creates = 0;
  const snapshots: ReleaseDraft[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options?: RequestInit) => {
      if (path === '/api/admin/app-releases') {
        creates++;
        assert.equal(JSON.parse(String(options?.body)).sha256, existing.sha256);
        return Response.json({ id: existing.id, partCount: 2 });
      }
      if (path === base + '/complete') {
        complete++;
        return Response.json({});
      }
      if (path.startsWith(base + '/parts/')) {
        grants.push(Number(path.split('/').at(-1)));
        return Response.json({
          url: 'https://upload.example/' + grants.length,
        });
      }
      assert.equal(path, 'https://upload.example/' + grants.length);
      assert.equal(options?.method, 'PUT');
      assert.ok(options.body instanceof Blob);
      puts.push(options.body.size);
      if (options.body.size === 101 && ++attempts <= 3)
        throw new TypeError('network');
      return new Response(null, { status: 204 });
    },
  );
  const save = (s: ReleaseDraft) => snapshots.push(s);
  await assert.rejects(uploadRelease(file, details, null, save), /第 2 片/);
  assert.equal(complete, 0);
  assert.equal(snapshots.at(-1)?.completed, 1);
  await uploadRelease(file, details, snapshots.at(-1) ?? null, save);
  assert.equal(creates, 1);
  assert.deepEqual(grants, [1, 2, 2, 2, 2]);
  assert.deepEqual(puts, [chunk, 101, 101, 101, 101]);
  assert.equal(complete, 1);
});

test('reopening a draft checks its identity before requesting any part and rejects non-uploading versions', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('unexpected request');
  });
  assert.throws(() => reopenUpload({ ...existing, status: 'published' }));
  const draft = reopenUpload(existing);
  assert.equal(draft.partCount, 2);
  const wrong = new File([bytes, 'x'], 'release.apk');
  await assert.rejects(
    uploadRelease(wrong, details, draft, () => {}),
    /同一个 APK/,
  );
  assert.equal(requests.mock.callCount(), 0);
});

test('reopening uses the original draft, a denied grant is never retried, missing bytes reset progress', async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requests.push(path);
    if (path === base + '/complete')
      return Response.json(
        { error: { code: 'INCOMPLETE_UPLOAD', message: 'incomplete' } },
        { status: 400 },
      );
    return Response.json(
      { error: { code: 'DENIED', message: 'denied' } },
      { status: 403 },
    );
  });
  let draft = { ...reopenUpload(existing), completed: 2 };
  const save = (next: ReleaseDraft) => {
    draft = next;
  };
  await assert.rejects(uploadRelease(file, details, draft, save), /incomplete/);
  assert.equal(draft.completed, 0);
  await assert.rejects(uploadRelease(file, details, draft, save), /denied/);
  assert.deepEqual(requests, [base + '/complete', base + '/parts/1']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UpdateController } from '../common/update-controller';
import type { UpdatePort, UpdateRelease } from '../common/update-controller';
const info = {
  platform: 'android',
  packageName: 'com.yingke.drama',
  versionCode: 101,
  versionName: '0.1.1',
  sdk: 36,
};
const update: UpdateRelease = {
  releaseId: '11111111-1111-1111-1111-111111111111',
  packageName: info.packageName,
  versionCode: 102,
  versionName: '0.1.2',
  sizeBytes: 200,
  sha256: 'a'.repeat(64),
  certificateSha256: 'b'.repeat(64),
  minSdk: 23,
  notes: 'test',
  required: false,
  downloadUrl:
    'https://gateway.example/app-downloads/11111111-1111-1111-1111-111111111111/1999999999/' +
    'c'.repeat(64),
};
function port(overrides: Partial<UpdatePort> = {}): UpdatePort {
  return {
    info: async () => info,
    check: async () => ({ update }),
    download: async (_, progress) => {
      progress(50);
      return '/private/update.apk';
    },
    verify: async () => {},
    install: async () => {},
    cancel: () => {},
    ...overrides,
  };
}
test('download must verify before installation, with progress and retryable install failure', async () => {
  const calls: string[] = [];
  let failure = true;
  const c = new UpdateController(
    port({
      verify: async () => {
        calls.push('verify');
      },
      install: async () => {
        calls.push('install');
        if (failure) throw Error();
      },
    }),
    () => {},
  );
  await c.check();
  assert.equal(c.state.phase, 'available');
  await c.install();
  assert.deepEqual(calls, []);
  await c.download();
  assert.equal(c.state.progress, 100);
  await c.install();
  assert.deepEqual(calls, ['verify', 'install']);
  assert.equal(c.state.phase, 'downloaded');
  failure = false;
  await c.install();
  assert.deepEqual(calls, ['verify', 'install', 'verify', 'install']);
});
test('cancelled download and late progress cannot restore an installable artifact', async () => {
  let finish: (path: string) => void = () => {};
  let progress: (n: number) => void = () => {};
  let installs = 0;
  const c = new UpdateController(
    port({
      download: (_, fn) => {
        progress = fn;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      install: async () => {
        installs++;
      },
    }),
    () => {},
  );
  await c.check();
  const pending = c.download();
  c.cancel();
  progress(100);
  finish('/late.apk');
  await pending;
  await c.install();
  assert.equal(c.state.phase, 'available');
  assert.equal(c.state.progress, 0);
  assert.equal(installs, 0);
});
test('mismatched package, non HTTPS URL and downgrades are refused; no update is a successful check', async () => {
  for (const changed of [
    { packageName: 'foreign.app' },
    { downloadUrl: 'http://evil.example/app.apk' },
    { versionCode: 100 },
    { sizeBytes: 67108865 },
  ]) {
    const c = new UpdateController(
      port({ check: async () => ({ update: { ...update, ...changed } }) }),
      () => {},
    );
    await c.check();
    assert.equal(c.state.phase, 'error');
  }
  const current = new UpdateController(
    port({ check: async () => ({ update: null }) }),
    () => {},
  );
  await current.check();
  assert.equal(current.state.phase, 'current');
});
test('failed integrity verification never invokes the installer', async () => {
  let installs = 0;
  const c = new UpdateController(
    port({
      verify: async () => {
        throw Error('tamper');
      },
      install: async () => {
        installs++;
      },
    }),
    () => {},
  );
  await c.check();
  await c.download();
  await c.install();
  assert.equal(installs, 0);
});

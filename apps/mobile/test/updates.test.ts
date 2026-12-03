import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UpdateController } from '../common/update-controller';
import { createNativeUpdateClient } from '../common/update-native';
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
    canInstall: async () => true,
    openInstallPermission: async () => {},
    restore: async () => null,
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

const snapshot = (extra: object = {}) =>
  JSON.stringify({ ...update, phase: 'downloading', progress: 0, ...extra });

test('native service downloads survive suspended UI timers and completed state is recovered', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const requests: string[] = [];
  const samples: number[] = [];
  let saved = snapshot();
  const native = createNativeUpdateClient(
    (raw, callback) => {
      requests.push(JSON.parse(raw).operation);
      callback(JSON.stringify({ started: true }));
    },
    () => saved,
  );
  const pending = native.download(update, (value) => samples.push(value));
  await Promise.resolve();
  saved = snapshot({ progress: 37 });
  t.mock.timers.tick(500);
  // JS may resume long after the old 11-minute callback timeout. Native state wins.
  saved = snapshot({
    phase: 'downloaded',
    progress: 100,
    verified: true,
    path: '/private/new.apk',
  });
  t.mock.timers.tick(700000);
  assert.equal(await pending, '/private/new.apk');
  assert.deepEqual(requests, ['download']);
  assert.deepEqual(samples, [0, 37, 100]);
  assert.deepEqual(await native.restore(update), {
    phase: 'downloaded',
    progress: 100,
    path: '/private/new.apk',
  });
});

test('native service errors stop polling and give resumable failure messages', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let saved = snapshot(),
    samples = 0;
  const native = createNativeUpdateClient(
    (_, finish) => finish('{"started":true}'),
    () => saved,
  );
  const pending = native.download(update, () => {
    samples++;
  });
  await Promise.resolve();
  saved = snapshot({ phase: 'error', error: 'UPDATE_INTERRUPTED' });
  const failure = assert.rejects(pending, /系统结束/);
  t.mock.timers.tick(500);
  await failure;
  const before = samples;
  t.mock.timers.tick(1000);
  assert.equal(samples, before);
});

test('native restore rejects another release or altered immutable metadata', async () => {
  let saved = snapshot({
    phase: 'downloaded',
    verified: true,
    path: '/private/new.apk',
  });
  const native = createNativeUpdateClient(
    () => {},
    () => saved,
  );
  for (const extra of [
    { releaseId: 'other' },
    { sha256: 'c'.repeat(64) },
    { sizeBytes: 1 },
    { certificateSha256: 'c'.repeat(64) },
  ]) {
    saved = snapshot({
      phase: 'downloaded',
      verified: true,
      path: '/private/new.apk',
      ...extra,
    });
    assert.equal(await native.restore(update), null);
  }
});

test('native download distinguishes expired links and integrity failures', async () => {
  for (const [error, message] of [
    ['UPDATE_LINK_EXPIRED', /链接已失效/],
    ['UPDATE_VERIFY_FAILED', /安装包校验失败/],
  ] as const) {
    const native = createNativeUpdateClient(
      (_, finish) => finish(JSON.stringify({ error })),
      () => snapshot(),
    );
    const controller = new UpdateController(
      port({ download: native.download }),
      () => {},
    );
    await controller.check();
    await controller.download();
    assert.equal(controller.state.phase, 'error');
    assert.match(controller.state.error, message);
  }
});

test('denied install permission retains verified APK and opening settings never installs', async () => {
  let allowed = false,
    opened = 0,
    downloads = 0,
    installs = 0;
  const c = new UpdateController(
    port({
      canInstall: async () => allowed,
      openInstallPermission: async () => {
        opened++;
      },
      download: async () => {
        downloads++;
        return '/private/update.apk';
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
  assert.equal(c.state.phase, 'downloaded');
  assert.equal(c.state.installPermissionNeeded, true);
  assert.equal(installs, 0);
  await c.openInstallPermission();
  assert.equal(opened, 1);
  assert.equal(installs, 0);
  allowed = true;
  await c.refreshInstallPermission();
  assert.equal(c.state.installPermissionNeeded, false);
  assert.equal(installs, 0);
  await c.install();
  assert.equal(installs, 1);
  assert.equal(downloads, 1);
});

test('reopening after completed background download restores APK without another download', async () => {
  let downloads = 0,
    verifies = 0,
    installs = 0;
  const c = new UpdateController(
    port({
      restore: async () => ({
        phase: 'downloaded',
        progress: 100,
        path: '/private/restored.apk',
      }),
      download: async () => {
        downloads++;
        return '/wrong.apk';
      },
      verify: async (_, path) => {
        verifies++;
        assert.equal(path, '/private/restored.apk');
      },
      install: async (_, path) => {
        installs++;
        assert.equal(path, '/private/restored.apk');
      },
    }),
    () => {},
  );
  await c.check();
  assert.equal(c.state.phase, 'downloaded');
  await c.install();
  assert.equal(downloads, 0);
  assert.equal(verifies, 1);
  assert.equal(installs, 1);
});

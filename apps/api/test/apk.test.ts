import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectApk } from '../src/security/apk';
import { signedApk } from './helpers/apk-fixture';
test('APK v2 signature verifies content, signer and binary manifest; tampering is rejected', () => {
  const { bytes, certificate } = signedApk();
  const meta = inspectApk(bytes);
  assert.equal(meta.packageName, 'com.yingke.drama');
  assert.equal(meta.versionCode, 102);
  assert.equal(meta.versionName, '0.1.2');
  assert.equal(meta.minSdk, 23);
  assert.equal(meta.certificateSha256, certificate);
  for (const offset of [50, bytes.length - 30, bytes.length - 5]) {
    const tampered = Buffer.from(bytes);
    tampered[offset] = (tampered[offset] ?? 0) ^ 1;
    assert.throws(() => inspectApk(tampered), { code: 'INVALID_APK' });
  }
  for (const value of [
    Buffer.alloc(0),
    bytes.subarray(0, bytes.length - 1),
    Buffer.concat([bytes, Buffer.from([0])]),
  ])
    assert.throws(() => inspectApk(value), { code: 'INVALID_APK' });
});

test('a valid v2 signature cannot hide an unverified higher signing scheme', () => {
  const { bytes } = signedApk(102, true);
  assert.throws(() => inspectApk(bytes), { code: 'INVALID_APK' });
});

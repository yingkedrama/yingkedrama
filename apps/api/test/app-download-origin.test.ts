import test from 'node:test';
import assert from 'node:assert/strict';
import { appDownloadOrigin } from '../src/services/app-download-origin';

test('APK origin is optional, isolated from media and requires a bare HTTPS origin', () => {
  const previous = process.env.APP_DOWNLOAD_PUBLIC_BASE_URL;
  const media = 'https://media.example.com';
  try {
    delete process.env.APP_DOWNLOAD_PUBLIC_BASE_URL;
    assert.equal(appDownloadOrigin(media), media);
    process.env.APP_DOWNLOAD_PUBLIC_BASE_URL = 'https://download.example.com';
    assert.equal(appDownloadOrigin(media), 'https://download.example.com');
    for (const value of [
      'http://download.example.com',
      'https://user:password@download.example.com',
      'https://download.example.com/path',
      'https://download.example.com/',
      'https://download.example.com?origin=elsewhere',
      'invalid',
    ]) {
      process.env.APP_DOWNLOAD_PUBLIC_BASE_URL = value;
      assert.throws(() => appDownloadOrigin(media), { status: 503 });
    }
  } finally {
    if (previous === undefined) delete process.env.APP_DOWNLOAD_PUBLIC_BASE_URL;
    else process.env.APP_DOWNLOAD_PUBLIC_BASE_URL = previous;
  }
});

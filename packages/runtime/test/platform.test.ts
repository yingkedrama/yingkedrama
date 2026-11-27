import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, rmSync } from 'node:fs';
import { materializePlatformSecrets } from '../src/platform-secrets';
import { vercelClientIp } from '../src/security';

test('Vercel client identity ignores forged public headers and authenticates cross-project proxies', () => {
  const previous = process.env.VERCEL;
  process.env.VERCEL = '1';
  const secret = 'a'.repeat(64);
  try {
    const headers = new Headers({
      'x-forwarded-for': '1.1.1.1',
      'x-gateway-client-ip': '2.2.2.2',
      'x-gateway-secret': 'forged',
      'x-vercel-forwarded-for': '::ffff:c000:201',
    });
    assert.equal(vercelClientIp(headers, secret), '192.0.2.1');
    headers.set('x-gateway-secret', secret);
    assert.equal(vercelClientIp(headers, secret), '2.2.2.2');
    headers.set('x-gateway-client-ip', '1.1.1.1,2.2.2.2');
    assert.throws(() => vercelClientIp(headers, secret));
    headers.delete('x-gateway-secret');
    headers.delete('x-vercel-forwarded-for');
    assert.throws(() => vercelClientIp(headers, secret));
    process.env.VERCEL = '0';
    assert.throws(() => vercelClientIp(headers, secret));
  } finally {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }
});

test('managed runtime secrets are opt-in files with process-only permissions and role isolation', () => {
  const disabled = { MEDIA_KEYRING_JSON: 'secret' };
  assert.equal(materializePlatformSecrets('worker', disabled), undefined);
  const values: NodeJS.ProcessEnv = {
    RUNTIME_SECRETS_FROM_ENV: 'vercel',
    MEDIA_KEYRING_JSON: '{"active":"v1"}',
    GATEWAY_AUTH_SECRET: 'a'.repeat(64),
    ALIPAY_PRIVATE_KEY: 'payment-private',
  };
  const directory = materializePlatformSecrets('worker', values);
  assert.ok(directory);
  try {
    assert.ok(values.MEDIA_KEYRING_FILE);
    assert.equal(
      readFileSync(values.MEDIA_KEYRING_FILE, 'utf8'),
      '{"active":"v1"}',
    );
    assert.equal(statSync(directory).mode & 0o777, 0o700);
    assert.equal(statSync(values.MEDIA_KEYRING_FILE).mode & 0o777, 0o600);
    assert.equal(values.GATEWAY_AUTH_SECRET_FILE, undefined);
    assert.equal(values.ALIPAY_PRIVATE_KEY_FILE, undefined);
    assert.equal(materializePlatformSecrets('worker', values), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const payments: NodeJS.ProcessEnv = {
    RUNTIME_SECRETS_FROM_ENV: 'vercel',
    MEDIA_KEYRING_JSON: 'not-for-payments',
    ALIPAY_PRIVATE_KEY: 'payment-private',
  };
  const paymentsDirectory = materializePlatformSecrets('payments', payments);
  assert.ok(paymentsDirectory);
  try {
    assert.equal(payments.MEDIA_KEYRING_FILE, undefined);
    assert.ok(payments.ALIPAY_PRIVATE_KEY_FILE);
  } finally {
    rmSync(paymentsDirectory, { recursive: true, force: true });
  }
});

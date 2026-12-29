import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query } from '@shortvideo/database';
import {
  closeRuntime,
  connectRuntime,
  digest,
  key,
  redis,
} from '@shortvideo/runtime';
import { createApp } from '../src/app';

test('App and creator login limits leave the email challenge budget available', async (t) => {
  const suffix = randomUUID();
  const email = `limits-${suffix}@example.test`;
  const remoteAddress = `2001:db8:${suffix.slice(0, 4)}:${suffix.slice(4, 8)}::1`;
  const delivered: string[] = [];
  const log = t.mock.method(console, 'warn', (_record: string) => {});
  const app = createApp({
    gateways: {},
    delivery: {
      async send(_kind, identifier) {
        delivered.push(identifier);
      },
    },
  });
  const request = (path: string, body: object) =>
    app.request(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { remoteAddress },
    );
  const credentials = { email, password: 'test-incorrect-password' };
  const login = () =>
    request('/api/v1/auth/login', { ...credentials, deviceLabel: 'App' });
  const creatorLogin = () => request('/api/v1/creator/web/login', credentials);
  const send = (purpose: 'reset' | 'register' = 'reset') =>
    request('/api/v1/auth/challenges', {
      kind: 'email',
      identifier: email,
      purpose,
    });
  const cooldown = key('rate:user:send:' + digest(email));

  async function assertLimited(response: Response, maxWait: number) {
    assert.equal(response.status, 429);
    const body = (await response.json()) as {
      error: { code: string; retryAfter: number };
      requestId: string;
    };
    assert.equal(body.error.code, 'RATE_LIMIT');
    assert.ok(body.error.retryAfter >= 1 && body.error.retryAfter <= maxWait);
    assert.equal(
      response.headers.get('Retry-After'),
      String(body.error.retryAfter),
    );
    assert.equal(response.headers.get('X-Request-Id'), body.requestId);
  }

  await connectRuntime();
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await login()).status, 401);
      assert.equal((await creatorLogin()).status, 401);
    }
    await assertLimited(await login(), 600);

    const batch = await Promise.all(Array.from({ length: 8 }, () => send()));
    assert.equal(batch.filter((response) => response.ok).length, 1);
    for (const response of batch.filter((response) => !response.ok))
      await assertLimited(response, 60);
    assert.deepEqual(delivered, [email]);
    await assertLimited(await send('register'), 60);

    // Expire only the fixture cooldown between admitted requests, leaving the
    // same ten-minute window in effect for all eight messages.
    for (let admitted = 1; admitted < 8; admitted++) {
      await redis.del(cooldown);
      assert.equal((await send()).status, 200);
    }
    await assertLimited(await send(), 600);
    assert.equal(delivered.length, 8);
    assert.deepEqual(
      new Set(
        log.mock.calls.map(
          ({ arguments: [record] }) => JSON.parse(record).limit,
        ),
      ),
      new Set(['email_login', 'email_challenge_cooldown', 'email_challenge']),
    );
    assert.ok(
      log.mock.calls.every(
        ({ arguments: [record] }) => !record.includes(email),
      ),
    );
  } finally {
    try {
      await query('DELETE FROM identity_challenges WHERE identifier=$1', [
        email,
      ]);
    } finally {
      await closeRuntime();
      await pool.end();
    }
  }
});

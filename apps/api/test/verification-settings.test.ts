import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { query, pool, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, env } from '@shortvideo/runtime';
import { Hono } from 'hono';
import type {
  VerificationSettingsItem,
  UserTokens,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth, login, logout } from '../src/services/auth';
import { ApiError } from '../src/errors';
import { adminVerificationSettings } from '../src/routes/verification-settings';
import type { Variables } from '../src/routes/admin';

test('admin channels route account verification and keep provider secrets private', async (t) => {
  await connectRuntime();
  await initializeAuth();
  const app = createApp({ gateways: {} });
  const admin = await login(
    env.ADMIN_USERNAME,
    env.ADMIN_PASSWORD,
    'verification-settings-test',
  );
  const adminPath = '/admin/api/v1/verification-settings';
  const authPath = '/api/v1/auth';
  const accountSid = 'AC' + 'a'.repeat(32);
  const serviceSid = 'VA' + 'b'.repeat(32);
  const verificationSid = 'VE' + 'c'.repeat(32);
  const secret = 're_fixture_hidden_key';
  const twilioSecret = 'fixture_hidden_twilio_token';
  const email = randomUUID() + '@example.test';
  const testEmail = 'test-' + email;
  const phone = '+86138' + randomInt(10000000, 100000000);
  const users: string[] = [];
  const requestIds: string[] = [];
  const requests: {
    url: string;
    body: string | URLSearchParams | undefined;
  }[] = [];
  const original = await query<{
    channel: string;
    provider: string;
    fields: unknown;
    encrypted_secret: unknown;
    enabled: boolean;
    row_version: string;
    updated_at: Date;
  }>('SELECT * FROM verification_channels');
  const send = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, options: RequestInit) => {
      const body =
        typeof options.body === 'string' ||
        options.body instanceof URLSearchParams
          ? options.body
          : undefined;
      requests.push({ url, body });
      if (url === 'https://api.resend.com/emails') {
        assert.equal(
          new Headers(options.headers).get('Authorization'),
          'Bearer ' + secret,
        );
        return Response.json({ id: randomUUID() });
      }
      if (
        url ===
        'https://verify.twilio.com/v2/Services/' + serviceSid + '/Verifications'
      )
        return Response.json({ sid: verificationSid, status: 'pending' });
      if (url.endsWith('/' + verificationSid))
        return Response.json(
          { error: 'fixture feedback service unavailable' },
          { status: 503 },
        );
      assert.fail('Unexpected external request');
    },
  );
  const request = async (
    path: string,
    method = 'GET',
    body?: unknown,
    authorized = true,
    override: HeadersInit = {},
  ) => {
    const headers = new Headers(
      authorized
        ? {
            cookie: 'yk_admin=' + admin.token,
            origin: env.ADMIN_ORIGIN,
            'x-csrf-token': admin.session.csrfToken,
          }
        : {},
    );
    if (body !== undefined) headers.set('content-type', 'application/json');
    new Headers(override).forEach((value, name) => headers.set(name, value));
    const response = await app.request(path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const requestId = response.headers.get('x-request-id');
    if (requestId) requestIds.push(requestId);
    return response;
  };
  try {
    await query(
      "DELETE FROM verification_channels WHERE channel IN ('email', 'china-sms')",
    );
    assert.equal(
      (await request(adminPath, 'GET', undefined, false)).status,
      401,
    );
    const operator = new Hono<{ Variables: Variables }>();
    operator.use('*', async (c, next) => {
      c.set('session', {
        ...admin.session,
        actor: { ...admin.session.actor, role: 'operator' },
      });
      await next();
    });
    operator.route('/', adminVerificationSettings);
    operator.onError((error, c) =>
      c.json({ denied: true }, error instanceof ApiError ? error.status : 500),
    );
    for (const [method, path] of [
      ['GET', '/'],
      ['PUT', '/email'],
      ['POST', '/email/test'],
    ] as const)
      assert.equal((await operator.request(path, { method })).status, 403);
    const input = {
      rowVersion: '0',
      provider: 'resend',
      fields: { from: 'login@example.test' },
      enabled: false,
      secret,
    };
    assert.equal(
      (
        await request(adminPath + '/email', 'PUT', input, true, {
          'x-csrf-token': '',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(adminPath + '/email', 'PUT', input, true, {
          origin: 'https://example.invalid',
        })
      ).status,
      403,
    );

    const first = await Promise.all([
      request(adminPath + '/email', 'PUT', input),
      request(adminPath + '/email', 'PUT', input),
    ]);
    const results = await Promise.all(
      first.map(async (r) => ({ status: r.status, data: await r.json() })),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const draft = results.find((r) => r.status === 200)
      ?.data as VerificationSettingsItem;
    assert.equal(draft.rowVersion, '1');
    assert.equal(draft.configured, true);
    assert.equal(draft.enabled, false);
    assert.doesNotMatch(JSON.stringify(draft), /fixture_hidden/);
    assert.doesNotMatch(
      JSON.stringify(
        await query(
          'SELECT encrypted_secret FROM verification_channels WHERE channel=$1',
          ['email'],
        ),
      ),
      /fixture_hidden/,
    );
    assert.equal(
      (
        await request(adminPath + '/email/test', 'POST', {
          rowVersion: '0',
          recipient: testEmail,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await request(adminPath + '/email/test', 'POST', {
          rowVersion: draft.rowVersion,
          recipient: testEmail,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request(adminPath + '/email/test', 'POST', {
          rowVersion: draft.rowVersion,
          recipient: testEmail,
        })
      ).status,
      429,
    );
    assert.deepEqual(
      await query('SELECT id FROM identity_challenges WHERE identifier=$1', [
        testEmail,
      ]),
      [],
    );

    const registerChallenge = {
      kind: 'email',
      identifier: email,
      purpose: 'register',
    };
    assert.equal(
      (
        await request(
          authPath + '/challenges',
          'POST',
          { ...registerChallenge, identifier: 'disabled-' + email },
          false,
        )
      ).status,
      503,
    );
    assert.equal(requests.length, 1);
    const enabled = await request(adminPath + '/email', 'PUT', {
      rowVersion: draft.rowVersion,
      provider: 'resend',
      fields: input.fields,
      enabled: true,
    });
    assert.equal(enabled.status, 200);
    const challenge = await request(
      authPath + '/challenges',
      'POST',
      registerChallenge,
      false,
    );
    assert.equal(challenge.status, 200);
    const { challengeId } = (await challenge.json()) as { challengeId: string };
    const deliveredEmail = JSON.parse(String(requests.at(-1)?.body)) as {
      to: string[];
      text: string;
    };
    assert.deepEqual(deliveredEmail.to, [email]);
    const registered = await request(
      authPath + '/register',
      'POST',
      {
        challengeId,
        code: deliveredEmail.text.match(/\d{6}/)?.[0],
        password: 'test-verification-password',
        displayName: '验证码集成测试',
      },
      false,
    );
    assert.equal(registered.status, 201);
    users.push(((await registered.json()) as UserTokens).user.id);

    assert.equal(
      (
        await request(adminPath + '/china-sms', 'PUT', {
          rowVersion: '0',
          provider: 'twilio-verify',
          enabled: true,
          fields: { accountSid, serviceSid },
          secret: twilioSecret,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request(adminPath + '/china-sms/test', 'POST', {
          rowVersion: '1',
          recipient: '+12025550123',
        })
      ).status,
      400,
    );
    const sms = await request(
      authPath + '/challenges',
      'POST',
      { kind: 'phone', identifier: phone, purpose: 'login' },
      false,
    );
    assert.equal(sms.status, 200);
    const code = new URLSearchParams(requests.at(-1)?.body).get('CustomCode');
    assert.match(code ?? '', /^\d{6}$/);
    const smsChallenge = (await sms.json()) as { challengeId: string };
    const invalid = code === '000000' ? '000001' : '000000';
    assert.equal(
      (
        await request(
          authPath + '/phone',
          'POST',
          { challengeId: smsChallenge.challengeId, code: invalid },
          false,
        )
      ).status,
      400,
    );
    assert.equal(requests.length, 3);
    const loggedIn = await request(
      authPath + '/phone',
      'POST',
      { challengeId: smsChallenge.challengeId, code },
      false,
    );
    assert.equal(loggedIn.status, 200);
    users.push(((await loggedIn.json()) as UserTokens).user.id);
    assert.equal(
      new URLSearchParams(requests.at(-1)?.body).get('Status'),
      'approved',
    );
    assert.equal(send.mock.callCount(), 4);

    const settings = await request(adminPath);
    assert.equal(settings.status, 200);
    assert.equal(settings.headers.get('cache-control'), 'no-store');
    const audit = await query(
      'SELECT changes FROM admin_audit_logs WHERE request_id=ANY($1::text[])',
      [requestIds],
    );
    assert.equal(audit.length, 4);
    assert.doesNotMatch(
      JSON.stringify([await settings.json(), audit]),
      /fixture_hidden/,
    );
    assert.ok(!JSON.stringify(audit).includes(testEmail));
  } finally {
    try {
      await logout(admin.token);
      await transaction(async (db) => {
        await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
        await db.query(
          'DELETE FROM identity_challenges WHERE identifier=ANY($1::text[])',
          [[email, testEmail, 'disabled-' + email, phone]],
        );
        await db.query(
          'DELETE FROM admin_audit_logs WHERE request_id=ANY($1::text[])',
          [requestIds],
        );
        await db.query(
          "DELETE FROM verification_channels WHERE channel IN ('email', 'china-sms')",
        );
        for (const row of original.filter(
          ({ channel }) => channel !== 'international-sms',
        ))
          await db.query(
            'INSERT INTO verification_channels(channel,provider,fields,encrypted_secret,enabled,row_version,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [
              row.channel,
              row.provider,
              row.fields,
              row.encrypted_secret,
              row.enabled,
              row.row_version,
              row.updated_at,
            ],
          );
      });
    } finally {
      await closeRuntime();
      await pool.end();
    }
  }
});

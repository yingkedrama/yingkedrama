import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { proxy } from '../src/lib/proxy';

test('BFF accepts managed ingress, preserves independent client identity and rejects forged headers or missing platform IP', async () => {
  const fields = [
    'VERCEL',
    'NODE_ENV',
    'GATEWAY_AUTH_SECRET',
    'GATEWAY_AUTH_SECRET_FILE',
    'API_INTERNAL_URL',
  ] as const;
  const previous = Object.fromEntries(
    fields.map((name) => [name, process.env[name]]),
  );
  const originalFetch = globalThis.fetch;
  const captured: Headers[] = [];
  const secret = 'a'.repeat(64);
  try {
    Object.assign(process.env, {
      VERCEL: '1',
      NODE_ENV: 'production',
      GATEWAY_AUTH_SECRET: secret,
      API_INTERNAL_URL: 'https://api.example.invalid',
    });
    delete process.env.GATEWAY_AUTH_SECRET_FILE;
    globalThis.fetch = async (_input, init) => {
      captured.push(new Headers(init?.headers));
      return Response.json({ ok: true });
    };
    for (const ip of ['192.0.2.1', '2001:db8::2']) {
      const request = new NextRequest(
        'https://admin.example.invalid/api/app/categories',
        {
          headers: {
            'x-vercel-forwarded-for': ip,
            'x-forwarded-for': '1.1.1.1',
            'x-gateway-client-ip': '2.2.2.2',
            'x-gateway-secret': 'forged',
          },
        },
      );
      assert.equal((await proxy(request, ['categories'], false)).status, 200);
      assert.equal(captured.at(-1)?.get('x-gateway-client-ip'), ip);
      assert.equal(captured.at(-1)?.get('x-gateway-secret'), secret);
      assert.equal(captured.at(-1)?.get('x-forwarded-for'), null);
    }
    assert.equal(
      (
        await proxy(
          new NextRequest('https://admin.example.invalid/api/app/categories'),
          ['categories'],
          false,
        )
      ).status,
      503,
    );
    process.env.VERCEL = '0';
    assert.equal(
      (
        await proxy(
          new NextRequest('https://admin.example.invalid/api/app/categories'),
          ['categories'],
          false,
        )
      ).status,
      403,
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of fields) {
      if (previous[name] === undefined) delete process.env[name];
      else Reflect.set(process.env, name, previous[name]);
    }
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import server from '../server';
import { redis, key, digest, closeRuntime } from '@shortvideo/runtime';
import { pool } from '@shortvideo/database';

test('Vercel API preserves client budgets and durably accepts cold-start notifications without Redis', async () => {
  const fields = [
    'VERCEL',
    'NODE_ENV',
    'STRIPE_ACCOUNT_ID',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'PAYMENT_PUBLIC_BASE_URL',
  ];
  const previous = Object.fromEntries(
    fields.map((name) => [name, process.env[name]]),
  );
  const eventId = 'evt_' + randomUUID();
  const webhookSecret = 'whsec_' + randomUUID();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    STRIPE_ACCOUNT_ID: 'acct_vercel_local',
    STRIPE_SECRET_KEY: 'sk_test_vercel_local',
    STRIPE_WEBHOOK_SECRET: webhookSecret,
    PAYMENT_PUBLIC_BASE_URL: 'https://payments.example.invalid',
  });
  process.env.VERCEL = '1';
  const secret = readFileSync(
    process.env.GATEWAY_AUTH_SECRET_FILE ?? '',
    'utf8',
  ).trim();
  const addresses = ['192.0.2.41', '2001:db8::42', '192.0.2.43'];
  try {
    // Cold-start notification verification and durable acceptance must not need Redis.
    redis.disconnect();
    const raw = JSON.stringify({
      id: eventId,
      type: 'payment_intent.succeeded',
      livemode: false,
      data: {
        object: { id: 'pi_vercel_local', metadata: { orderId: randomUUID() } },
      },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', webhookSecret)
      .update(timestamp + '.' + raw)
      .digest('hex');
    const notification = await server.request(
      'https://api.example.invalid/payments/hooks/stripe',
      {
        method: 'POST',
        headers: {
          'x-vercel-forwarded-for': '192.0.2.40',
          'stripe-signature': 't=' + timestamp + ',v1=' + signature,
        },
        body: raw,
      },
    );
    assert.equal(notification.status, 200);
    assert.equal(
      (
        await pool.query('SELECT status FROM payment_inbox WHERE event_id=$1', [
          eventId,
        ])
      ).rows[0]?.status,
      'pending',
    );
    await closeRuntime();
    assert.equal(
      (await server.request('https://api.example.invalid/health')).status,
      200,
    );
    assert.equal(
      (await server.request('https://api.example.invalid/api/v1/categories'))
        .status,
      503,
    );
    for (const address of addresses.slice(0, 2)) {
      const response = await server.request(
        'https://api.example.invalid/api/v1/categories',
        {
          headers: {
            'x-vercel-forwarded-for': address,
            'x-forwarded-for': '203.0.113.66',
            'x-gateway-client-ip': '203.0.113.67',
            'x-gateway-secret': 'forged',
          },
        },
      );
      assert.equal(response.status, 200);
      assert.equal(await redis.get(key('rate:public:' + digest(address))), '1');
    }
    const forwarded = await server.request(
      'https://api.example.invalid/api/v1/categories',
      {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.20',
          'x-gateway-client-ip': addresses[2] ?? '',
          'x-gateway-secret': secret,
        },
      },
    );
    assert.equal(forwarded.status, 200);
    assert.equal(
      await redis.get(key('rate:public:' + digest(addresses[2] ?? ''))),
      '1',
    );
    assert.equal(
      await redis.get(key('rate:public:' + digest('203.0.113.66'))),
      null,
    );
    assert.equal(
      await redis.get(key('rate:public:' + digest('203.0.113.67'))),
      null,
    );
  } finally {
    for (const name of fields) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    await pool.query('DELETE FROM payment_inbox WHERE event_id=$1', [eventId]);
    await closeRuntime();
    await pool.end();
  }
});

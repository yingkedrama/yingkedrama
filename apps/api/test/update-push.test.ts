import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  createUpdatePushSender,
  updatePushConfiguration,
} from '../src/adapters/update-push';

const config = {
  appId: 'test_getui_application',
  appKey: 'test_getui_app_key',
  masterSecret: 'test_server_secret_only',
};
const message = {
  requestId: randomUUID().replaceAll('-', ''),
  releaseId: randomUUID(),
  versionCode: 124,
  versionName: '0.1.24',
};
const auth = (value = 'test_token') =>
  Response.json({
    code: 0,
    data: { token: value, expire_time: String(Date.now() + 3600000) },
  });
const accepted = () =>
  Response.json({ code: 0, data: { taskid: 'RASA_test_124' } });

test('Vercel directly authenticates and sends a fixed update notification; concurrent requests share auth', async () => {
  let authentications = 0,
    deliveries = 0;
  const send = createUpdatePushSender(
    async (url, init) => {
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.method, 'POST');
      assert.ok(init?.signal);
      const body = JSON.parse(String(init?.body));
      if (String(url).endsWith('/auth')) {
        authentications++;
        assert.equal(
          url,
          'https://restapi.getui.com/v2/' + config.appId + '/auth',
        );
        assert.equal(body.appkey, config.appKey);
        assert.equal(
          body.sign,
          createHash('sha256')
            .update(config.appKey + body.timestamp + config.masterSecret)
            .digest('hex'),
        );
        return auth();
      }
      deliveries++;
      assert.equal(
        url,
        'https://restapi.getui.com/v2/' + config.appId + '/push/all',
      );
      assert.equal(new Headers(init?.headers).get('token'), 'test_token');
      assert.deepEqual(body, {
        request_id: message.requestId,
        group_name: 'HulaHoopAppUpdates',
        audience: 'all',
        settings: { ttl: 86400000 },
        push_message: {
          notification: {
            title: '呼拉圈发现新版本',
            body: '版本 0.1.24 已发布，点击查看更新。',
            click_type: 'payload',
            payload: JSON.stringify({
              type: 'app_update',
              channel: 'direct_android',
              releaseId: message.releaseId,
              versionCode: 124,
            }),
          },
        },
      });
      assert.ok(!String(init?.body).includes(config.masterSecret));
      return accepted();
    },
    () => config,
  );
  assert.deepEqual(
    await Promise.all([send(message), send(message), send(message)]),
    Array(3).fill('RASA_test_124'),
  );
  assert.equal(authentications, 1);
  assert.equal(deliveries, 3);
  await send(message);
  assert.equal(authentications, 1);
});

test('expired token refreshes once with the same request ID; credential changes invalidate cache', async () => {
  let current = config,
    authCount = 0,
    deliveries = 0;
  const send = createUpdatePushSender(
    async (url, init) => {
      if (String(url).endsWith('/auth')) return auth('token_' + ++authCount);
      assert.equal(
        JSON.parse(String(init?.body)).request_id,
        message.requestId,
      );
      deliveries++;
      if (deliveries === 1)
        return Response.json({ code: 10001 }, { status: 401 });
      return accepted();
    },
    () => current,
  );
  await send(message);
  assert.equal(authCount, 2);
  assert.equal(deliveries, 2);
  current = { ...config, masterSecret: 'rotated_server_secret' };
  await send(message);
  assert.equal(authCount, 3);
});

test('ambiguous, failed and oversized responses do not retry or expose credentials', async () => {
  for (const response of [
    () => Response.json({ code: 500, msg: config.masterSecret }),
    () => Response.json({ code: 0, data: { taskid: '../invalid' } }),
    () => Response.json({ code: 0, data: { taskid: 'x'.repeat(9000) } }),
    () => new Response('not json'),
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://untrusted.test' },
      }),
    () => {
      throw new Error(config.masterSecret);
    },
  ]) {
    let deliveries = 0;
    const send = createUpdatePushSender(
      async (url) => {
        if (String(url).endsWith('/auth')) return auth();
        deliveries++;
        return response();
      },
      () => config,
    );
    await assert.rejects(send(message), {
      message: 'UPDATE_PUSH_DELIVERY_FAILED',
    });
    assert.equal(deliveries, 1);
  }
  let authCount = 0;
  const unavailable = createUpdatePushSender(
    async () => {
      authCount++;
      throw new Error(config.masterSecret);
    },
    () => config,
  );
  await Promise.all(
    [1, 2, 3].map(() =>
      assert.rejects(unavailable(message), {
        message: 'UPDATE_PUSH_DELIVERY_FAILED',
      }),
    ),
  );
  await assert.rejects(unavailable(message));
  assert.equal(authCount, 1);
  let count = 0;
  const invalidToken = createUpdatePushSender(
    async () => {
      count++;
      return Response.json({
        code: 0,
        data: { token: 'bad\r\nheader', expire_time: Date.now() + 3600000 },
      });
    },
    () => config,
  );
  await assert.rejects(invalidToken(message));
  assert.equal(count, 1);
  const invalidMessage = createUpdatePushSender(
    async () => {
      throw new Error('must not send');
    },
    () => config,
  );
  await assert.rejects(invalidMessage({ ...message, versionCode: -1 }));
});

test('legacy UniCloud configuration cannot activate or become a fallback transport', async (t) => {
  const fields = [
    'GETUI_APP_ID',
    'GETUI_APP_KEY',
    'GETUI_MASTER_SECRET',
    'UPDATE_PUSH_ENDPOINT',
    'UPDATE_PUSH_SECRET',
  ];
  const before = new Map(fields.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  for (const key of fields) delete process.env[key];
  process.env.UPDATE_PUSH_ENDPOINT = 'https://unicloud.example.test';
  process.env.UPDATE_PUSH_SECRET = 'legacy-secret-'.repeat(4);
  assert.equal(updatePushConfiguration(), null);
  const send = createUpdatePushSender(async () => {
    throw new Error('must not call any endpoint');
  });
  await assert.rejects(send(message), {
    message: 'UPDATE_PUSH_NOT_CONFIGURED',
  });
  process.env.GETUI_APP_ID = config.appId;
  process.env.GETUI_APP_KEY = config.appKey;
  process.env.GETUI_MASTER_SECRET = config.masterSecret;
  assert.deepEqual(updatePushConfiguration(), config);
  process.env.GETUI_APP_ID = 'https://untrusted.test';
  assert.equal(updatePushConfiguration(), null);
});

test('slow auth and refresh share a single deadline, preserving the original request ID', async (t) => {
  let elapsed = 0;
  const timeouts: number[] = [],
    requests: string[] = [];
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  const send = createUpdatePushSender(
    async (url, init) => {
      if (String(url).endsWith('/auth')) {
        elapsed += 8_000;
        return auth();
      }
      requests.push(JSON.parse(String(init?.body)).request_id);
      if (requests.length === 1) {
        elapsed += 7_000;
        return Response.json({ code: 10001 }, { status: 401 });
      }
      return accepted();
    },
    () => config,
  );
  assert.equal(await send(message), 'RASA_test_124');
  assert.deepEqual(timeouts, [11_000, 11_000, 9_000, 1_000]);
  assert.deepEqual(requests, [message.requestId, message.requestId]);
});

test('deadline reached after refresh prevents another send', async (t) => {
  let elapsed = 0,
    deliveries = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const warn = t.mock.method(console, 'warn', () => {});
  const send = createUpdatePushSender(
    async (url) => {
      elapsed += 8_000;
      if (String(url).endsWith('/auth')) return auth();
      deliveries++;
      return Response.json({ code: 10001 }, { status: 401 });
    },
    () => config,
  );
  await assert.rejects(send(message), {
    message: 'UPDATE_PUSH_DELIVERY_FAILED',
  });
  assert.equal(deliveries, 1);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [['UPDATE_PUSH_FAILED', 'send', 'timeout']],
  );
});

test('concurrent expired tokens can share a refresh with little time left', async (t) => {
  let elapsed = 0,
    authentications = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const send = createUpdatePushSender(
    async (url, init) => {
      if (String(url).endsWith('/auth')) {
        const value = ++authentications;
        if (value === 1) elapsed = 7_000;
        await new Promise<void>((resolve) => setImmediate(resolve));
        return auth('token_' + value);
      }
      if (new Headers(init?.headers).get('token') === 'token_1') {
        elapsed = 16_000;
        return Response.json({ code: 10001 }, { status: 401 });
      }
      return accepted();
    },
    () => config,
  );
  const results = await Promise.all([
    send(message),
    send({ ...message, requestId: randomUUID().replaceAll('-', '') }),
  ]);
  assert.deepEqual(results, ['RASA_test_124', 'RASA_test_124']);
  assert.equal(authentications, 2);
});

test('authentication and delivery failures log fixed labels without retrying ambiguous requests', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const stage of ['auth', 'send']) {
    for (const [kind, failure] of [
      ['timeout', new DOMException(config.masterSecret, 'TimeoutError')],
      [
        'connect_timeout',
        new TypeError(config.appKey, {
          cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
        }),
      ],
      ['dns', new TypeError(config.appKey, { cause: { code: 'ENOTFOUND' } })],
      [
        'network',
        new TypeError(config.appKey, { cause: { code: config.masterSecret } }),
      ],
      ['http_error', new Response(config.appKey, { status: 502 })],
      [
        'provider_rejected',
        Response.json({ code: 500, msg: config.masterSecret }),
      ],
      ['invalid_response', new Response(config.masterSecret)],
    ] as const) {
      let attempts = 0;
      const send = createUpdatePushSender(
        async (url) => {
          if (stage === 'send' && String(url).endsWith('/auth')) return auth();
          attempts++;
          if (failure instanceof Response) return failure;
          throw failure;
        },
        () => config,
      );
      await assert.rejects(send(message), {
        message: 'UPDATE_PUSH_DELIVERY_FAILED',
      });
      assert.equal(attempts, 1);
      assert.deepEqual(warn.mock.calls.at(-1)?.arguments, [
        'UPDATE_PUSH_FAILED',
        stage,
        kind,
      ]);
    }
  }
  assert.equal(warn.mock.callCount(), 14);
});

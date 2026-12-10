import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac, randomUUID } from 'node:crypto';
import {
  sendUpdatePush,
  updatePushConfiguration,
} from '../src/adapters/update-push';
const { handleUpdatePush } = createRequire(import.meta.url)(
  '../../../infra/unipush/app-update-relay/index.js',
) as {
  handleUpdatePush(
    event: Record<string, unknown>,
    manager: { sendMessage(input: Record<string, unknown>): Promise<unknown> },
    secret: string,
    now?: number,
  ): Promise<{ statusCode: number; body: string }>;
};
const secret = 'test-secret-'.repeat(4);
const message = {
  requestId: randomUUID().replaceAll('-', ''),
  releaseId: randomUUID(),
  versionCode: 123,
  versionName: '0.1.23',
};
function event(input: unknown = message, now = Date.now()) {
  const body = JSON.stringify(input),
    timestamp = String(now);
  return {
    httpMethod: 'POST',
    body,
    headers: {
      'X-Hula-Update-Timestamp': timestamp,
      'X-Hula-Update-Signature': createHmac('sha256', secret)
        .update(timestamp + '.' + body)
        .digest('hex'),
    },
  };
}
test('authenticated relay broadcasts fixed update hint and adapter validates receipt', async (t) => {
  const old = {
    endpoint: process.env.UPDATE_PUSH_ENDPOINT,
    secret: process.env.UPDATE_PUSH_SECRET,
  };
  process.env.UPDATE_PUSH_ENDPOINT = 'https://relay.example.test/update';
  process.env.UPDATE_PUSH_SECRET = secret;
  t.after(() => {
    for (const [key, value] of Object.entries({
      UPDATE_PUSH_ENDPOINT: old.endpoint,
      UPDATE_PUSH_SECRET: old.secret,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let calls = 0;
  const manager = {
    sendMessage: async (input: Record<string, unknown>) => {
      calls++;
      assert.equal(input.request_id, message.requestId);
      assert.equal(input.force_notification, true);
      assert.equal(input.push_clientid, undefined);
      assert.equal(input.open_url, undefined);
      assert.deepEqual(input.payload, {
        type: 'app_update',
        channel: 'direct_android',
        releaseId: message.releaseId,
        versionCode: 123,
      });
      return { errCode: 0, data: { $taskid: 'RASA_test_123' } };
    },
  };
  const request: typeof fetch = async (_url, init) => {
    assert.equal(init?.redirect, 'error');
    const result = await handleUpdatePush(
      { httpMethod: init?.method, body: init?.body, headers: init?.headers },
      manager,
      secret,
    );
    return new Response(result.body, { status: result.statusCode });
  };
  assert.equal(await sendUpdatePush(message, request), 'RASA_test_123');
  assert.equal(calls, 1);
  const now = Date.now();
  for (const input of [
    { ...event(), httpMethod: 'GET' },
    { ...event(), body: '{}' },
    event(message, now - 300001),
    event({ ...message, url: 'https://evil.test' }),
    event({ ...message, push_clientid: 'victim' }),
    event({ ...message, versionCode: -1 }),
    { ...event(), isBase64Encoded: true },
  ])
    assert.notEqual(
      (await handleUpdatePush(input, manager, secret, now)).statusCode,
      200,
    );
  assert.equal(calls, 1);
  const failed = await handleUpdatePush(
    event(),
    {
      sendMessage: async () => {
        throw new Error(secret);
      },
    },
    secret,
  );
  assert.equal(failed.statusCode, 502);
  assert.doesNotMatch(failed.body, /test-secret/);
  for (const receipt of [
    { ok: true, taskId: '../secret' },
    { ok: false },
    { ok: true, taskId: 'x'.repeat(9000) },
  ]) {
    await assert.rejects(
      sendUpdatePush(message, async () => Response.json(receipt)),
    );
  }
  process.env.UPDATE_PUSH_ENDPOINT = 'http://relay.example.test';
  assert.equal(updatePushConfiguration(), null);
  await assert.rejects(sendUpdatePush(message, request));
  assert.equal(calls, 1);
});

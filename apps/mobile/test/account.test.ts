import { installCredentialStore } from '../common/credentials';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  service,
  accountSession,
  clearAccount,
  account,
  apiBase,
  community,
  openPlayer,
  takePlayerDetail,
  NetworkError,
} from '../common/api';
import type { AccountSession } from '../common/api';
import type { Detail } from '../common/types';
import { checkPayment, retryPayment } from '../common/payment-order';
const storage = new Map<string, unknown>();
installCredentialStore({
  get: (key) => String(storage.get(key) ?? ''),
  set: (key, value) => {
    storage.set(key, value);
    return true;
  },
  remove: (key) => {
    storage.delete(key);
    return true;
  },
});

let handler: (r: TestRequest) => void = () => {};
let upload: (r: TestUpload) => void = () => {};
let navigate: (url: string) => void = () => {};
globalThis.uni = {
  getStorageSync: (key) => storage.get(key),
  setStorageSync: (key, value) => {
    storage.set(key, value);
  },
  removeStorageSync: (key) => {
    storage.delete(key);
  },
  request: (r) => handler(r),
  uploadFile: (r) => upload(r),
  navigateTo: ({ url }) => navigate(url),
};
const session = (n: string): AccountSession => ({
  accessToken: 'access-' + n,
  refreshToken: 'refresh-' + n,
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: 'user',
    displayName: '用户',
    kind: 'registered',
    email: 'user@example.test',
    hasPassword: true,
  },
});
test('email challenges expose the server retry time on rate limits', async () => {
  handler = (request) => {
    assert.ok(request.url.endsWith('/auth/challenges'));
    request.success({
      statusCode: 429,
      data: { error: { code: 'RATE_LIMIT', retryAfter: 47 } },
    });
  };
  await assert.rejects(
    account.emailChallenge('user@example.test', 'reset'),
    (error: unknown) =>
      error instanceof NetworkError &&
      error.status === 429 &&
      error.retryAfter === 47,
  );
});
test('a cancelled checkout can reopen the same ZPAY order when its first lookup finds no transaction', async () => {
  storage.set('yingke.session', JSON.stringify(session('checkout')));
  const order = {
    id: 'original-order',
    status: 'pending',
    method: 'zpay_alipay',
  };
  const path = '/commerce/orders/' + order.id;
  const checkout = {
    kind: 'redirect',
    url: 'https://zpayz.cn/submit.php?fixture=1',
  };
  const calls: string[] = [];
  handler = (request) => {
    assert.equal(request.header.Authorization, 'Bearer access-checkout');
    calls.push(request.method + ' ' + request.url.slice(apiBase().length));
    if (request.url.endsWith(path))
      request.success({ statusCode: 200, data: order });
    else if (request.url.endsWith(path + '/reconcile'))
      request.success({
        statusCode: 502,
        data: { error: { code: 'ZPAY_ORDER_NOT_FOUND' } },
      });
    else if (request.url.endsWith(path + '/checkout'))
      request.success({ statusCode: 200, data: checkout });
    else assert.fail('Unexpected payment request');
  };
  assert.deepEqual(await checkPayment(order.id), order);
  assert.deepEqual(await retryPayment(order.id), { checkout, order: null });
  assert.deepEqual(calls, [
    'GET ' + path,
    'POST ' + path + '/reconcile',
    'POST ' + path + '/checkout',
  ]);
});
test('checkout retry reads the latest order when resuming is rejected', async () => {
  storage.set('yingke.session', JSON.stringify(session('checkout')));
  let status = 'paid';
  handler = (request) => {
    if (request.url.endsWith('/commerce/orders/original-order/checkout'))
      request.success({
        statusCode: 409,
        data: { error: { code: 'ORDER_EXPIRED' } },
      });
    else {
      assert.ok(request.url.endsWith('/commerce/orders/original-order'));
      assert.equal(request.method, 'GET');
      request.success({
        statusCode: 200,
        data: { id: 'original-order', status },
      });
    }
  };
  assert.equal((await retryPayment('original-order')).order?.status, 'paid');
  status = 'cancelled';
  assert.equal(
    (await retryPayment('original-order')).order?.status,
    'cancelled',
  );
  status = 'pending';
  assert.equal((await retryPayment('original-order')).order?.status, 'expired');
});
test('player gets the matching detail once without serializing it in navigation', () => {
  const detail: Detail = {
    drama: {
      id: 'drama',
      title: 'Local fixture',
      summary: '',
      categoryId: null,
      categoryName: null,
      coverUrl: null,
      episodeCount: 1,
      publishedCount: 1,
    },
    episodes: [
      {
        id: 'episode',
        dramaId: 'drama',
        title: '',
        episodeNo: 1,
        accessPolicy: 'free',
        durationMs: 9000,
      },
    ],
  };
  let route = '';
  navigate = (url) => {
    route = url;
  };
  openPlayer('drama', 'episode', detail);
  const params = new URL(route, 'https://app.example.test').searchParams;
  assert.deepEqual([...params.keys()], ['dramaId', 'episodeId', 'entry']);
  const id = params.get('entry') ?? '';
  assert.ok(id);
  assert.equal(takePlayerDetail('unrelated-navigation', 'drama'), null);
  assert.equal(takePlayerDetail(id, 'drama'), detail);
  assert.equal(takePlayerDetail(id, 'drama'), null);
});
test('avatar uploads use the account refresh flow and update the saved profile', async () => {
  storage.set('yingke.session', JSON.stringify(session('avatar-old')));
  const sent: string[] = [];
  handler = (r) => {
    assert.ok(r.url.endsWith('/auth/refresh'));
    r.success({ statusCode: 200, data: session('avatar-new') });
  };
  upload = (r) => {
    assert.ok(r.url.endsWith('/auth/avatar'));
    assert.equal(r.name, 'avatar');
    assert.equal(r.filePath, '/temporary/avatar.jpg');
    sent.push(r.header.Authorization ?? '');
    if (sent.length === 1)
      r.success({
        statusCode: 401,
        data: '{"error":{"code":"SESSION_EXPIRED"}}',
      });
    else r.success({ statusCode: 200, data: '{"avatarId":"avatar-new"}' });
  };
  assert.equal(
    await account.replaceAvatar('/temporary/avatar.jpg', 'user'),
    'avatar-new',
  );
  assert.deepEqual(sent, [
    'Bearer access-avatar-old',
    'Bearer access-avatar-new',
  ]);
  assert.equal(accountSession()?.user.avatarId, 'avatar-new');
  await assert.rejects(account.replaceAvatar('/temporary/avatar.jpg', 'other'));
  await clearAccount();
});
test('concurrent and late 401 responses share rotation without replaying the old refresh token', async () => {
  storage.set('yingke.session', JSON.stringify(session('old')));
  let refreshes = 0;
  const originals: TestRequest[] = [];
  handler = (r) => {
    if (r.url.endsWith('/auth/refresh')) {
      refreshes++;
      queueMicrotask(() =>
        r.success({ statusCode: 200, data: session('new') }),
      );
    } else if (r.header.Authorization === 'Bearer access-old')
      originals.push(r);
    else queueMicrotask(() => r.success({ statusCode: 200, data: [] }));
  };
  const first = service.library(),
    second = service.history(),
    late = service.library();
  await new Promise((r) => setImmediate(r));
  assert.equal(originals.length, 3);
  originals[0]?.success({
    statusCode: 401,
    data: { error: { code: 'SESSION_EXPIRED', message: 'expired' } },
  });
  originals[1]?.success({
    statusCode: 401,
    data: { error: { code: 'SESSION_EXPIRED', message: 'expired' } },
  });
  await Promise.all([first, second]);
  originals[2]?.success({
    statusCode: 401,
    data: { error: { code: 'SESSION_EXPIRED', message: 'expired' } },
  });
  await late;
  assert.equal(refreshes, 1);
  assert.equal(accountSession()?.refreshToken, 'refresh-new');
});
test('logout while refresh is pending never reinstalls a signed-in account or creates a guest silently', async () => {
  storage.set('yingke.session', JSON.stringify(session('old')));
  let refreshRequest: TestRequest | undefined;
  handler = (r) => {
    if (r.url.endsWith('/auth/refresh')) refreshRequest = r;
    else
      queueMicrotask(() =>
        r.success({ statusCode: 401, data: { error: { message: 'expired' } } }),
      );
  };
  const result = service.library();
  const rejected = assert.rejects(result);
  await new Promise((r) => setImmediate(r));
  assert.ok(refreshRequest);
  clearAccount();
  refreshRequest.success({ statusCode: 200, data: session('late') });
  await rejected;
  assert.equal(accountSession(), null);
  assert.equal(storage.has('yingke.device'), false);
});
test('a completed login cannot restore an account after local logout', async () => {
  let loginRequest: TestRequest | undefined;
  handler = (r) => {
    loginRequest = r;
  };
  const pending = account.login('user@example.test', 'secret');
  const rejected = assert.rejects(pending);
  await new Promise((r) => setImmediate(r));
  clearAccount();
  assert.ok(loginRequest);
  loginRequest.success({ statusCode: 200, data: session('late-login') });
  await rejected;
  assert.equal(accountSession(), null);
});
test('a temporary refresh failure preserves the recoverable session', async () => {
  storage.set('yingke.session', JSON.stringify(session('offline')));
  handler = (r) =>
    queueMicrotask(() =>
      r.success({
        statusCode: r.url.endsWith('/auth/refresh') ? 503 : 401,
        data: { error: { message: 'temporarily unavailable' } },
      }),
    );
  await assert.rejects(service.library());
  assert.equal(accountSession()?.refreshToken, 'refresh-offline');
  clearAccount();
});
test('a late unauthorized write cannot be retried under a newly signed-in account', async () => {
  storage.set('yingke.session', JSON.stringify(session('previous')));
  let original: TestRequest | undefined;
  let retried = false;
  handler = (r) => {
    if (r.url.endsWith('/auth/login')) {
      queueMicrotask(() =>
        r.success({ statusCode: 200, data: session('other') }),
      );
    } else if (!original) original = r;
    else retried = true;
  };
  const pending = service.favorite('drama', true);
  const rejected = assert.rejects(pending);
  await account.login('other@example.test', 'secret');
  assert.ok(original);
  original.success({
    statusCode: 401,
    data: { error: { message: 'expired' } },
  });
  await rejected;
  assert.equal(retried, false);
  assert.equal(accountSession()?.accessToken, 'access-other');
  clearAccount();
});

test('public, guest and account requests use the configured production API despite a saved address', async () => {
  clearAccount();
  storage.set('yingke.apiBase', 'https://attacker.example/api/v1');
  const requests: TestRequest[] = [];
  handler = (r) => {
    requests.push(r);
    queueMicrotask(() =>
      r.success({
        statusCode: 200,
        data: r.url.endsWith('/devices') ? { token: 'guest-test' } : [],
      }),
    );
  };
  try {
    assert.equal(apiBase(), 'https://api.hulaquan.tv/api/v1');
    await service.categories();
    await service.library();
    storage.set('yingke.session', JSON.stringify(session('vercel')));
    await account.profile();
    assert.deepEqual(
      requests.map((r) => r.url),
      ['/categories', '/devices', '/me/library', '/auth/profile'].map(
        (path) => 'https://api.hulaquan.tv/api/v1' + path,
      ),
    );
    assert.equal(requests[2]?.header.Authorization, 'Bearer guest-test');
    assert.equal(requests[3]?.header.Authorization, 'Bearer access-vercel');
  } finally {
    storage.delete('yingke.apiBase');
    clearAccount();
    storage.delete('yingke.device');
  }
});

test('creator application loads an object empty state and preserves authenticated failures', async () => {
  storage.set('yingke.session', JSON.stringify(session('application')));
  const responses: unknown[] = [
    { status: 'not_submitted' },
    null, // Compatibility while older servers are rolling out.
    { id: 'application', status: 'pending', displayName: '创作者' },
  ];
  handler = (r) => {
    assert.ok(r.url.endsWith('/community/creator-application'));
    assert.equal(r.header.Authorization, 'Bearer access-application');
    queueMicrotask(() =>
      r.success({ statusCode: 200, data: responses.shift() }),
    );
  };
  try {
    assert.equal(await community.application(), null);
    assert.equal(await community.application(), null);
    assert.equal((await community.application())?.status, 'pending');
    handler = (r) =>
      queueMicrotask(() =>
        r.success({
          statusCode: 503,
          data: { error: { code: 'SERVICE_BUSY', message: '服务暂不可用' } },
        }),
      );
    await assert.rejects(community.application(), /服务暂不可用/);
    assert.equal(accountSession()?.accessToken, 'access-application');
  } finally {
    clearAccount();
  }
});

test('playback telemetry sends a native-compatible JSON string and retries with the same event ID', async () => {
  storage.set('yingke.session', JSON.stringify(session('playback')));
  const requests: TestRequest[] = [];
  handler = (r) => {
    requests.push(r);
    if (requests.length === 1) r.fail();
    else r.success({ statusCode: 200, data: { ok: true } });
  };
  try {
    await service.event('event-id', 'playback-id', 'start');
    assert.equal(requests.length, 2);
    const [first, retry] = requests;
    assert.ok(first && retry && typeof first.data === 'string');
    assert.equal(first.url, apiBase() + '/me/events');
    assert.equal(first.method, 'POST');
    assert.equal(first.header['Content-Type'], 'application/json');
    assert.equal(retry.data, first.data);
    const [event] = JSON.parse(first.data);
    assert.equal(event.id, 'event-id');
    assert.equal(event.playbackSessionId, 'playback-id');
    assert.equal(event.eventType, 'start');
    assert.ok(Number.isFinite(Date.parse(event.occurredAt)));
  } finally {
    clearAccount();
  }
});

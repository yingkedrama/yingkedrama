import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { portal } from '../src/lib/portal';

test('creator BFF keeps a host-only cookie and forwards only its own scoped session', async (t) => {
  const origin = 'https://creator.example.test';
  const upstream = 'https://api.example.test';
  const secret = 'test-' + 's'.repeat(32);
  const token = 'ykcw.' + 'a'.repeat(64);
  const name = '__Host-yk_creator';
  const env = {
    CREATOR_WEB_ORIGIN: origin,
    CREATOR_API_INTERNAL_URL: upstream,
    GATEWAY_AUTH_SECRET: secret,
    GATEWAY_AUTH_SECRET_FILE: undefined,
    VERCEL: '1',
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const user = { id: 'creator-id', displayName: '创作者测试' };
  const calls = t.mock.method(
    globalThis,
    'fetch',
    async (url: URL, _init?: RequestInit) => {
      if (url.pathname.endsWith('/login')) {
        return Response.json({
          creator: user,
          accessToken: token,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        });
      }
      if (url.pathname.endsWith('/logout')) return Response.json({ ok: true });
      if (url.pathname.startsWith('/api/v1/avatars/'))
        return new Response('webp', {
          headers: { 'Content-Type': 'image/webp' },
        });
      return Response.json({ items: [], nextCursor: null });
    },
  );
  const login = { email: 'creator@example.test', password: 'example-password' };
  function make(
    action: string,
    options: {
      origin?: string;
      cookie?: string;
      body?: object;
      method?: string;
      key?: string;
    } = {},
  ) {
    return new NextRequest(origin + '/api/creator/' + action, {
      method: options.method ?? (options.body ? 'POST' : 'GET'),
      headers: {
        Origin: options.origin ?? origin,
        'x-vercel-forwarded-for': '203.0.113.4',
        'x-gateway-client-ip': '198.51.100.1',
        'x-forwarded-for': '198.51.100.2',
        Cookie: options.cookie ?? '',
        Authorization: 'Bearer ' + 'b'.repeat(64),
        ...(options.key ? { 'Idempotency-Key': options.key } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
  }
  assert.equal(
    (
      await portal(
        make('login', { body: login, origin: 'https://other.example.test' }),
        'login',
      )
    ).status,
    403,
  );
  assert.equal(
    (await portal(make('works', { cookie: 'yk_admin=fake' }), 'works')).status,
    401,
  );
  assert.equal(
    (await portal(make('auth/profile'), 'auth/profile')).status,
    404,
  );
  assert.equal(calls.mock.callCount(), 0);

  const loggedIn = await portal(make('login', { body: login }), 'login');
  assert.deepEqual(await loggedIn.json(), user);
  const setCookie = loggedIn.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^__Host-yk_creator=ykcw\./);
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
    assert.ok(
      setCookie.toLowerCase().includes(attribute.toLowerCase()),
      attribute,
    );
  assert.doesNotMatch(setCookie, /Domain=/);
  assert.equal(loggedIn.headers.get('cache-control'), 'private, no-store');

  const cookie = name + '=' + token;
  assert.equal(
    (await portal(make('works?days=7&userId=someone', { cookie }), 'works'))
      .status,
    400,
  );
  const works = await portal(make('works?days=30', { cookie }), 'works');
  assert.equal(works.status, 200);
  const call = calls.mock.calls[1];
  assert.ok(call);
  const [url, init] = call.arguments;
  assert.ok(url instanceof URL);
  assert.ok(init);
  assert.equal(url.href, upstream + '/api/v1/creator/works?days=30');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('authorization'), 'Bearer ' + token);
  assert.equal(headers.get('cookie'), null);
  assert.equal(headers.get('x-gateway-client-ip'), '203.0.113.4');
  assert.equal(calls.mock.callCount(), 2);
  const avatar = new FormData();
  avatar.set(
    'avatar',
    new Blob(['image'], { type: 'image/png' }),
    'avatar.png',
  );
  function avatarRequest(source: string, sessionCookie = cookie) {
    return new NextRequest(origin + '/api/creator/avatar', {
      method: 'POST',
      body: avatar,
      headers: {
        Origin: source,
        Cookie: sessionCookie,
        'x-vercel-forwarded-for': '203.0.113.4',
      },
    });
  }
  assert.equal((await portal(avatarRequest(upstream), 'avatar')).status, 403);
  assert.equal((await portal(avatarRequest(origin, ''), 'avatar')).status, 401);
  assert.equal((await portal(avatarRequest(origin), 'avatar')).status, 200);
  const avatarCall = calls.mock.calls.at(-1)?.arguments;
  assert.ok(avatarCall?.[0] instanceof URL);
  assert.equal(avatarCall[0].pathname, '/api/v1/creator/web/avatar');
  const forwarded = new Request(avatarCall[0], {
    ...avatarCall[1],
    method: 'POST',
  });
  assert.equal(forwarded.headers.get('Authorization'), 'Bearer ' + token);
  assert.equal(
    await ((await forwarded.formData()).get('avatar') as File).text(),
    'image',
  );
  const avatarId = randomUUID();
  const image = await portal(
    make('avatar?id=' + avatarId, { cookie }),
    'avatar',
  );
  assert.equal(image.headers.get('Content-Type'), 'image/webp');
  assert.equal(image.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(await image.text(), 'webp');
  assert.equal(
    String(calls.mock.calls.at(-1)?.arguments[0]),
    upstream + '/api/v1/avatars/' + avatarId,
  );
  const relayed = make('works?days=30', { cookie });
  relayed.headers.set('x-gateway-secret', secret);
  relayed.headers.set('x-gateway-client-ip', '2001:db8::123');
  assert.equal((await portal(relayed, 'works')).status, 200);
  assert.equal(
    new Headers(calls.mock.calls.at(-1)?.arguments[1]?.headers).get(
      'x-gateway-client-ip',
    ),
    '2001:db8::123',
  );
  const invalidRelay = make('works?days=30', { cookie });
  invalidRelay.headers.set('x-gateway-secret', secret);
  invalidRelay.headers.set('x-gateway-client-ip', '1.1.1.1,2.2.2.2');
  assert.equal((await portal(invalidRelay, 'works')).status, 503);
  const loggedOut = await portal(
    make('logout', { cookie, body: {} }),
    'logout',
  );
  assert.match(loggedOut.headers.get('set-cookie') ?? '', /Max-Age=0/);

  const editPath = 'studio/dramas/' + randomUUID();
  const edit = {
    cookie,
    method: 'PATCH',
    body: { title: '修订', rowVersion: '1', seriesStatus: 'completed' },
  };
  assert.equal(
    (await portal(make(editPath, { ...edit, origin: upstream }), editPath))
      .status,
    403,
  );
  assert.equal((await portal(make(editPath, edit), editPath)).status, 200);
  const searchCursor = randomUUID();
  const search =
    'studio/dramas?status=published&q=' +
    encodeURIComponent('续作') +
    '&cursor=' +
    searchCursor;
  assert.equal(
    (await portal(make(search, { cookie }), 'studio/dramas')).status,
    200,
  );
  const searchUrl = calls.mock.calls.at(-1)?.arguments[0];
  assert.ok(searchUrl instanceof URL);
  assert.equal(searchUrl.searchParams.get('q'), '续作');
  assert.equal(searchUrl.searchParams.get('status'), 'published');
  assert.equal(
    (
      await portal(
        make('studio/dramas?status=all', { cookie }),
        'studio/dramas',
      )
    ).status,
    400,
  );
  assert.equal(searchUrl.searchParams.get('cursor'), searchCursor);
  assert.equal(
    (
      await portal(
        make(search + '&creatorUserId=' + randomUUID(), { cookie }),
        'studio/dramas',
      )
    ).status,
    400,
  );
  const profiles = Array.from({ length: 30 }, (_, index) => ({
    id: randomUUID(),
    characterName: '角色' + index,
    introduction: '文'.repeat(500),
  }));
  assert.equal(
    (
      await portal(
        make(editPath, { ...edit, body: { ...edit.body, cast: profiles } }),
        editPath,
      )
    ).status,
    200,
  );
  const batchPath = editPath + '/episodes/batch';
  const batch = {
    cookie,
    body: { titles: ['第一集', '第二集'] },
    key: randomUUID(),
  };
  assert.equal(
    (await portal(make(batchPath, { ...batch, origin: upstream }), batchPath))
      .status,
    403,
  );
  assert.equal((await portal(make(batchPath, batch), batchPath)).status, 200);
  const batchCall = calls.mock.calls.at(-1)?.arguments;
  assert.ok(batchCall?.[0] instanceof URL);
  assert.equal(batchCall[0].pathname, '/api/v1/creator/' + batchPath);
  assert.equal(
    new Headers(batchCall[1]?.headers).get('idempotency-key'),
    batch.key,
  );
  assert.equal(batchCall[1]?.body, JSON.stringify(batch.body));
  const archive = editPath + '/archive';
  const draft = {
    cookie,
    body: { rowVersion: '1', episodeCount: 0 },
    key: randomUUID(),
  };
  assert.equal((await portal(make(archive, draft), archive)).status, 200);
  const recover = editPath + '/recover';
  assert.equal((await portal(make(recover, draft), recover)).status, 404);
  const pricingPath = editPath + '/pricing';
  const cursor = randomUUID();
  assert.equal(
    (
      await portal(
        make(pricingPath + '?cursor=' + cursor, { cookie }),
        pricingPath,
      )
    ).status,
    200,
  );
  const pricingUrl = calls.mock.calls.at(-1)?.arguments[0];
  assert.ok(pricingUrl instanceof URL);
  assert.equal(pricingUrl.searchParams.get('cursor'), cursor);
  assert.equal(
    (await portal(make(pricingPath + '?status=all', { cookie }), pricingPath))
      .status,
    400,
  );
  const withdraw = pricingPath + '/' + randomUUID() + '/withdraw';
  assert.equal(
    (await portal(make(withdraw, { cookie }), withdraw)).status,
    404,
  );
  assert.equal(
    (await portal(make(withdraw, { cookie, body: {} }), withdraw)).status,
    400,
  );
  assert.equal(
    (
      await portal(
        make(withdraw, { cookie, body: {}, key: randomUUID() }),
        withdraw,
      )
    ).status,
    200,
  );
  const uploadPath = editPath + '/uploads';
  const body = { kind: 'image', name: 'cover.png' };
  assert.equal(
    (await portal(make(uploadPath, { cookie, body }), uploadPath)).status,
    400,
  );
  const key = randomUUID();
  assert.equal(
    (await portal(make(uploadPath, { cookie, body, key }), uploadPath)).status,
    200,
  );
  const uploadCall = calls.mock.calls.at(-1);
  assert.ok(uploadCall);
  const [uploadUrl, uploadInit] = uploadCall.arguments;
  assert.ok(uploadUrl instanceof URL);
  assert.equal(uploadUrl.href, upstream + '/api/v1/creator/' + uploadPath);
  assert.equal(new Headers(uploadInit?.headers).get('idempotency-key'), key);
  assert.equal(uploadInit?.body, JSON.stringify(body));
  const partPath = uploadPath + '/' + randomUUID() + '/parts/2';
  assert.equal(
    (
      await portal(
        make(uploadPath + '?direct=1&checksum=sha256', { cookie, body, key }),
        uploadPath,
      )
    ).status,
    200,
  );
  assert.equal(
    new URL(String(calls.mock.calls.at(-1)?.arguments[0])).search,
    '?direct=1&checksum=sha256',
  );
  assert.equal(
    (await portal(make(partPath + '?direct=1', { cookie }), partPath)).status,
    200,
  );
  assert.equal(
    new URL(String(calls.mock.calls.at(-1)?.arguments[0])).search,
    '?direct=1',
  );
  assert.equal(
    (
      await portal(
        make(partPath + '?direct=1&unexpected=1', { cookie }),
        partPath,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await portal(
        make('studio/dramas/../../web/session', { cookie }),
        'studio/dramas/../../web/session',
      )
    ).status,
    404,
  );
});

test('portal permits configured media relay, restricts renewal destinations and export query', async (t) => {
  const env = {
    CREATOR_WEB_ORIGIN: 'http://localhost:3001',
    CREATOR_API_INTERNAL_URL: 'http://localhost:4017',
    VERCEL: undefined,
    MEDIA_PUBLIC_BASE_URL: undefined,
    UPLOAD_RELAY_PUBLIC_BASE_URL: 'https://media.example.test',
    S3_PUBLIC_ENDPOINT: 'https://store.example.test',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const { proxy } = await import('../src/proxy');
  const req = (path: string) =>
    new NextRequest(env.CREATOR_WEB_ORIGIN + '/api/creator/' + path, {
      headers: { cookie: 'yk_creator=ykcw.' + 'a'.repeat(64) },
    });
  const policy = proxy(req(''))
    .headers.get('content-security-policy')
    ?.split('; ')
    .find((rule) => rule.startsWith('img-src'));
  assert.equal(
    policy,
    "img-src 'self' data: blob: https://media.example.test https://store.example.test",
  );
  let target = 'https://media.example.test/assets/fixture';
  const mock = t.mock.method(globalThis, 'fetch', async (_url: URL) =>
    Response.json({ url: target }),
  );
  const path = 'studio/dramas/' + randomUUID() + '/covers/poster';
  const image = await portal(req(path), path);
  assert.equal(image.status, 307);
  assert.equal(image.headers.get('location'), target);
  assert.equal(image.headers.get('cache-control'), 'private, no-store');
  target = 'https://unexpected.example.test/assets/fixture';
  assert.equal((await portal(req(path), path)).status, 503);
  assert.equal((await portal(req(path + '?url=' + target), path)).status, 400);
  assert.equal(
    (await portal(req('export?days=7&cursor=' + randomUUID()), 'export'))
      .status,
    400,
  );
  assert.equal((await portal(req('export?days=30'), 'export')).status, 200);
  const forwarded = mock.mock.calls.at(-1)?.arguments[0];
  assert.ok(forwarded instanceof URL);
  assert.equal(forwarded.pathname, '/api/v1/creator/export');
});

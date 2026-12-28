import test from 'node:test';
import assert from 'node:assert/strict';
import { relayApk } from '../infra/cloudflare/apk-relay.mjs';

const path =
  '/app-downloads/84d57a00-14ef-4966-b4a2-2b7265625bd9/1796630400/' +
  'a'.repeat(64);
const url = 'https://download.hulaquan.tv' + path;
const valid = (body = 'apk') =>
  new Response(body, {
    headers: { 'Content-Length': '3', ETag: '"' + 'a'.repeat(32) + '"' },
  });

test('relay permits only fixed HTTPS APK paths and one range', async () => {
  for (const [target, options, status] of [
    [url + '?origin=https://evil.test', {}, 404],
    [url.replace('https:', 'http:'), {}, 404],
    [url.replace('download.hulaquan.tv', 'evil.test'), {}, 404],
    [url.replace('/app-downloads/', '/internal/'), {}, 404],
    [url, { method: 'POST' }, 405],
    [url, { headers: { Range: 'bytes=0-1,3-4' } }, 400],
  ]) {
    const result = await relayApk(new Request(target, options), () => {
      throw new Error('Must not reach upstream');
    });
    assert.equal(result.status, status);
  }
});
test('every request reaches authoritative upstream; no identity or cookies are forwarded', async () => {
  let calls = 0;
  const fetcher = async (target, options) => {
    calls++;
    assert.equal(target, 'https://media.hulaquan.tv' + path);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.cf.cacheTtl, 0);
    assert.equal(options.headers.get('Cookie'), null);
    assert.equal(options.headers.get('X-Gateway-Secret'), null);
    assert.equal(options.headers.get('CF-Connecting-IP'), null);
    return calls === 1
      ? valid()
      : new Response('sensitive origin error', { status: 403 });
  };
  const req = () =>
    new Request(url, {
      headers: {
        Cookie: 'secret',
        'X-Gateway-Secret': 'forged',
        'CF-Connecting-IP': '1.1.1.1',
      },
    });
  const first = await relayApk(req(), fetcher);
  assert.equal(await first.text(), 'apk');
  assert.equal(first.headers.get('Cache-Control'), 'private, no-store');
  const revoked = await relayApk(req(), fetcher);
  assert.equal(revoked.status, 403);
  assert.doesNotMatch(await revoked.text(), /sensitive/);
  assert.equal(calls, 2);
});
test('range and HEAD preserve bytes but strip origin metadata; errors fail closed', async () => {
  const partial = await relayApk(
    new Request(url, { headers: { Range: 'bytes=1-2' } }),
    async (_, opts) => {
      assert.equal(opts.headers.get('Range'), 'bytes=1-2');
      return new Response('pk', {
        status: 206,
        headers: {
          'Content-Length': '2',
          'Content-Range': 'bytes 1-2/3',
          'X-Asset-Upstream': 'secret',
          'Set-Cookie': 'private',
        },
      });
    },
  );
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), 'pk');
  assert.equal(partial.headers.get('X-Asset-Upstream'), null);
  assert.equal(partial.headers.get('Set-Cookie'), null);
  const head = await relayApk(
    new Request(url, { method: 'HEAD' }),
    async (_, opts) => {
      assert.equal(opts.method, 'HEAD');
      return valid(null);
    },
  );
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('Content-Length'), '3');
  for (const upstream of [
    new Response(null, {
      status: 302,
      headers: { Location: 'https://private-origin.test' },
    }),
    new Response('x', { headers: { 'Content-Length': '67108865' } }),
    new Response('x', {
      headers: { 'Content-Length': '1', 'Content-Encoding': 'gzip' },
    }),
    new Response('x', {
      status: 206,
      headers: { 'Content-Length': '1', 'Content-Range': 'bytes 3-4/3' },
    }),
  ])
    assert.equal(
      (await relayApk(new Request(url), async () => upstream)).status,
      503,
    );
  assert.equal(
    (
      await relayApk(new Request(url), async () => {
        throw new Error('private address');
      })
    ).status,
    503,
  );
  const limited = await relayApk(
    new Request(url),
    async () =>
      new Response(null, { status: 429, headers: { 'Retry-After': '10' } }),
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '10');
});
test('stream rejects truncated and oversized data', async () => {
  for (const body of ['ap', 'apkk']) {
    const response = await relayApk(new Request(url), async () => valid(body));
    await assert.rejects(response.arrayBuffer());
  }
});

test('Ouba deployment accepts only Ouba hosts and always contacts its own gateway', async () => {
  const { relaySource } = await import('./apk-relay-build.mjs');
  const { deploymentBrand } = await import('./cloud-brand.mjs');
  const code = await relaySource(deploymentBrand(['--brand', 'ouba']));
  const { relayApk: ouba } = await import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  );
  let count = 0;
  const upstream = async (target, options) => {
    count++;
    assert.equal(target, 'https://media.oouba.tv' + path);
    assert.equal(options.headers.get('User-Agent'), 'Ouba-APK-Relay/1');
    return valid();
  };
  for (const host of [
    'download.oouba.tv',
    'ouba-apk-download.yingkedrama.workers.dev',
  ]) {
    const req = new Request('https://' + host + path);
    assert.equal(await (await ouba(req, upstream)).text(), 'apk');
    assert.equal((await relayApk(req, upstream)).status, 404);
  }
  for (const host of [
    'download.hulaquan.tv',
    'hulaquan-apk-download.yingkedrama.workers.dev',
    'media.oouba.tv',
  ]) {
    assert.equal(
      (await ouba(new Request('https://' + host + path), upstream)).status,
      404,
    );
  }
  assert.equal(count, 2);
});

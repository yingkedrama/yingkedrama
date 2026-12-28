import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oubaConfig } from './edge-ouba.mjs';
test('Ouba maps only its own five hosts with independent upstream pools and APK authorization', () => {
  const render = (name) =>
    oubaConfig(readFileSync('infra/edge/' + name, 'utf8'));
  const nginx = render('hulaquan.conf');
  assert.ok(nginx.includes('~^1:/api/v1/ api.oouba.tv;'));
  assert.ok(nginx.includes('map $ouba_edge_origin_host $ouba_edge_upstream'));
  assert.equal(nginx.match(/upstream ouba_edge_/g).length, 5);
  assert.doesNotMatch(nginx, /hulaquan|default_server|server_name oouba\.tv/);
  for (const sub of ['api', 'app', 'admin', 'creator', 'media'])
    assert.ok(nginx.includes(sub + '.oouba.tv ouba_edge_' + sub + ';'));
  assert.match(render('apk-cache.conf'), /ouba-apk.*keys_zone=ouba_edge_apk/);
  assert.match(
    render('apk-locations.conf'),
    /auth_request \/_ouba_edge_apk_auth;/,
  );
  assert.match(
    render('proxy-common.conf'),
    /include \/etc\/nginx\/ouba\/secret\.conf/,
  );
  assert.throws(() => oubaConfig('server other.vercel-dns-016.com:443;'));
});

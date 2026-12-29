import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, cp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyBrand, brandFor, copyMobile } from './mobile-brand.mjs';

test('fresh branded projects keep layout, credentials and assets separate', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mobile-brand-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = 'apps/mobile';
  const read = (base, name) => readFile(join(base, name), 'utf8');
  const original = await read(source, 'manifest.json');
  const profiles = [brandFor(), brandFor('ouba'), brandFor('hulaquan')];
  for (const [index, brand] of profiles.entries()) {
    const dest = join(root, String(index));
    await mkdir(dest);
    await copyMobile(dest, true);
    await mkdir(join(dest, 'web'));
    await cp(join(source, 'web/home-screen'), join(dest, 'web/home-screen'), {
      recursive: true,
    });
    await cp(join(source, 'web/index.html'), join(dest, 'index.html'));
    await cp(join(source, 'web/web-bridges.ts'), join(dest, 'web-bridges.ts'));
    await applyBrand(dest, brand, brand.api);
    const manifest = JSON.parse(await read(dest, 'manifest.json'));
    assert.equal(manifest.name, brand.name);
    assert.equal(manifest.appid, brand.appId);
    assert.equal(manifest['app-android'].distribute.schemes, brand.scheme);
    assert.equal(
      JSON.parse(await read(dest, 'static/web/home-screen.webmanifest')).name,
      brand.name,
    );
    assert.ok(
      (await read(dest, 'web-bridges.ts')).includes(brand.storage + '.web:'),
    );
    assert.ok(
      (await read(dest, 'common/checkout-return.ts')).includes(
        brand.scheme + '://',
      ),
    );
    const pages = JSON.parse(await read(dest, 'pages.json'));
    assert.deepEqual(
      pages.pages.map((p) => p.path),
      JSON.parse(await read(source, 'pages.json')).pages.map((p) => p.path),
    );
    if (brand.id === 'hulaquan') {
      assert.deepEqual(manifest, JSON.parse(original));
      for (const file of [
        'pages.json',
        'common/theme.css',
        'pages/login/index.uvue',
        'common/reward.ts',
        'static/brand/hulahoop.png',
        'static/tabs/discover-active.png',
        'web/home-screen/add.webp',
      ])
        assert.deepEqual(
          await readFile(join(dest, file)),
          await readFile(join(source, file)),
        );
      await assert.rejects(readFile(join(dest, 'static/brand/ouba/coin.png')), {
        code: 'ENOENT',
      });
    } else {
      assert.equal(pages.tabBar.selectedColor, '#b189e7');
      assert.match(await read(dest, 'common/theme.css'), /#8e76c9/);
      assert.match(await read(dest, 'common/reward.ts'), /小藕币/);
      assert.match(await read(dest, 'pages/login/index.uvue'), /藕吧账号/);
      assert.match(
        await read(dest, 'common/drama-share.ts'),
        /app\.oouba\.tv\/s\//,
      );
      assert.match(
        await read(
          dest,
          'uni_modules/yingke-device-playback/utssdk/app-android/MediaPeers.kt',
        ),
        /api\.oouba\.tv/,
      );
      for (const file of [
        'hulahoop',
        'rainbow-circle',
        'checkin-coin-v8',
        'support-pair',
      ])
        await assert.rejects(
          readFile(join(dest, 'static/brand/' + file + '.png')),
          { code: 'ENOENT' },
        );
      for (const file of [
        'static/brand/icon-192.png',
        'static/tabs/discover-active.png',
        'static/brand/login-wordmark.png',
        'web/home-screen/add.webp',
      ])
        assert.notDeepEqual(
          await readFile(join(dest, file)),
          await readFile(join(source, file)),
        );
      assert.deepEqual(
        await readFile(join(dest, 'static/design/sea.jpg')),
        await readFile(join(source, 'static/design/sea.jpg')),
      );
    }
  }
  assert.equal(await read(source, 'manifest.json'), original);
});
test('invalid brand or a missing or shared API fails before generating a native project', () => {
  assert.throws(() => brandFor('other'), /Unknown/);
  for (const options of [
    [],
    ['--api', brandFor().api],
    ['--api', 'https://yingkedrama-api.vercel.app/api/v1'],
    ['--api', 'https://api.hulaquan.tv./api/v1'],
    ['--api', 'https://a.test/api/v1', '--distribution', 'direct_android'],
  ]) {
    const result = spawnSync(
      process.execPath,
      ['scripts/mobile-configure.mjs', '--development', ...options],
      {
        env: { ...process.env, NEXT_PUBLIC_REWARD_BRAND: 'ouba' },
        encoding: 'utf8',
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /isolated|dedicated/);
  }
});

test('Ouba direct distribution requires its own production endpoint', async (t) => {
  const build = (args) =>
    spawnSync(
      process.execPath,
      [
        'scripts/mobile-configure.mjs',
        '--distribution',
        'direct_android',
        ...args,
      ],
      {
        env: { ...process.env, NEXT_PUBLIC_REWARD_BRAND: 'ouba' },
        encoding: 'utf8',
      },
    );
  for (const url of [brandFor().api, 'https://other.example/api/v1'])
    assert.notEqual(build(['--api', url]).status, 0);
  const result = build([]);
  assert.equal(result.status, 0, result.stderr);
  const folder = result.stdout.trim().split('Native project: ')[1];
  assert.ok(folder.includes('/.local/mobile/ouba/android-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const code = await readFile(join(folder, 'common/build-config.ts'), 'utf8');
  assert.ok(code.includes(brandFor('ouba').api));
  assert.match(code, /developmentBuild = false/);
  assert.match(code, /mobileDistribution: string = 'direct_android'/);
  const manifest = JSON.parse(
    await readFile(join(folder, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.versionCode, brandFor('ouba').version.code);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { rewardFor, writeRewardProfile } from './mobile-reward.mjs';

test('reward builds select one set of assets and restore the original profile', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'reward-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'common'));
  await cp(
    new URL('../apps/mobile/static/brand/', import.meta.url),
    join(root, 'static/brand'),
    { recursive: true },
  );
  const file = join(root, 'common/reward.ts');
  const load = async (brand, index) => {
    await writeRewardProfile(root, brand);
    return (await import(pathToFileURL(file).href + '?build=' + index)).reward;
  };
  const base = await load(undefined, 0);
  assert.equal(base.name, '彩虹圈');
  const original = await readFile(file, 'utf8');
  const ouba = await load('ouba', 1);
  assert.equal('送出 1 ' + ouba.unit + ouba.name, '送出 1 枚小藕币');
  assert.equal(ouba.scoreUnit, '分');
  assert.doesNotMatch(await readFile(file, 'utf8'), /彩虹圈|rainbow-circle/);
  for (const [icon, size] of [
    [ouba.icon, 512],
    [ouba.checkinIcon, 198],
  ]) {
    const { data, info } = await sharp(join(root, icon))
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [size, size, 4]);
    assert.equal(data[3], 0);
    assert.equal(data[((size * size) / 2 + size / 2) * 4 + 3], 255);
  }
  await assert.rejects(
    writeRewardProfile(root, 'unknown'),
    /Unknown reward brand/,
  );
  assert.deepEqual(await load('hulaquan', 2), base);
  assert.equal(await readFile(file, 'utf8'), original);
  await rm(join(root, rewardFor('ouba').icon));
  await assert.rejects(writeRewardProfile(root, 'ouba'), { code: 'ENOENT' });
  assert.equal(await readFile(file, 'utf8'), original);
});

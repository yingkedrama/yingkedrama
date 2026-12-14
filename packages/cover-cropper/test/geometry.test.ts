import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  coverProfiles,
  cropProfiles,
  isPortraitCover,
  isFeaturedCover,
} from '@shortvideo/contracts/cover-profiles';
import { centerCrop, cropRect, panCrop } from '../src/geometry';

test('all purposes keep their fixed ratio within portrait and landscape sources at every edge and zoom', () => {
  for (const [width, height] of [
    [3000, 2000],
    [2000, 3000],
    [80, 80],
  ]) {
    if (!width || !height) throw new Error('Missing source dimensions');
    for (const p of coverProfiles) {
      for (const x of [-1, 0, 0.5, 1, 2])
        for (const y of [0, 0.5, 1])
          for (const zoom of [0.5, 1, 2, 3, 4]) {
            const r = cropRect(width, height, p.width / p.height, {
              x,
              y,
              zoom,
            });
            assert.ok(r.x >= 0 && r.y >= 0);
            assert.ok(
              r.x + r.width <= width + 1e-9 && r.y + r.height <= height + 1e-9,
            );
            assert.ok(Math.abs(r.width / r.height - p.width / p.height) < 1e-9);
          }
    }
  }
});
test('dragging moves the image with the pointer and clamps its edges without drifting along an uncroppable axis', () => {
  const moved = panCrop(centerCrop(), 3000, 2000, 3 / 4, 30, 40, 300);
  assert.ok(moved.x < 0.5);
  assert.equal(moved.y, 0.5);
  const edge = panCrop(moved, 3000, 2000, 3 / 4, 10000, -10000, 300);
  assert.equal(edge.x, 0);
  assert.equal(edge.y, 0.5);
  const zoomed = panCrop(
    { x: 0.5, y: 0.5, zoom: 2 },
    2000,
    3000,
    4 / 3,
    -30,
    -40,
    300,
  );
  assert.ok(zoomed.x > 0.5 && zoomed.y > 0.5);
});
test('invalid source dimensions fail instead of generating empty images', () => {
  for (const n of [0, -1, NaN, Infinity])
    assert.throws(() => cropRect(n, 1200, 3 / 4, centerCrop()));
});

test('matching source ratios preserve both complete designs at the default zoom', () => {
  for (const { width, height } of coverProfiles) {
    assert.deepEqual(cropRect(width, height, width / height, centerCrop()), {
      x: 0,
      y: 0,
      width,
      height,
    });
  }
  assert.ok(isFeaturedCover({ width: 1600, height: 1200 }));
  assert.ok(!isFeaturedCover({ width: 1200, height: 1600 }));
  assert.deepEqual(
    Object.values(cropProfiles).map((p) => [p.ratio, p.width, p.height]),
    [
      ['3:4', 1080, 1440],
      ['4:3', 1440, 1080],
    ],
  );
  assert.ok(isPortraitCover({ width: 480, height: 640 }));
  assert.ok(!isPortraitCover({ width: 640, height: 480 }));
  assert.ok(!isPortraitCover({ width: 0, height: 0 }));
});

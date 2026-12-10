import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverProfiles } from '@shortvideo/contracts/cover-profiles';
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
  const moved = panCrop(centerCrop(), 3000, 2000, 2 / 3, 30, 40, 300);
  assert.ok(moved.x < 0.5);
  assert.equal(moved.y, 0.5);
  const edge = panCrop(moved, 3000, 2000, 2 / 3, 10000, -10000, 300);
  assert.equal(edge.x, 0);
  assert.equal(edge.y, 0.5);
  const zoomed = panCrop(
    { x: 0.5, y: 0.5, zoom: 2 },
    2000,
    3000,
    6 / 5,
    -30,
    -40,
    300,
  );
  assert.ok(zoomed.x > 0.5 && zoomed.y > 0.5);
});
test('invalid source dimensions fail instead of generating empty images', () => {
  for (const n of [0, -1, NaN, Infinity])
    assert.throws(() => cropRect(n, 1200, 2 / 3, centerCrop()));
});

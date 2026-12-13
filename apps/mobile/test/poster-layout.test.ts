import assert from 'node:assert/strict';
import test from 'node:test';
import {
  featuredHeight,
  posterHeight,
  layoutViewportWidth,
  posterColumnWidth,
} from '../common/poster-layout';

test('cold-start dimensions never create invalid carousel or poster sizes', () => {
  for (const unavailable of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const width = layoutViewportWidth(unavailable);
    assert.ok(Number.isFinite(width));
    assert.ok(width > 40);
    assert.ok(posterColumnWidth(width) * 3 + 20 <= width - 40);
    assert.ok(featuredHeight(width - 40) > 0);
  }
  for (const measured of [320, 393, 430, 852])
    assert.equal(layoutViewportWidth(measured), measured);
});

test('three poster columns and their gaps stay inside each supported viewport', () => {
  for (const viewport of [320, 360, 375, 393, 412, 430, 600, 852, 1280]) {
    for (const [inset, gap] of [
      [40, 10],
      [40, 7],
      [56, 5],
    ] as const) {
      const width = posterColumnWidth(viewport, inset, gap);
      assert.ok(width > 0);
      assert.ok(Math.abs(posterHeight(width) - (width * 4) / 3) <= 0.5);
      const hero = viewport - inset;
      assert.ok(Math.abs(featuredHeight(hero) - (hero * 3) / 4) <= 0.5);
      assert.ok(width * 3 + gap * 2 <= viewport - inset);
      assert.ok(viewport - inset - width * 3 - gap * 2 < 3);
    }
  }
});

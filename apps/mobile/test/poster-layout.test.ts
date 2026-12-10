import assert from 'node:assert/strict';
import test from 'node:test';
import { posterColumnWidth } from '../common/poster-layout';

test('three poster columns and their gaps stay inside each supported viewport', () => {
  for (const viewport of [320, 360, 375, 393, 412, 430, 600, 852, 1280]) {
    for (const [inset, gap] of [
      [40, 10],
      [40, 7],
      [56, 5],
    ] as const) {
      const width = posterColumnWidth(viewport, inset, gap);
      assert.ok(width > 0);
      assert.ok(width * 3 + gap * 2 <= viewport - inset);
      assert.ok(viewport - inset - width * 3 - gap * 2 < 3);
    }
  }
});

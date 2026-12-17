import assert from 'node:assert/strict';
import test from 'node:test';
import {
  catalogColumns,
  detailEpisodeLayout,
  discoverHeroHeight,
  featuredHeight,
  gridRows,
  gridWidth,
  posterHeight,
  layoutViewportWidth,
  posterColumnWidth,
  tabletLayout,
} from '../common/poster-layout';

test('Android fractional densities keep two posters per phone row despite rounded window widths', () => {
  for (const [pixels, dpi] of [
    [1080, 420],
    [1440, 560],
  ] as const) {
    const density = dpi / 160;
    const width = Math.ceil(pixels / density);
    const measured = pixels - 2 * Math.round(16 * density);
    const columns = catalogColumns(width, tabletLayout(width, 852));
    const estimate = gridWidth(width, columns, 32, 10);
    // Rounding each estimated width to physical pixels used to wrap the second poster.
    assert.ok(
      2 * Math.round(estimate * density) + Math.round(10 * density) > measured,
    );
    assert.deepEqual(gridRows(['a', 'b', 'c'], columns), [
      { offset: 0, items: ['a', 'b'], empty: 0 },
      { offset: 2, items: ['c'], empty: 1 },
    ]);
  }
});

test('resizing preserves catalog order and keeps incomplete rows aligned', () => {
  const items = Array.from({ length: 17 }, (_, index) => index);
  for (const [width, height, expected] of [
    [320, 640, 2],
    [393, 852, 2],
    [430, 932, 2],
    [599, 800, 2],
    [600, 960, 3],
    [640, 360, 3],
    [852, 393, 4],
    [768, 1024, 4],
    [1024, 768, 6],
    [1194, 834, 6],
    [360, 780, 2],
  ] as const) {
    const columns = catalogColumns(width, tabletLayout(width, height));
    assert.equal(columns, expected);
    const rows = gridRows(items, columns);
    assert.deepEqual(
      rows.flatMap((row) => row.items),
      items,
    );
    for (const [index, row] of rows.entries()) {
      assert.equal(row.offset, index * columns);
      assert.equal(row.items.length + row.empty, columns);
      if (index < rows.length - 1) assert.equal(row.empty, 0);
    }
  }
  assert.deepEqual(gridRows([], 2), []);
  assert.equal(gridRows(items, 0).length, items.length);
  assert.equal(gridRows(items, Number.NaN).length, items.length);
  assert.equal(gridRows(items.slice(0, 12), 6).length, 2);
});

test('hero follows the phone artboard and leaves landscape playback controls above the tabs', () => {
  assert.equal(discoverHeroHeight(393, 852), 212);
  for (const width of [320, 360, 412, 430]) {
    assert.ok(
      Math.abs(discoverHeroHeight(width, 852) - ((width - 32) * 212) / 361) <=
        0.5,
    );
  }
  for (const [width, height] of [
    [568, 320],
    [640, 360],
    [860, 400],
  ] as const) {
    const hero = discoverHeroHeight(width, height);
    assert.ok(hero >= 96 && hero + 106 + 106 <= height);
  }
});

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
      [46, 16],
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

test('detail preview respects the phone and tablet artboards and holds the paid label on narrow phones', () => {
  assert.deepEqual(detailEpisodeLayout(393, false), {
    columns: 5,
    tileWidth: 63,
  });
  assert.deepEqual(detailEpisodeLayout(1194, true), {
    columns: 12,
    tileWidth: 70,
  });
  for (const width of [
    320, 360, 390, 393, 430, 560, 768, 834, 999, 1000, 1194,
  ]) {
    const tablet = width >= 768;
    const { columns, tileWidth } = detailEpisodeLayout(width, tablet);
    for (const gap of tablet ? [18, 21] : [9]) {
      const row = columns * tileWidth + (columns - 1) * gap;
      assert.ok(row <= width - (tablet ? 112 : 40));
    }
    assert.ok(tileWidth >= 48);
  }
});

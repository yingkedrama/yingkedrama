import test from 'node:test';
import assert from 'node:assert/strict';
import { rotateBatch, filterSeries } from '../common/catalog';
import { tabletLayout, gridWidth } from '../common/poster-layout';
import type { Drama } from '../common/types';

test('recommended rows wrap without duplicates when a batch crosses the last item', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rotateBatch(ids, 4, 3), ['e', 'a', 'b']);
  assert.deepEqual(rotateBatch(ids, 11, 10), ['b', 'c', 'd', 'e', 'a']);
  assert.deepEqual(rotateBatch([], 0, 4), []);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e']);
});

test('series filtering retains catalog order and does not change the original page', () => {
  const base: Drama = {
    id: 'a',
    title: '甲',
    summary: '',
    categoryId: null,
    categoryName: null,
    coverUrl: null,
    episodeCount: 10,
    publishedCount: 5,
    seriesStatus: 'ongoing',
  };
  const items: Drama[] = [
    base,
    { ...base, id: 'b', seriesStatus: 'completed' },
    { ...base, id: 'c' },
  ];
  assert.deepEqual(
    filterSeries(items, 'ongoing').map((d) => d.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    filterSeries(items, 'completed').map((d) => d.id),
    ['b'],
  );
  filterSeries(items, 'all').reverse();
  assert.equal(items[0]?.id, 'a');
});

test('a rotated phone keeps the mobile player, both tablet orientations support multi-column pages', () => {
  for (const [width, height, tablet] of [
    [393, 852, false],
    [852, 393, false],
    [767, 1024, false],
    [768, 1024, true],
    [1194, 834, true],
    [1194, 539, false],
    [768, 540, true],
  ] as const) {
    assert.equal(tabletLayout(width, height), tablet);
    for (const [columns, inset, gap] of [
      [
        tablet ? (width >= 1024 ? 6 : 4) : 2,
        tablet ? 112 : 32,
        tablet ? 48 : 10,
      ],
      [
        tablet ? (width >= 1000 ? 12 : 8) : 5,
        tablet ? 148 : 40,
        tablet ? 18 : 9,
      ],
    ] as const) {
      const tile = gridWidth(width, columns, inset, gap);
      const spare = width - tile * columns - inset - gap * (columns - 1);
      assert.ok(tile > 0 && spare >= 0 && spare < columns);
    }
  }
});

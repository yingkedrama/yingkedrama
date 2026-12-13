import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { dramaCoverSetInput } from '@shortvideo/contracts';

test('the poster may double as the ranking image, but no slot may reuse the source or featured image', () => {
  const poster = randomUUID();
  const set = {
    rowVersion: '1',
    sourceAssetId: randomUUID(),
    posterAssetId: poster,
    rankingAssetId: poster,
    featuredAssetId: randomUUID(),
  };
  assert.deepEqual(dramaCoverSetInput.parse(set), set);
  assert.ok(
    dramaCoverSetInput.safeParse({ ...set, rankingAssetId: randomUUID() })
      .success,
  );
  for (const invalid of [
    { posterAssetId: set.sourceAssetId },
    { rankingAssetId: set.sourceAssetId },
    { rankingAssetId: set.featuredAssetId },
    { featuredAssetId: set.sourceAssetId },
    { featuredAssetId: set.posterAssetId },
  ])
    assert.ok(!dramaCoverSetInput.safeParse({ ...set, ...invalid }).success);
});

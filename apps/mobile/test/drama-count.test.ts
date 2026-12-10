import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dramaEpisodeLabel } from '../common/drama';
import type { Drama } from '../common/types';
const drama: Drama = {
  id: 'drama',
  title: '剧目',
  summary: '',
  categoryId: null,
  categoryName: null,
  coverUrl: null,
  episodeCount: 51,
  publishedCount: 37,
  seriesStatus: 'completed',
};
test('poster labels distinguish a partially published drama from the total number of episodes', () => {
  assert.equal(dramaEpisodeLabel(drama), '更新 37/51 集');
  assert.equal(dramaEpisodeLabel({ ...drama, publishedCount: 51 }), '全 51 集');
  assert.equal(
    dramaEpisodeLabel({ ...drama, seriesStatus: 'ongoing' }),
    '更新 37/51 集',
  );
  assert.equal(
    dramaEpisodeLabel({ ...drama, episodeCount: 36, publishedCount: 37 }),
    '全 37 集',
  );
});

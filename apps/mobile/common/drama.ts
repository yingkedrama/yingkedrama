import type { Drama } from './types';

export function dramaProgress(drama: Drama, publishedCount: number) {
  const count = publishedCount + ' 集';
  if (drama.seriesStatus === 'ongoing') return '已更新 ' + count + ' · 连载中';
  if (drama.seriesStatus === 'completed') {
    const prefix = publishedCount === drama.episodeCount ? '全 ' : '已更新 ';
    return prefix + count + ' · 已完结';
  }
  return count;
}

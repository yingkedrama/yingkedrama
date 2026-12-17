import type { Drama, SeriesFilter } from './types';

export const seriesFilters: { id: SeriesFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'ongoing', label: '连载中' },
  { id: 'completed', label: '已完结' },
];

export function rotateBatch<T>(items: T[], start: number, limit: number) {
  if (!items.length) return [];
  const index = start % items.length;
  return [...items.slice(index), ...items.slice(0, index)].slice(0, limit);
}

export function filterSeries(items: Drama[], series: SeriesFilter) {
  return items.filter(
    (item) => series === 'all' || item.seriesStatus === series,
  );
}

export function displayTime(input: string) {
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const time =
    String(date.getHours()).padStart(2, '0') +
    ':' +
    String(date.getMinutes()).padStart(2, '0');
  const now = new Date();
  const day =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
      ? '今天'
      : date.getMonth() + 1 + ' 月 ' + date.getDate() + ' 日';
  return day + ' ' + time;
}

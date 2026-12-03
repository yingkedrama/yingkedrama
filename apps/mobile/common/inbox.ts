import type { InboxKind } from './types';

export function inboxTitle(kind: InboxKind) {
  if (kind === 'comment') return '评论';
  if (kind === 'like') return '点赞';
  if (kind === 'follow') return '新增关注';
  return '通知';
}

export function inboxIcon(kind: InboxKind) {
  if (kind === 'comment') return '/static/glyphs/community-banner.png';
  if (kind === 'like') return '/static/glyphs/inbox-heart.png';
  if (kind === 'follow') return '/static/glyphs/user-round.png';
  return '/static/glyphs/inbox-bell.png';
}

export function inboxTime(createdAt: string, now = new Date()) {
  const time = new Date(createdAt);
  const minutes = Math.floor((now.getTime() - time.getTime()) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (time.toDateString() === now.toDateString())
    return Math.floor(minutes / 60) + ' 小时前';
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (time.toDateString() === yesterday.toDateString()) return '昨天';
  return time.getMonth() + 1 + ' 月 ' + time.getDate() + ' 日';
}

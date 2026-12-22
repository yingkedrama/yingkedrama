import { z } from 'zod';

export const rankingKind = z.enum(['popular', 'new', 'cp']);
export type RankingKind = z.infer<typeof rankingKind>;
export interface RankingItem {
  id: string;
  title: string;
  dramaTitle: string;
  coverUrl: string | null;
  categoryName: string | null;
  seriesStatus: 'ongoing' | 'completed';
  publishedCount: number;
  score: number;
  cpMonth?: string;
  cpAvatars?: { name: string; url: string | null }[];
}

export interface CheckinState {
  rewardDate: string;
  claimedToday: boolean;
  cycleDay: number;
  reward: number;
  rewardSchedule: number[];
  balance: number;
}

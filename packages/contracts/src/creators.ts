import { z } from 'zod';
import type { AccountAvatar } from './commerce';

export const creatorWebToken = /^ykcw\.[a-f0-9]{64}$/;

export const creatorSearch = z.string().trim().min(1).max(254);
export const creatorStatusInput = z.object({ enabled: z.boolean() }).strict();
export const creatorWorksQuery = z
  .object({
    cursor: z.uuid().optional(),
    days: z.coerce
      .number()
      .pipe(z.union([z.literal(7), z.literal(30)]))
      .default(7),
  })
  .strict();

export const creatorCoverSlot = z.enum([
  'poster',
  'ranking',
  'featured',
  'cp',
  'source',
]);
export type CreatorCoverSlot = z.infer<typeof creatorCoverSlot>;
export interface CreatorCoverPreview {
  url: string;
}

export const creatorReportQuery = creatorWorksQuery.omit({ cursor: true });

export interface CreatorExport {
  overview: Required<
    Pick<
      CreatorOverview,
      'workCount' | 'plays' | 'viewers' | 'favorites' | 'sales' | 'salesDays'
    >
  >;
  works: Omit<CreatorWork, 'coverUrl' | 'boundAt'>[];
}

export interface CreatorOption {
  id: string;
  displayName: string;
}

export type CreatorWebProfile = CreatorOption & AccountAvatar;

export interface CreatorSale {
  currency: string;
  netMinor: string;
}

type CreatorMetrics = {
  plays: number;
  viewers: number;
  favorites: number;
  sales: CreatorSale[] | null;
};
export interface AdminCreatorReport extends CreatorMetrics {
  workCount: number;
  items: (CreatorMetrics & { id: string; title: string })[];
  nextCursor: string | null;
}

export interface CreatorSalesDay {
  endsAt: string;
  sales: CreatorSale[];
}

export interface CreatorWorkPerformance {
  id: string;
  title: string;
  plays: number;
  previousPlays: number;
  previousComplete: boolean;
  categoryName?: string | null;
  episodeCount?: number;
  coverUrl?: string | null;
}

export interface CreatorOverview {
  totalPlays?: number;
  workCount: number;
  plays: number;
  viewers: number;
  favorites: number;
  sales: CreatorSale[];
  salesDays?: CreatorSalesDay[];
  previous?: { plays: number; viewers: number; sales: CreatorSale[] } | null;
  topWorks?: CreatorWorkPerformance[];
}

export interface CreatorWebLogin {
  accessToken: string;
  expiresAt: string;
  creator: CreatorWebProfile;
}

export interface CreatorWork extends CreatorWorkPerformance {
  boundAt: string;
  viewers: number;
  previousViewers: number;
  favorites: number;
  sales: CreatorSale[];
}

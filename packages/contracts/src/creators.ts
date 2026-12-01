import { z } from 'zod';
import { phone } from './commerce';

export const creatorWebToken = /^ykcw\.[a-f0-9]{64}$/;
export const creatorWebPhone = z.object({ phone }).strict();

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

export interface CreatorOption {
  id: string;
  displayName: string;
}

export interface CreatorSale {
  currency: string;
  netMinor: string;
}

export interface CreatorOverview {
  workCount: number;
  plays: number;
  viewers: number;
  favorites: number;
  sales: CreatorSale[];
}

export interface CreatorWebLogin {
  accessToken: string;
  expiresAt: string;
  creator: CreatorOption;
}

export interface CreatorWork {
  id: string;
  title: string;
  boundAt: string;
  plays: number;
  viewers: number;
  previousPlays: number;
  previousViewers: number;
  previousComplete: boolean;
  favorites: number;
  sales: CreatorSale[];
}

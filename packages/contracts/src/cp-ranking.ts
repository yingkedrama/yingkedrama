import { z } from 'zod';

export const castInput = z
  .array(
    z
      .object({
        id: z.uuid(),
        actorName: z.string().trim().min(1).max(80),
        characterName: z.string().trim().min(1).max(80),
        imageAssetId: z.uuid().nullable(),
      })
      .strict(),
  )
  .max(30)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length,
  );

export type CastInput = z.infer<typeof castInput>;
export type CastMember = CastInput[number] & { imageUrl: string | null };

export const cpMonth = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
export const cpVoteInput = z
  .object({
    month: cpMonth,
    clientId: z.uuid(),
    circles: z.number().int().positive().max(2_147_483_647),
  })
  .strict();

export const cpEntryInput = z
  .object({
    name: z.string().trim().min(1).max(80).nullable(),
    enabled: z.boolean(),
    firstCastId: z.uuid().nullable(),
    secondCastId: z.uuid().nullable(),
    rowVersion: z.string().regex(/^[1-9]\d{0,17}$/),
  })
  .strict()
  .refine(
    (entry) =>
      (entry.firstCastId === null && entry.secondCastId === null) ||
      (entry.firstCastId !== null &&
        entry.secondCastId !== null &&
        entry.firstCastId.toLowerCase() !== entry.secondCastId.toLowerCase()),
  )
  .refine((entry) => !entry.enabled || !!entry.name);

export const cpAdjustmentInput = z
  .object({
    score: z.number().int().min(0).max(9_000_000_000_000_000),
    rowVersion: z.string().regex(/^\d{1,18}$/),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export interface CpScore {
  userCircles: number;
  score: number;
  scoreVersion: string;
}

export interface CpAdminEntry extends CpScore {
  id: string;
  title: string;
  published: boolean;
  name: string | null;
  enabled: boolean;
  firstCastId: string | null;
  secondCastId: string | null;
  rowVersion: string;
}

export interface CpVoteReceipt {
  id: string;
  month: string;
  balance: number;
  score: number;
}

export const cpRewards = [
  { cashMinor: 300_000, arivoMinor: 200_000, banner: true },
  { cashMinor: 200_000, arivoMinor: 100_000, banner: true },
  { cashMinor: 70_000, arivoMinor: 50_000, banner: false },
  { cashMinor: 40_000, arivoMinor: 40_000, banner: false },
  { cashMinor: 20_000, arivoMinor: 30_000, banner: false },
] as const;

export interface CpWinner {
  rank: number;
  dramaId: string;
  dramaTitle: string;
  cpName: string;
  score: number;
  userCircles: number;
  cashMinor: number;
  arivoMinor: number;
  banner: boolean;
}
export interface CpResult {
  month: string;
  settledAt: string;
  winners: CpWinner[];
}

export interface CpHistoryItem {
  id: string;
  kind: 'vote' | 'adjustment';
  delta: number;
  score: number;
  reason: string | null;
  operatorId: string | null;
  createdAt: string;
}

import { z } from 'zod';
import { productCurrencies } from './commerce';
import type { Product } from './commerce';
import type { Page } from './index';
import { dramaPricingInput } from './drama-pricing';
import type { DramaPricing, DramaPricingInput } from './drama-pricing';

const saleStatus = z.enum(['active', 'disabled']);
const accessPolicy = z.enum(['free', 'paid']);
const target = { episodeId: z.uuid().nullable(), saleStatus };

export const productQuoteInput = z
  .discriminatedUnion('action', [
    z
      .object({
        ...target,
        action: z.literal('price'),
        currency: z.enum(productCurrencies),
        amountMinor: z.number().int().min(1).max(100_000_000),
        accessPolicy: accessPolicy.optional(),
      })
      .strict(),
    z.object({ ...target, action: z.literal('sale') }).strict(),
    z
      .object({ action: z.literal('schedule'), pricing: dramaPricingInput })
      .strict(),
  ])
  .refine(
    (input) =>
      input.action !== 'price' ||
      !input.accessPolicy ||
      input.episodeId !== null,
    '只有单集可设置观看规则',
  );

export const productQuoteStatuses = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export type ProductQuoteStatus = (typeof productQuoteStatuses)[number];

export const creatorProductQuoteQuery = z
  .object({ cursor: z.uuid().optional() })
  .strict();
export const adminProductQuoteQuery = creatorProductQuoteQuery.extend({
  status: z.enum([...productQuoteStatuses, 'all']).default('pending'),
});
export const productQuoteDecision = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve') }).strict(),
  z
    .object({
      decision: z.literal('reject'),
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

export type ProductQuoteInput = z.infer<typeof productQuoteInput>;
export type ProductQuoteDecision = z.infer<typeof productQuoteDecision>;
export interface ProductQuoteDecisionResult {
  ok: true;
  preparing?: true;
}

export interface ProductQuote {
  id: string;
  dramaId: string;
  dramaTitle: string;
  episodeId: string | null;
  episodeNo: number | null;
  creatorName: string;
  action: ProductQuoteInput['action'];
  saleStatus: Product['status'];
  currency: string | null;
  amountMinor: number | null;
  accessPolicy: 'free' | 'paid' | null;
  currentSaleStatus: Product['status'] | null;
  currentPrices: Pick<Product['prices'][number], 'currency' | 'amountMinor'>[];
  currentAccessPolicy: 'free' | 'paid' | null;
  pricing: DramaPricingInput | null;
  currentPricing: DramaPricing | null;
  mediaPreparation?: { ready: number; total: number } | null;
  mediaFailure?: string | null;
  status: ProductQuoteStatus;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export function proposedQuoteAccess(
  quote: Pick<ProductQuote, 'episodeId' | 'saleStatus'> & {
    accessPolicy?: ProductQuote['accessPolicy'] | undefined;
  },
): ProductQuote['accessPolicy'] {
  if (!quote.episodeId) return null;
  return quote.saleStatus === 'active' ? 'paid' : (quote.accessPolicy ?? null);
}

export interface CreatorPricing {
  products: Product[];
  episodePolicies: Record<string, 'free' | 'paid'>;
  pricing: DramaPricing | null;
  quotes: Page<ProductQuote>;
}
export const productQuoteStatusLabels: Record<ProductQuoteStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
  withdrawn: '已撤回',
};

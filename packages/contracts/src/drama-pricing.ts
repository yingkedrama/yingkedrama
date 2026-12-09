import { z } from 'zod';
import { productCurrencies } from './commerce';
import { maxEpisodeNo } from './episode-upload';
import { formatProductAmount } from './money';

const money = z.number().int().min(1).max(100_000_000);
export const dramaPricingInput = z.union([
  z
    .object({
      paidFromEpisode: z.number().int().min(1).max(maxEpisodeNo),
      currency: z.enum(productCurrencies),
      episodeAmountMinor: money,
      dramaAmountMinor: money,
    })
    .strict(),
  z
    .object({
      paidFromEpisode: z.null(),
      currency: z.null(),
      episodeAmountMinor: z.null(),
      dramaAmountMinor: z.null(),
    })
    .strict(),
]);
export const dramaPricingUpdate = z
  .object({
    pricing: dramaPricingInput,
    rowVersion: z
      .string()
      .regex(/^[1-9]\d*$/)
      .nullable(),
  })
  .strict();
export type DramaPricingInput = z.infer<typeof dramaPricingInput>;
export type DramaPricing = DramaPricingInput & { rowVersion: string };

export function describeDramaPricing(pricing: DramaPricingInput | null) {
  if (!pricing) return '沿用当前商品与分集设置';
  if (pricing.paidFromEpisode === null) return '全剧免费观看';
  const { paidFromEpisode, currency, episodeAmountMinor, dramaAmountMinor } =
    pricing;
  return [
    paidFromEpisode === 1
      ? '第 1 集起全部付费'
      : `前 ${paidFromEpisode - 1} 集免费，第 ${paidFromEpisode} 集起付费`,
    '单集 ' + formatProductAmount(episodeAmountMinor, currency),
    '整剧买断 ' + formatProductAmount(dramaAmountMinor, currency),
  ].join(' · ');
}

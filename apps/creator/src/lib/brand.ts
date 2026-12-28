import { brandFor } from '@shortvideo/contracts/brand';

export const brand = brandFor(process.env.NEXT_PUBLIC_REWARD_BRAND);
export const brandIcon =
  brand.id === 'ouba' ? '/ouba.png' : '/creator-mark.png';

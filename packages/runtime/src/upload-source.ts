import { z } from 'zod';

export const sourceEtags = z
  .array(z.string().regex(/^"[a-zA-Z0-9._-]{1,128}"$/))
  .min(1)
  .max(684);
export const sourceSha256 = z
  .array(z.string().regex(/^[a-f0-9]{64}$/))
  .min(1)
  .max(684);
export function fragmentKey(base: string, part: number) {
  if (!Number.isSafeInteger(part) || part < 1 || part > 684)
    throw new Error('Invalid source fragment');
  return base + '/parts/' + part;
}

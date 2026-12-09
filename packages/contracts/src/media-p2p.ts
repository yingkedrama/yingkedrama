import { z } from 'zod';

export const peerQuality = z.enum(['480p', '720p']);
export const peerSegment = z.string().regex(/^seg[0-9]{5}\.ts$/);
export const peerJoin = z
  .object({
    playback: z.uuid(),
    quality: peerQuality,
    upload: z.boolean(),
  })
  .strict();
export const peerSignal = z
  .object({
    to: z.uuid(),
    type: z.enum(['offer', 'answer', 'ice']),
    data: z.string().min(1).max(12_288),
  })
  .strict();
export const peerGrant = z
  .object({
    from: z.uuid(),
    segment: peerSegment,
  })
  .strict();
export const peerConsume = z
  .object({
    ticket: z.string().min(1).max(2048),
  })
  .strict();

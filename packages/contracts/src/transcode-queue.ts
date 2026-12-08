import { z } from 'zod';

export const transcodeQueueQuery = z.object({
  view: z.enum(['active', 'failed', 'completed']).default('active'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.uuid().optional(),
});
export type TranscodeQueueQuery = z.infer<typeof transcodeQueueQuery>;
export interface TranscodeQueueItem {
  id: string;
  dramaId: string | null;
  dramaTitle: string;
  episodeId: string | null;
  episodeNo: number | null;
  episodeTitle: string;
  episodeDeleted: boolean;
  status: 'pending' | 'queued' | 'running' | 'failed' | 'succeeded';
  progress: number;
  attempts: number;
  maxAttempts: number;
  queuePosition: number | null;
  leaseExpired: boolean;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string;
  errorSummary: string | null;
}
export interface TranscodeQueueSnapshot {
  checkedAt: string;
  counts: {
    running: number;
    waiting: number;
    failed: number;
    completed24h: number;
    expired: number;
  };
  items: TranscodeQueueItem[];
  nextCursor: string | null;
  cursorReset: boolean;
  dispatch: 'available' | 'paused' | 'unavailable';
  orderTruncated: boolean;
}

import { env, redis } from '@shortvideo/runtime';
import { z } from 'zod';
import { budget } from '@shortvideo/runtime/security';
import type {
  TranscodeQueueQuery,
  TranscodeQueueSnapshot,
} from '@shortvideo/contracts';
import { transcodeQueueSnapshot } from '../repositories/transcode-queue';

const inspection = z.tuple([z.number(), z.number(), z.array(z.string())]);
// BullMQ 6 FIFO deliveries are consumed from the right of wait. Read pause state,
// length and at most 1000 IDs atomically, using the bounded command-timeout
// client rather than the Worker's unlimited-retry queue connection.
const inspectQueue = `
  local paused=redis.call('HEXISTS',KEYS[1],'paused')
  local list=KEYS[2]
  if paused==1 then list=KEYS[3] end
  return {paused,redis.call('LLEN',list),redis.call('LRANGE',list,-1000,-1)}
`;

export async function readTranscodeQueue(
  input: TranscodeQueueQuery,
): Promise<TranscodeQueueSnapshot> {
  return budget('admin-transcode-queue', 2, async () => {
    let deliveries: string[] = [];
    let dispatch: TranscodeQueueSnapshot['dispatch'] = 'unavailable';
    let orderTruncated = false;
    try {
      // Read IDs only, oldest delivery first. Never read every job/payload or
      // expose Redis-only deliveries as durable tasks. Old attempts cannot rank.
      const base = env.BULLMQ_PREFIX + ':transcodes:';
      const [paused, count, ids] = inspection.parse(
        await redis.eval(
          inspectQueue,
          3,
          base + 'meta',
          base + 'wait',
          base + 'paused',
        ),
      );
      dispatch = paused ? 'paused' : 'available';
      if (!paused) deliveries = ids.reverse();
      orderTruncated = count > 1000;
    } catch {
      // A bounded database read still shows durable tasks, without inventing
      // queue positions when the scheduling dependency cannot be inspected.
    }
    return {
      ...(await transcodeQueueSnapshot(input, deliveries)),
      dispatch,
      orderTruncated,
    };
  });
}

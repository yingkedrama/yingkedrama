import { materializePlatformSecrets } from '@shortvideo/runtime/platform-secrets';
import { validateRuntime } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { z } from 'zod';
import { query, pool } from '@shortvideo/database';
import {
  env,
  redis,
  key,
  queueConnection,
  transcodes,
  connectRuntime,
  closeRuntime,
  storage,
} from '@shortvideo/runtime';
import { buildNextTrial } from './trials';
import { processTask } from './pipeline';
import { completePaidQuotes, paidQuoteApiOrigin } from './paid-quotes';

materializePlatformSecrets('worker');
validateRuntime('worker');
await connectRuntime();
await pool.query('SELECT 1');
const concurrency = env.MEDIA_WORKER_CONCURRENCY;
const quoteApiOrigin = paidQuoteApiOrigin(process.env.API_INTERNAL_URL);
if (!quoteApiOrigin)
  console.warn(
    'API_INTERNAL_URL is missing. Automatic paid quote completion is unavailable.',
  );
const worker = new Worker(
  'transcodes',
  async (job) => {
    const data = z
      .object({ schemaVersion: z.literal(1), taskId: z.uuid() })
      .strict()
      .parse(job.data);
    await processTask(data.taskId);
  },
  { connection: queueConnection, prefix: env.BULLMQ_PREFIX, concurrency },
);
worker.on('error', () => console.error('Media queue temporarily unavailable.'));
worker.on('failed', () =>
  console.error('Media queue delivery failed; database recovery will retry.'),
);
let busy = false;
let completingQuotes = false;
let historyCleanupAt = 0;
async function cleanHistory() {
  const records = await query(`DELETE FROM idempotency_records WHERE ctid IN (
    SELECT ctid FROM idempotency_records WHERE created_at<now()-interval '7 days' LIMIT 500
  ) RETURNING 1`);
  const devices = await query(`DELETE FROM user_devices WHERE ctid IN (
    SELECT ctid FROM user_devices WHERE expires_at<now() ORDER BY expires_at LIMIT 500
  ) RETURNING 1`);
  const sessions = await query(`DELETE FROM playback_sessions WHERE ctid IN (
    SELECT ctid FROM playback_sessions WHERE expires_at<now() ORDER BY expires_at LIMIT 500
  ) RETURNING 1`);
  const events = await query(`DELETE FROM playback_events WHERE ctid IN (
    SELECT ctid FROM playback_events WHERE received_at<now()-interval '60 days' ORDER BY received_at LIMIT 500
  ) RETURNING 1`);
  if ([records, devices, sessions, events].some((rows) => rows.length === 500))
    historyCleanupAt = Date.now() + 30_000;
}
async function maintain() {
  if (busy) return;
  busy = true;
  try {
    // Exhausted leases become visible failures rather than remaining in running forever.
    await query(
      `WITH failed AS(UPDATE transcode_jobs SET status='failed',error_code='LEASE_EXPIRED',error_summary='处理进程中断，请重试',locked_until=NULL,updated_at=now() WHERE status='running' AND locked_until<now() AND attempts>=max_attempts RETURNING media_version_id) UPDATE media_versions SET status='failed',updated_at=now() WHERE id IN(SELECT media_version_id FROM failed)`,
    );
    const jobs = await query<{ id: string; attempts: number }>(
      `SELECT id,attempts FROM transcode_jobs WHERE next_attempt_at<=now() AND attempts<max_attempts AND (status IN('pending','queued') OR(status='running' AND locked_until<now())) ORDER BY next_attempt_at,id LIMIT 20`,
    );
    for (const job of jobs) {
      const jobId = `${job.id}-${job.attempts}`;
      const existing = await transcodes.getJob(jobId);
      if (
        existing &&
        ((await existing.isCompleted()) || (await existing.isFailed()))
      )
        await existing.remove();
      await transcodes.add(
        'transcode',
        { schemaVersion: 1, taskId: job.id },
        { jobId },
      );
      await query(
        `UPDATE transcode_jobs SET status='queued',updated_at=now() WHERE id=$1 AND status='pending'`,
        [job.id],
      );
    }
    const events = await query<{
      id: string;
      aggregate_type: string;
      aggregate_id: string;
      aggregate_revision: string;
    }>(
      `SELECT id,aggregate_type,aggregate_id,aggregate_revision::text FROM outbox_events WHERE attempts<max_attempts AND next_attempt_at<=now() AND(status IN('pending','failed') OR(status='processing' AND locked_until<now())) ORDER BY created_at,id LIMIT 50`,
    );
    for (const e of events) {
      const token = randomUUID();
      const claimed = await query(
        `UPDATE outbox_events SET status='processing',attempts=attempts+1,attempt_token=$2,locked_until=now()+interval '30 seconds' WHERE id=$1 AND attempts<max_attempts AND(status IN('pending','failed') OR(status='processing' AND locked_until<now())) RETURNING id`,
        [e.id, token],
      );
      if (!claimed.length) continue;
      try {
        if (
          /^media-p2p:(user|identity|drama|episode|playback)$/.test(
            e.aggregate_type,
          )
        )
          await redis.publish(
            key('media-p2p:v1:revoke:' + e.aggregate_type.slice(10)),
            e.aggregate_id,
          );
        else if (
          ['home', 'drama', 'episodes', 'categories'].includes(e.aggregate_type)
        )
          await advanceCacheRevision(
            redis,
            key(e.aggregate_type + ':' + e.aggregate_id),
            e.aggregate_revision,
          );
        await query(
          `UPDATE outbox_events SET status='processed',processed_at=now(),locked_until=NULL WHERE id=$1 AND attempt_token=$2`,
          [e.id, token],
        );
      } catch {
        await query(
          `UPDATE outbox_events SET status='failed',locked_until=NULL,next_attempt_at=now()+LEAST(300,power(2,attempts)::int)*interval '1 second' WHERE id=$1 AND attempt_token=$2`,
          [e.id, token],
        );
      }
    }
    const expired = await query<{
      id: string;
      bucket: string;
      object_key: string;
      multipart_upload_id: string | null;
    }>(
      `SELECT id,bucket,object_key,multipart_upload_id FROM upload_sessions WHERE transport='multipart' AND status IN('uploading','uploaded') AND expires_at<now() AND ($1 OR multipart_upload_id IS NULL) ORDER BY expires_at,id LIMIT 10`,
      [env.WORKER_UPLOAD_CLEANUP === 'true'],
    );
    for (const u of expired) {
      if (u.multipart_upload_id)
        await storage
          .abort(u.bucket, u.object_key, u.multipart_upload_id)
          .catch(() => {});
      await query(
        `UPDATE upload_sessions SET status='expired',updated_at=now() WHERE id=$1 AND status IN('uploading','uploaded')`,
        [u.id],
      );
    }
    if (Date.now() >= historyCleanupAt) {
      historyCleanupAt = Date.now() + 10 * 60_000;
      await cleanHistory();
    }
  } catch {
    console.error('Media maintenance paused; will retry.');
  } finally {
    busy = false;
  }
}
await maintain();
const timer = setInterval(() => {
  void maintain();
}, 3000);
let preparingTrial = false;
const trialTimer = setInterval(() => {
  if (preparingTrial) return;
  preparingTrial = true;
  void buildNextTrial()
    .catch(() => console.error('Preview generation failed; will retry.'))
    .finally(() => {
      preparingTrial = false;
    });
}, 10000);
const quoteTimer = setInterval(() => {
  if (!quoteApiOrigin || completingQuotes) return;
  completingQuotes = true;
  void completePaidQuotes(quoteApiOrigin)
    .catch(() => console.error('Paid quote completion paused; will retry.'))
    .finally(() => {
      completingQuotes = false;
    });
}, 10000);
console.log(`Media worker ready (concurrency ${concurrency}).`);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    clearInterval(timer);
    clearInterval(quoteTimer);
    clearInterval(trialTimer);
    void worker.close().then(async () => {
      while (busy || completingQuotes || preparingTrial)
        await new Promise((r) => setTimeout(r, 100));
      await closeRuntime();
      await pool.end();
      process.exit(0);
    });
  });

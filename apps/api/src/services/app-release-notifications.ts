import { randomUUID } from 'node:crypto';
import { query, transaction } from '@shortvideo/database';
import type { Actor } from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import * as jobs from '../repositories/app-release-notifications';
import { findRelease } from '../repositories/app-releases';
import {
  sendUpdatePush,
  updatePushConfiguration,
} from '../adapters/update-push';
import { ApiError, requireRow } from '../errors';

export async function dispatchReleaseNotifications(
  releaseId: string | null = null,
  limit = 1,
) {
  const configured = updatePushConfiguration() !== null;
  if (!configured) return { configured, attempted: 0, sent: 0 };
  await query(`WITH expired AS (SELECT id FROM app_release_notifications
    WHERE created_at<=now()-interval '3 days'
    AND (status IN ('pending','failed') OR (status='sending' AND lease_until<now()))
    ORDER BY created_at,id LIMIT 50 FOR UPDATE SKIP LOCKED)
    UPDATE app_release_notifications SET status='skipped',last_error='expired',
    lease_token=NULL,lease_until=NULL WHERE id IN (SELECT id FROM expired)`);
  await query(`WITH exhausted AS (
    SELECT id FROM app_release_notifications WHERE status='sending' AND attempts=8 AND lease_until<now()
    ORDER BY lease_until,id LIMIT 50 FOR UPDATE SKIP LOCKED
  ) UPDATE app_release_notifications SET status='failed',last_error='delivery_failed',
    lease_token=NULL,lease_until=NULL WHERE id IN (SELECT id FROM exhausted)`);
  let attempted = 0,
    sent = 0;
  for (let i = 0; i < Math.min(3, Math.max(0, limit)); i++) {
    const token = randomUUID();
    const job = await jobs.claimReleaseNotification(token, releaseId);
    if (!job) break;
    attempted++;
    try {
      const release = await findRelease(job.releaseId);
      const [latest] = await query<{ current: boolean }>(
        `SELECT NOT EXISTS(
        SELECT 1 FROM app_release_notifications WHERE release_id=$1 AND release_revision>$2) AS current`,
        [job.releaseId, job.revision],
      );
      if (!release || release.status !== 'published' || !latest?.current) {
        await jobs.settleReleaseNotification(
          job.id,
          token,
          'skipped',
          null,
          'release_inactive',
        );
        continue;
      }
      const taskId = await sendUpdatePush({
        requestId: job.id.replaceAll('-', ''),
        releaseId: release.id,
        versionCode: release.versionCode,
        versionName: release.versionName,
      });
      await jobs.settleReleaseNotification(job.id, token, 'sent', taskId, null);
      sent++;
    } catch {
      await jobs.settleReleaseNotification(
        job.id,
        token,
        'failed',
        null,
        'delivery_failed',
      );
    }
  }
  return { configured, attempted, sent };
}

export async function retryReleaseNotification(
  actor: Actor,
  requestId: string,
  id: string,
  rowVersion: string,
) {
  if (actor.role !== 'system_admin')
    throw new ApiError(
      403,
      'SYSTEM_ADMIN_REQUIRED',
      '仅系统管理员可发送更新通知',
    );
  if (!updatePushConfiguration())
    throw new ApiError(
      503,
      'UPDATE_PUSH_NOT_CONFIGURED',
      '请先完成 UniPush 2.0 推送配置',
    );
  await transaction(async (db) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('app-release:direct-android',0))",
    );
    const release = requireRow(await findRelease(id, db));
    if (release.status !== 'published' || release.rowVersion !== rowVersion)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        '版本已改变或停止分发，请刷新',
      );
    const [existing] = await query<{
      id: string;
      attempts: number;
      status: string;
    }>(
      `SELECT id,attempts,status FROM app_release_notifications WHERE release_id=$1
       ORDER BY release_revision DESC LIMIT 1 FOR UPDATE`,
      [id],
      db,
    );
    if (!existing) await jobs.enqueueReleaseNotification(db, id, rowVersion);
    else if (existing.status === 'sent' || existing.status === 'sending')
      return;
    else if (existing.status === 'skipped' || existing.attempts >= 8)
      throw new ApiError(
        409,
        'UPDATE_PUSH_EXHAUSTED',
        '此通知已停止重试，请检查服务配置',
      );
    else
      await db.query(
        `UPDATE app_release_notifications SET next_attempt_at=now() WHERE id=$1`,
        [existing.id],
      );
    await audit(
      db,
      actor,
      requestId,
      'app-release.notification.retry',
      'app-release',
      id,
    );
  });
  await dispatchReleaseNotifications(id);
  return { notification: await jobs.latestReleaseNotification(id) };
}

import { randomUUID } from 'node:crypto';
import { changed, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { key, redis, storage } from '@shortvideo/runtime';
import {
  dramaPricingInput,
  maxDramaEpisodes,
  uuid,
} from '@shortvideo/contracts';
import type { Actor } from '@shortvideo/contracts';
import { z } from 'zod';
import { ApiError, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import { episodesForEdit, lockEpisodeList } from '../repositories/content';
import { dramaPricing } from '../repositories/drama-pricing';
import * as repo from '../repositories/paid-media-transition';
import type { TransitionCandidate } from '../repositories/paid-media-transition';
import { requirePaymentChannel, refreshEpisodeAccess } from './commerce';
import { applyDramaPricing } from './drama-pricing';

export const transitionInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('rule'),
      pricing: dramaPricingInput,
      rowVersion: z.string().regex(/^\d+$/).nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('episode'), episodeId: uuid }).strict(),
]);
export type TransitionRequest = z.infer<typeof transitionInput>;
type Review = { id: string; versionId: string };
const manualLimit = 100;
const system = { role: 'system' } as const;

const conflict = () =>
  new ApiError(
    409,
    'PAID_TRANSITION_CHANGED',
    '成片或付费规则已变化，请重新准备',
  );
const absent = () =>
  new ApiError(409, 'PAID_TRANSITION_EMPTY', '没有需要准备新成片的免费分集');
const notReady = () =>
  new ApiError(409, 'PAID_TRANSITION_NOT_READY', '请验收所有已就绪的新成片');
const automaticOnly = () =>
  new ApiError(
    409,
    'PAID_TRANSITION_AUTOMATIC',
    '报价正在处理，成片就绪后自动切换',
  );

async function targets(
  db: Db,
  dramaId: string,
  input: TransitionRequest,
  limit: number,
) {
  const current = await dramaPricing(dramaId, db);
  if (input.kind === 'rule') {
    if ((current?.rowVersion ?? null) !== input.rowVersion)
      throw new ApiError(
        409,
        'DRAMA_PRICING_CHANGED',
        '付费规则已变更，请刷新后重新提交',
      );
  } else if (current) {
    throw new ApiError(
      409,
      'DRAMA_PRICING_MANAGED',
      '请在整剧付费规则中准备成片',
    );
  }
  return repo.transitionTargets(
    db,
    dramaId,
    {
      episodeId: input.kind === 'episode' ? input.episodeId : null,
      paidFromEpisode:
        input.kind === 'rule' ? input.pricing.paidFromEpisode : null,
    },
    limit + 1,
  );
}

export async function paidTransitionStatus(dramaId: string) {
  const entry = await repo.pendingTransition(dramaId);
  if (!entry) return null;
  const { kind } = transitionInput.parse(entry.request);
  const automatic = entry.quoteId !== null;
  return {
    id: entry.id,
    kind,
    automatic,
    episodes: (
      await repo.transitionCandidates(
        entry.id,
        automatic ? maxDramaEpisodes : manualLimit,
      )
    ).map((c) => ({
      id: c.id,
      episodeNo: c.episodeNo,
      versionId: c.newVersion,
      status: c.status,
      jobStatus: c.jobStatus,
    })),
  };
}

// The caller holds the drama's episode-list lock and the affected episode rows.
export async function prepareTransition(
  db: Db,
  actor: Actor,
  requestId: string,
  dramaId: string,
  input: TransitionRequest,
  payments: boolean,
  quoteId?: string,
) {
  const limit = quoteId ? maxDramaEpisodes : manualLimit;
  const affected = await targets(db, dramaId, input, limit);
  if (!affected.length) return false;
  requirePaymentChannel(payments);
  if (affected.length > limit)
    throw new ApiError(
      409,
      'PAID_TRANSITION_LIMIT',
      `每批最多准备 ${limit} 集`,
    );
  if (affected.some((item) => item.uploadPending))
    throw new ApiError(
      409,
      'PAID_TRANSITION_UPLOAD_PENDING',
      '请先处理已在上传或待验收的分集',
    );
  const existing = await repo.pendingTransition(dramaId, db);
  const id = existing?.id ?? randomUUID();
  if (existing) {
    if (
      !quoteId ||
      existing.quoteId ||
      JSON.stringify(transitionInput.parse(existing.request)) !==
        JSON.stringify(transitionInput.parse(input))
    )
      throw new ApiError(
        409,
        'PAID_TRANSITION_PENDING',
        '该剧已有待切换付费成片，请先处理',
      );
    await lockedCandidates(db, dramaId, id, input, limit);
    await repo.authorizeTransition(db, id, quoteId, randomUUID());
  } else {
    await repo.insertTransition(
      db,
      id,
      dramaId,
      input,
      affected,
      quoteId ? { quoteId, token: randomUUID() } : null,
    );
  }
  await audit(db, actor, requestId, 'paid-media.prepare', 'drama', dramaId, {
    id,
    episodes: affected.length,
    ...(quoteId ? { quoteId } : {}),
  });
  return true;
}

export async function preparePaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  input: TransitionRequest,
  payments: boolean,
) {
  requirePaymentChannel(payments);
  await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    await episodesForEdit(db, dramaId);
    if (
      !(await prepareTransition(db, actor, requestId, dramaId, input, payments))
    )
      throw absent();
  });
  return paidTransitionStatus(dramaId);
}

export async function cancelPaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  id: string,
) {
  await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    const entry = requireRow(await repo.pendingTransition(dramaId, db));
    if (entry.id !== id) throw conflict();
    await repo.cancelTransition(
      db,
      id,
      entry.quoteId ? '付费成片准备已取消，可重新通过申请' : null,
    );
    await audit(db, actor, requestId, 'paid-media.cancel', 'drama', dramaId, {
      id,
    });
  });
}

const finished = (c: TransitionCandidate) =>
  c.status === 'ready' && c.jobStatus === 'succeeded' && c.output !== null;

async function lockedCandidates(
  db: Db,
  dramaId: string,
  id: string,
  input: TransitionRequest,
  limit: number,
) {
  const affected = await targets(db, dramaId, input, limit);
  const current = await repo.transitionCandidates(id, limit + 1, db);
  const byId = new Map(affected.map((a) => [a.id, a]));
  if (
    !current.length ||
    current.length > limit ||
    affected.length !== current.length ||
    current.some((c) => {
      const target = byId.get(c.id);
      return (
        !target ||
        target.uploadPending ||
        c.oldVersion !== target.oldVersion ||
        c.revision !== target.revision
      );
    })
  )
    throw conflict();
  return current;
}

async function recordSwitch(
  db: Db,
  actor: Actor | typeof system,
  requestId: string,
  dramaId: string,
  id: string,
  candidates: TransitionCandidate[],
  quoteId?: string,
) {
  const revision = await changed(db, 'episodes', dramaId);
  await repo.markTransitionApplied(db, id);
  await audit(db, actor, requestId, 'paid-media.confirm', 'drama', dramaId, {
    id,
    versions: candidates.map(({ id, newVersion }) => ({
      id,
      versionId: newVersion,
    })),
    ...(quoteId ? { quoteId } : {}),
  });
  return { ids: candidates.map((c) => c.id), revision };
}

async function notifySwitch(
  dramaId: string,
  active: { ids: string[]; revision: string },
) {
  await refreshEpisodeAccess({ dramaId, revision: active.revision });
  // The DB trigger already persists each revocation for the worker to deliver.
  await Promise.allSettled(
    active.ids.map((episode) =>
      redis.publish(key('media-p2p:v1:revoke:episode'), episode),
    ),
  );
}

export async function confirmPaidTransition(
  actor: Actor,
  requestId: string,
  dramaId: string,
  id: string,
  reviews: Review[],
  payments: boolean,
) {
  requirePaymentChannel(payments);
  const preview = await repo.pendingTransition(dramaId);
  if (preview?.id !== id) throw conflict();
  if (preview.quoteId) throw automaticOnly();
  const prepared = await repo.transitionCandidates(id, manualLimit + 1);
  const reviewed = new Map(reviews.map((entry) => [entry.id, entry.versionId]));
  if (!prepared.length || prepared.length !== reviews.length) throw conflict();
  for (const c of prepared) {
    if (!finished(c) || !c.output || reviewed.get(c.id) !== c.newVersion)
      throw notReady();
    await storage.head(c.output.bucket, c.output.objectKey);
  }
  const active = await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    await episodesForEdit(db, dramaId);
    const entry = await repo.pendingTransition(dramaId, db);
    if (entry?.id !== id || entry.quoteId) throw conflict();
    const input = transitionInput.parse(entry.request);
    const current = await lockedCandidates(db, dramaId, id, input, manualLimit);
    if (
      current.length !== prepared.length ||
      current.some(
        (c, i) => !finished(c) || c.newVersion !== prepared[i]?.newVersion,
      )
    )
      throw conflict();
    if (!(await repo.switchTransitionMedia(db, id, current.length)))
      throw conflict();
    if (input.kind === 'rule')
      await applyDramaPricing(
        db,
        actor,
        requestId,
        dramaId,
        input.pricing,
        input.rowVersion,
        payments,
      );
    return recordSwitch(db, actor, requestId, dramaId, id, current);
  });
  await notifySwitch(dramaId, active);
}

export async function completeAutomaticTransition(
  id: string,
  token: string,
  requestId: string,
  paymentMethods: () => Promise<{ enabled: boolean }>,
  approve: (
    db: Db,
    quoteId: string,
    dramaId: string,
    payments: boolean,
    switchMedia: () => Promise<void>,
  ) => Promise<void>,
) {
  const entry = await repo.claimAutomaticTransition(id, token);
  if (!entry?.quoteId) return;
  const { quoteId, dramaId } = entry;
  try {
    const prepared = await repo.transitionCandidates(id, maxDramaEpisodes + 1);
    if (prepared.some((c) => ['failed', 'cancelled'].includes(c.jobStatus)))
      throw new ApiError(
        409,
        'PAID_TRANSCODE_FAILED',
        '付费成片转码失败，请检查处理队列后重新通过申请',
      );
    if (!prepared.length || prepared.some((c) => !finished(c)))
      throw new ApiError(
        409,
        'PAID_MEDIA_INVALID',
        '付费成片校验未通过，请检查处理队列后重新通过申请',
      );
    const { enabled } = await paymentMethods();
    requirePaymentChannel(enabled);
    const active = await transaction(async (db) => {
      await lockEpisodeList(db, dramaId);
      await episodesForEdit(db, dramaId);
      const pending = await repo.pendingTransition(dramaId, db);
      if (pending?.id !== id) return null;
      const input = transitionInput.parse(pending.request);
      const current = await lockedCandidates(
        db,
        dramaId,
        id,
        input,
        maxDramaEpisodes,
      );
      if (
        current.length !== prepared.length ||
        current.some(
          (c, i) => !finished(c) || c.newVersion !== prepared[i]?.newVersion,
        )
      )
        throw conflict();
      // Validate the original quote against live pricing before replacing the free media.
      await approve(db, quoteId, dramaId, enabled, async () => {
        if (!(await repo.switchTransitionMedia(db, id, current.length)))
          throw new ApiError(
            409,
            'PAID_MEDIA_INVALID',
            '付费成片校验未通过，请重新通过申请',
          );
      });
      return recordSwitch(db, system, requestId, dramaId, id, current, quoteId);
    });
    if (active)
      await refreshEpisodeAccess({ dramaId, revision: active.revision });
  } catch (error) {
    const businessFailure = error instanceof ApiError && error.status < 500;
    if (!businessFailure && entry.attempts < 10) throw error;
    const note = businessFailure
      ? error.message
      : '自动切换多次失败，请检查后重新通过申请';
    await transaction(async (db) => {
      await lockEpisodeList(db, dramaId);
      const pending = await repo.pendingTransition(dramaId, db);
      if (pending?.id !== id) return;
      await repo.cancelTransition(db, id, note);
      await audit(
        db,
        system,
        requestId,
        'paid-media.failed',
        'drama',
        dramaId,
        { id, quoteId, note },
      );
    });
  }
}

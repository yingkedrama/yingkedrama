import { changed, query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { Actor, DramaPricingInput } from '@shortvideo/contracts';
import { ApiError, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import { episodesForEdit, lockEpisodeList } from '../repositories/content';
import * as repo from '../repositories/drama-pricing';
import { refreshEpisodeAccess, requirePaymentChannel } from './commerce';

// The caller holds the episode-list lock and has locked episodes before the drama.
export async function applyDramaPricing(
  db: Db,
  actor: Actor | { role: 'system' },
  requestId: string,
  dramaId: string,
  pricing: DramaPricingInput,
  baseVersion: string | null,
  paymentsEnabled: boolean,
) {
  const current = await repo.dramaPricing(dramaId, db);
  if ((current?.rowVersion ?? null) !== baseVersion)
    throw new ApiError(
      409,
      'DRAMA_PRICING_CHANGED',
      '付费规则已变更，请刷新后重新提交',
    );
  if (pricing.paidFromEpisode !== null) requirePaymentChannel(paymentsEnabled);
  await repo.saveDramaPricing(db, dramaId, pricing);
  const accessChanged = await repo.syncDramaPricing(db, dramaId);
  await audit(db, actor, requestId, 'drama.pricing', 'drama', dramaId, pricing);
  return accessChanged
    ? { dramaId, revision: await changed(db, 'episodes', dramaId) }
    : null;
}

export async function adminDramaPricing(dramaId: string, db?: Db) {
  requireRow(
    (await query('SELECT id FROM dramas WHERE id=$1', [dramaId], db))[0],
    '剧目不存在',
  );
  return repo.dramaPricing(dramaId, db);
}

export async function setDramaPricing(
  actor: Actor,
  requestId: string,
  dramaId: string,
  pricing: DramaPricingInput,
  baseVersion: string | null,
  paymentMethods: () => Promise<{ enabled: boolean }>,
) {
  const paymentsEnabled =
    pricing.paidFromEpisode !== null && (await paymentMethods()).enabled;
  const { saved, revision } = await transaction(async (db) => {
    await lockEpisodeList(db, dramaId);
    await episodesForEdit(db, dramaId);
    await adminDramaPricing(dramaId, db);
    const revision = await applyDramaPricing(
      db,
      actor,
      requestId,
      dramaId,
      pricing,
      baseVersion,
      paymentsEnabled,
    );
    return {
      revision,
      saved: requireRow(await repo.dramaPricing(dramaId, db)),
    };
  });
  if (revision) await refreshEpisodeAccess(revision);
  return saved;
}

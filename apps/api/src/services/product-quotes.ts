import { transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { proposedQuoteAccess } from '@shortvideo/contracts';
import type {
  Actor,
  CreatorPricing,
  ProductQuoteDecision,
  ProductQuoteDecisionResult,
  ProductQuoteInput,
  ProductQuoteStatus,
} from '@shortvideo/contracts';
import { ApiError, requireRow } from '../errors';
import { audit } from '../repositories/auth';
import type { CreatorActor } from '../repositories/auth';
import * as products from '../repositories/commerce';
import * as repo from '../repositories/product-quotes';
import { episodesForEdit, lockEpisodeList } from '../repositories/content';
import { dramaPricing } from '../repositories/drama-pricing';
import { applyDramaPricing } from './drama-pricing';
import {
  refreshEpisodeAccess,
  requirePaymentChannel,
  requireManualPricing,
  saveEpisodeAccess,
  saveProductPrice,
} from './commerce';
import {
  creatorKey,
  requireCreator,
  requireOwnedDrama,
} from './creator-studio';
import { idempotent } from './idempotency';
import { prepareTransition } from './paid-media-transition';
import type { TransitionRequest } from './paid-media-transition';

const resolved = () =>
  new ApiError(409, 'QUOTE_RESOLVED', '这条申请已处理，请刷新报价列表');

const stale = () =>
  new ApiError(
    409,
    'QUOTE_OUTDATED',
    '商品或观看规则已变更，请驳回并请创作者重新提交',
  );

const pending = () =>
  new ApiError(
    409,
    'QUOTE_PENDING',
    '该剧目或商品已有待审核申请，请先撤回或等待运营处理',
  );

const preparing = () =>
  new ApiError(409, 'QUOTE_PREPARING_MEDIA', '此申请正在准备付费成片');

export function creatorPricing(
  actor: CreatorActor,
  dramaId: string,
  cursor?: string,
): Promise<CreatorPricing> {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await requireOwnedDrama(db, actor, dramaId);
    return {
      products: await products.products(dramaId, db),
      episodePolicies: await repo.episodePolicies(db, dramaId),
      pricing: await dramaPricing(dramaId, db),
      quotes: await repo.quotes(cursor, { creatorId: actor.id, dramaId }, db),
    };
  });
}

export function submitQuote(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  key: string,
  input: ProductQuoteInput,
) {
  if (input.action === 'schedule')
    return submitScheduleQuote(actor, requestId, dramaId, key, input);
  const normalized = {
    ...input,
    episodeId: input.episodeId?.toLowerCase() ?? null,
  };
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await lockEpisodeList(db, dramaId);
    // Publishing also locks the episode before its drama.
    const episode = normalized.episodeId
      ? await products.episodeAccess(db, normalized.episodeId, 'read', dramaId)
      : undefined;
    await requireOwnedDrama(db, actor, dramaId);
    if (normalized.episodeId) requireRow(episode, '分集不存在');
    return idempotent(
      db,
      creatorKey(actor),
      'product-quote.create:' + dramaId,
      key,
      normalized,
      async () => {
        await requireManualPricing(db, dramaId);
        const product = await products.productForTarget(db, {
          dramaId,
          episodeId: normalized.episodeId,
        });
        if (normalized.action === 'sale') {
          if (!product)
            throw new ApiError(409, 'PRODUCT_REQUIRED', '请先提交报价创建商品');
          if (product.status === normalized.saleStatus)
            throw new ApiError(
              409,
              'PRODUCT_STATUS_UNCHANGED',
              '商品已处于所选售卖状态',
            );
        }
        const accessPolicy = proposedQuoteAccess(normalized);
        const proposal =
          normalized.action === 'price' && accessPolicy
            ? { ...normalized, accessPolicy }
            : normalized;
        const quote = await repo.insertQuote(
          db,
          actor.id,
          dramaId,
          proposal,
          product,
          proposal.action === 'price' && proposal.accessPolicy
            ? (episode?.policy ?? null)
            : null,
        );
        if (!quote) throw pending();
        await audit(
          db,
          actor,
          requestId,
          'product_quote.submit',
          'product_quote',
          quote.id,
          {
            dramaId,
            ...proposal,
          },
        );
        return quote;
      },
    );
  });
}

function submitScheduleQuote(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  key: string,
  input: Extract<ProductQuoteInput, { action: 'schedule' }>,
) {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await lockEpisodeList(db, dramaId);
    await requireOwnedDrama(db, actor, dramaId);
    return idempotent(
      db,
      creatorKey(actor),
      'product-quote.create:' + dramaId,
      key,
      input,
      async () => {
        const current = await dramaPricing(dramaId, db);
        const quote = await repo.insertScheduleQuote(
          db,
          actor.id,
          dramaId,
          input.pricing,
          current?.rowVersion ?? null,
        );
        if (!quote) throw pending();
        await audit(
          db,
          actor,
          requestId,
          'product_quote.submit',
          'product_quote',
          quote.id,
          { dramaId, ...input },
        );
        return quote;
      },
    );
  });
}

export function withdrawQuote(
  actor: CreatorActor,
  requestId: string,
  dramaId: string,
  quoteId: string,
) {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await lockEpisodeList(db, dramaId);
    await requireOwnedDrama(db, actor, dramaId);
    const quote = requireRow(
      await repo.quote(quoteId, db, { creatorId: actor.id, dramaId }),
      '报价不存在',
    );
    if (quote.status === 'withdrawn') return { ok: true };
    if (quote.status !== 'pending') throw resolved();
    if (await repo.preparingQuote(db, quote.id)) throw preparing();
    await repo.resolveQuote(db, quote.id, 'withdrawn', null);
    await audit(
      db,
      actor,
      requestId,
      'product_quote.withdraw',
      'product_quote',
      quote.id,
    );
    return { ok: true };
  });
}

export function listQuotes(
  status: ProductQuoteStatus | 'all',
  cursor?: string,
) {
  return repo.quotes(cursor, { status });
}

type QuoteActor = Actor | { role: 'system' };
type AccessUpdate = Awaited<ReturnType<typeof saveEpisodeAccess>> | null;

async function approval(
  db: Db,
  actor: QuoteActor,
  requestId: string,
  quote: repo.QuoteRecord,
  paymentsEnabled: boolean,
): Promise<{
  media: TransitionRequest | null;
  apply: (switched?: boolean) => Promise<AccessUpdate>;
}> {
  const creator = { role: 'creator', id: quote.creatorId } as const;
  await requireCreator(creator, db);
  const accessPolicy = proposedQuoteAccess(quote);
  const episode = quote.episodeId
    ? requireRow(
        await products.episodeAccess(
          db,
          quote.episodeId,
          accessPolicy ? 'write' : 'read',
          quote.dramaId,
        ),
        '分集不存在',
      )
    : undefined;
  // Retain control of ownership through the decision, including background completion.
  await requireOwnedDrama(db, creator, quote.dramaId, true);
  if (quote.action === 'schedule') {
    const pricing = quote.pricing;
    if (!pricing) throw stale();
    return {
      media:
        pricing.paidFromEpisode === null
          ? null
          : { kind: 'rule', pricing, rowVersion: quote.basePricingVersion },
      apply: () =>
        applyDramaPricing(
          db,
          actor,
          requestId,
          quote.dramaId,
          pricing,
          quote.basePricingVersion,
          paymentsEnabled,
        ),
    };
  }

  await requireManualPricing(db, quote.dramaId);
  const target = { dramaId: quote.dramaId, episodeId: quote.episodeId };
  const current = await products.productForTarget(db, target, true);
  if (
    (current?.id ?? null) !== quote.baseProductId ||
    (current?.rowVersion ?? null) !== quote.baseProductVersion ||
    (quote.accessPolicy !== null && episode?.policy !== quote.baseAccessPolicy)
  )
    throw stale();

  const becomesPaid = accessPolicy === 'paid' && episode?.policy !== 'paid';
  if (becomesPaid) requirePaymentChannel(paymentsEnabled);
  return {
    media:
      becomesPaid && quote.episodeId
        ? { kind: 'episode', episodeId: quote.episodeId }
        : null,
    apply: async (switched) => {
      if (
        quote.action === 'price' &&
        quote.currency &&
        quote.amountMinor !== null
      ) {
        await saveProductPrice(db, actor, requestId, current?.id ?? null, {
          ...target,
          status: quote.saleStatus,
          currency: quote.currency,
          amountMinor: quote.amountMinor,
        });
      } else if (quote.action === 'sale' && current) {
        await products.updateProductStatus(db, current.id, quote.saleStatus);
        await audit(
          db,
          actor,
          requestId,
          'product.sale',
          'product',
          current.id,
          { status: quote.saleStatus },
        );
      } else {
        throw stale();
      }
      if (
        !switched &&
        quote.episodeId &&
        accessPolicy &&
        accessPolicy !== episode?.policy
      )
        return saveEpisodeAccess(
          db,
          actor,
          requestId,
          quote.episodeId,
          accessPolicy,
        );
      return null;
    },
  };
}

async function resolveApproval(
  db: Db,
  actor: QuoteActor,
  requestId: string,
  quote: repo.QuoteRecord,
) {
  const product =
    quote.action === 'schedule'
      ? undefined
      : await products.productForTarget(db, {
          dramaId: quote.dramaId,
          episodeId: quote.episodeId,
        });
  await repo.resolveQuote(db, quote.id, 'approved', null);
  await audit(
    db,
    actor,
    requestId,
    'product_quote.approve',
    'product_quote',
    quote.id,
    {
      productId: product?.id ?? null,
      reason: null,
    },
  );
}

export async function approvePreparedQuote(
  db: Db,
  requestId: string,
  quoteId: string,
  dramaId: string,
  paymentsEnabled: boolean,
  switchMedia: () => Promise<void>,
) {
  const quote = requireRow(await repo.quote(quoteId, db), '报价不存在');
  if (quote.dramaId !== dramaId || quote.status !== 'pending') throw resolved();
  const actor = { role: 'system' } as const;
  const plan = await approval(db, actor, requestId, quote, paymentsEnabled);
  if (!plan.media) throw stale();
  await switchMedia();
  await plan.apply(true);
  await resolveApproval(db, actor, requestId, quote);
}

export async function decideQuote(
  actor: Actor,
  requestId: string,
  quoteId: string,
  decision: ProductQuoteDecision,
  paymentMethods: () => Promise<{ enabled: boolean }>,
): Promise<ProductQuoteDecisionResult> {
  const preview = requireRow(await repo.quote(quoteId), '报价不存在');
  const approve = decision.decision === 'approve';
  const nextStatus = approve ? 'approved' : 'rejected';
  const reason = decision.decision === 'reject' ? decision.reason : null;
  if (preview.status === nextStatus && preview.resolutionNote === reason)
    return { ok: true };
  if (preview.status !== 'pending') throw resolved();
  const paymentsEnabled =
    approve &&
    (proposedQuoteAccess(preview) === 'paid' ||
      (preview.pricing !== null && preview.pricing.paidFromEpisode !== null)) &&
    (await paymentMethods()).enabled;

  const outcome = await transaction(async (db) => {
    await lockEpisodeList(db, preview.dramaId);
    if (approve && preview.action === 'schedule')
      await episodesForEdit(db, preview.dramaId);
    const quote = requireRow(await repo.quote(quoteId, db), '报价不存在');
    if (quote.status === nextStatus && quote.resolutionNote === reason)
      return null;
    if (quote.status !== 'pending') throw resolved();
    if (await repo.preparingQuote(db, quote.id)) {
      if (approve) return 'preparing';
      throw preparing();
    }

    if (approve) {
      const plan = await approval(db, actor, requestId, quote, paymentsEnabled);
      if (
        plan.media &&
        (await prepareTransition(
          db,
          actor,
          requestId,
          quote.dramaId,
          plan.media,
          paymentsEnabled,
          quote.id,
        ))
      ) {
        await audit(
          db,
          actor,
          requestId,
          'product_quote.approve_queued',
          'product_quote',
          quote.id,
        );
        return 'preparing';
      }
      const access = await plan.apply();
      await resolveApproval(db, actor, requestId, quote);
      return access;
    }

    await repo.resolveQuote(db, quote.id, nextStatus, reason);
    await audit(
      db,
      actor,
      requestId,
      'product_quote.reject',
      'product_quote',
      quote.id,
      {
        productId: null,
        reason,
      },
    );
    return null;
  });
  if (outcome === 'preparing') return { ok: true, preparing: true };
  if (outcome) await refreshEpisodeAccess(outcome);
  return { ok: true };
}

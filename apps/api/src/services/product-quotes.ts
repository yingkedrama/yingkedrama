import { transaction } from '@shortvideo/database';
import { proposedQuoteAccess } from '@shortvideo/contracts';
import type {
  Actor,
  CreatorPricing,
  ProductQuoteDecision,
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
    await requireOwnedDrama(db, actor, dramaId);
    const quote = requireRow(
      await repo.quote(quoteId, db, { creatorId: actor.id, dramaId }),
      '报价不存在',
    );
    if (quote.status === 'withdrawn') return { ok: true };
    if (quote.status !== 'pending') throw resolved();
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

export async function decideQuote(
  actor: Actor,
  requestId: string,
  quoteId: string,
  decision: ProductQuoteDecision,
  paymentMethods: () => Promise<{ enabled: boolean }>,
) {
  const preview = requireRow(await repo.quote(quoteId), '报价不存在');
  const approve = decision.decision === 'approve';
  const nextStatus = approve ? 'approved' : 'rejected';
  const reason = decision.decision === 'reject' ? decision.reason : null;
  if (preview.status === nextStatus && preview.resolutionNote === reason)
    return { ok: true };
  if (preview.status !== 'pending') throw resolved();
  const accessPolicy = approve ? proposedQuoteAccess(preview) : null;
  const paymentsEnabled =
    approve &&
    (accessPolicy === 'paid' ||
      (preview.pricing && preview.pricing.paidFromEpisode !== null)) &&
    (await paymentMethods()).enabled;

  const updatedAccess = await transaction(async (db) => {
    const creator = { role: 'creator', id: preview.creatorId } as const;
    if (approve) {
      await requireCreator(creator, db);
      await lockEpisodeList(db, preview.dramaId);
      if (preview.action === 'schedule')
        await episodesForEdit(db, preview.dramaId);
    }
    const episode =
      approve && preview.episodeId
        ? requireRow(
            await products.episodeAccess(
              db,
              preview.episodeId,
              accessPolicy ? 'write' : 'read',
              preview.dramaId,
            ),
            '分集不存在',
          )
        : undefined;
    if (approve) await requireOwnedDrama(db, creator, preview.dramaId);
    const quote = requireRow(await repo.quote(quoteId, db), '报价不存在');
    if (quote.status === nextStatus && quote.resolutionNote === reason)
      return null;
    if (quote.status !== 'pending') throw resolved();

    let productId: string | null = null;
    let updatedAccess: Awaited<ReturnType<typeof saveEpisodeAccess>> | null =
      null;
    if (approve && quote.action === 'schedule') {
      if (!quote.pricing) throw stale();
      updatedAccess = await applyDramaPricing(
        db,
        actor,
        requestId,
        quote.dramaId,
        quote.pricing,
        quote.basePricingVersion,
        Boolean(paymentsEnabled),
      );
    } else if (approve) {
      await requireManualPricing(db, quote.dramaId);
      const target = { dramaId: quote.dramaId, episodeId: quote.episodeId };
      const current = await products.productForTarget(db, target, true);
      if (
        (current?.id ?? null) !== quote.baseProductId ||
        (current?.rowVersion ?? null) !== quote.baseProductVersion ||
        (quote.accessPolicy !== null &&
          episode?.policy !== quote.baseAccessPolicy)
      )
        throw stale();

      if (accessPolicy === 'paid' && episode?.policy !== 'paid')
        requirePaymentChannel(Boolean(paymentsEnabled));

      if (
        quote.action === 'price' &&
        quote.currency &&
        quote.amountMinor !== null
      ) {
        const saved = await saveProductPrice(
          db,
          actor,
          requestId,
          current?.id ?? null,
          {
            ...target,
            status: quote.saleStatus,
            currency: quote.currency,
            amountMinor: quote.amountMinor,
          },
        );
        productId = saved.id;
      } else if (quote.action === 'sale' && current) {
        productId = current.id;
        await products.updateProductStatus(db, productId, quote.saleStatus);
        await audit(
          db,
          actor,
          requestId,
          'product.sale',
          'product',
          productId,
          {
            status: quote.saleStatus,
          },
        );
      } else {
        throw stale();
      }
      if (quote.episodeId && accessPolicy && accessPolicy !== episode?.policy)
        updatedAccess = await saveEpisodeAccess(
          db,
          actor,
          requestId,
          quote.episodeId,
          accessPolicy,
        );
    }
    await repo.resolveQuote(db, quote.id, nextStatus, reason);
    await audit(
      db,
      actor,
      requestId,
      approve ? 'product_quote.approve' : 'product_quote.reject',
      'product_quote',
      quote.id,
      { productId, reason },
    );
    return updatedAccess;
  });
  if (updatedAccess) await refreshEpisodeAccess(updatedAccess);
  return { ok: true };
}

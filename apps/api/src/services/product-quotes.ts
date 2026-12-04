import { transaction } from '@shortvideo/database';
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
import {
  refreshEpisodeAccess,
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

export function creatorPricing(
  actor: CreatorActor,
  dramaId: string,
  cursor?: string,
): Promise<CreatorPricing> {
  return transaction(async (db) => {
    await requireCreator(actor, db);
    await requireOwnedDrama(db, actor, dramaId);
    return {
      products: await products.products(dramaId, db, true),
      episodePolicies: await repo.episodePolicies(db, dramaId),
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
  const normalized = {
    ...input,
    episodeId: input.episodeId?.toLowerCase() ?? null,
  };
  return transaction(async (db) => {
    await requireCreator(actor, db);
    // Publishing also locks the episode before its drama.
    const episode = normalized.episodeId
      ? await repo.episodeAccess(db, dramaId, normalized.episodeId, 'read')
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
        const previousPolicy =
          normalized.action === 'price' && normalized.accessPolicy
            ? (episode?.policy ?? null)
            : null;
        const quote = await repo.insertQuote(
          db,
          actor.id,
          dramaId,
          normalized,
          product,
          previousPolicy,
        );
        if (!quote)
          throw new ApiError(
            409,
            'QUOTE_PENDING',
            '该商品已有待审核申请，请先撤回或等待运营处理',
          );
        await audit(
          db,
          actor,
          requestId,
          'product_quote.submit',
          'product_quote',
          quote.id,
          {
            dramaId,
            ...normalized,
          },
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
  if (
    approve &&
    preview.accessPolicy === 'paid' &&
    !(await paymentMethods()).enabled
  )
    throw new ApiError(
      409,
      'PAYMENT_NOT_CONFIGURED',
      '请先完成至少一种支付渠道配置',
    );

  const updatedAccess = await transaction(async (db) => {
    const creator = { role: 'creator', id: preview.creatorId } as const;
    if (approve) await requireCreator(creator, db);
    const episode =
      approve && preview.episodeId
        ? await repo.episodeAccess(
            db,
            preview.dramaId,
            preview.episodeId,
            preview.accessPolicy ? 'write' : 'read',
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
    if (approve) {
      const target = { dramaId: quote.dramaId, episodeId: quote.episodeId };
      const current = await products.productForTarget(db, target, true);
      if (
        (current?.id ?? null) !== quote.baseProductId ||
        (current?.rowVersion ?? null) !== quote.baseProductVersion ||
        (quote.accessPolicy !== null &&
          episode?.policy !== quote.baseAccessPolicy)
      )
        throw stale();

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
        if (
          quote.episodeId &&
          quote.accessPolicy &&
          quote.accessPolicy !== episode?.policy
        )
          updatedAccess = await saveEpisodeAccess(
            db,
            actor,
            requestId,
            quote.episodeId,
            quote.accessPolicy,
          );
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

import { createHash, randomUUID } from 'node:crypto';
import { query, transaction, changed } from '@shortvideo/database';
import { key, redis } from '@shortvideo/runtime';
import { advanceCacheRevision } from '@shortvideo/runtime/cache';
import { budget } from '@shortvideo/runtime/security';
import type { Db } from '@shortvideo/database';
import type {
  Actor,
  CustomerPurchaseOrder,
  PaymentMethod,
  Product,
} from '@shortvideo/contracts';
import { ApiError, requireRow, conflict } from '../errors';
import { audit } from '../repositories/auth';
import * as repo from '../repositories/commerce';
import { activeDrama, lockEpisodeList } from '../repositories/content';
import { dramaPricing } from '../repositories/drama-pricing';
import type {
  Gateways,
  GatewaySource,
  GatewaySelection,
  GatewayOrder,
  VerifiedPayment,
  ProviderName,
  PaymentNotification,
} from '../adapters/payments';
import { methods } from '@shortvideo/contracts';
import { resolveGateways, providerFor } from '../adapters/payments';
import type { Identity } from './identity';
export interface PaymentFence {
  kind: 'inbox' | 'order' | 'refund' | 'bill';
  id: string;
  token: string;
}
export async function assertFence(db: Db, fence?: PaymentFence) {
  if (!fence) return;
  const tables = {
    inbox: 'payment_inbox',
    order: 'purchase_orders',
    refund: 'refunds',
    bill: 'reconciliation_runs',
  } as const;
  const tokenColumn =
    fence.kind === 'order' || fence.kind === 'refund'
      ? 'reconcile_token'
      : 'lease_token';
  const untilColumn =
    fence.kind === 'order' || fence.kind === 'refund'
      ? 'reconcile_at'
      : 'locked_until';
  const [valid] = await query(
    `SELECT id FROM ${tables[fence.kind]} WHERE id=$1 AND ${tokenColumn}=$2 AND ${untilColumn}>now() FOR UPDATE`,
    [fence.id, fence.token],
    db,
  );
  if (!valid) throw new ApiError(409, 'STALE_PAYMENT_TASK', '任务租约已失效');
}
export async function saveProductPrice(
  db: Db,
  actor: Actor | { role: 'system' },
  requestId: string,
  currentId: string | null,
  input: repo.ProductTarget & {
    status: Product['status'];
    currency: string;
    amountMinor: number;
  },
) {
  const id =
    currentId ?? (await repo.insertProduct(db, input, input.status))?.id;
  if (!id) throw conflict();
  if (currentId) await repo.updateProductStatus(db, id, input.status);
  await repo.replacePrice(db, id, input.currency, input.amountMinor);
  await audit(db, actor, requestId, 'product.save', 'product', id, {
    amountMinor: input.amountMinor,
    currency: input.currency,
    status: input.status,
  });
  return { id };
}

export function requirePaymentChannel(enabled: boolean) {
  if (!enabled)
    throw new ApiError(
      409,
      'PAYMENT_NOT_CONFIGURED',
      '请先完成至少一种支付渠道配置',
    );
}

export async function requireManualPricing(db: Db, dramaId: string) {
  requireRow(await activeDrama(dramaId, db), '剧目不存在');
  if (await dramaPricing(dramaId, db))
    throw new ApiError(
      409,
      'DRAMA_PRICING_MANAGED',
      '本剧按统一付费规则计价，请在剧目付费设置中修改',
    );
}

export async function saveEpisodeAccess(
  db: Db,
  actor: Actor | { role: 'system' },
  requestId: string,
  id: string,
  policy: 'paid' | 'free',
) {
  const { dramaId } = requireRow(
    await repo.updateEpisodeAccess(db, id, policy),
    '分集不存在',
  );
  const revision = await changed(db, 'episodes', dramaId);
  await audit(db, actor, requestId, 'episode.access', 'episode', id, {
    policy,
  });
  return { dramaId, revision };
}

export async function refreshEpisodeAccess({
  dramaId,
  revision,
}: {
  dramaId: string;
  revision: string;
}) {
  await advanceCacheRevision(redis, key('episodes:' + dramaId), revision).catch(
    () => {},
  );
}

export function commerceService(source: GatewaySource) {
  function verifySnapshot(
    order: repo.OrderRecord,
    provider: NonNullable<Gateways[ProviderName]>,
    allowLegacy = false,
  ) {
    if (
      allowLegacy &&
      order.provider === null &&
      order.providerEnvironment === null &&
      order.merchantId === null
    )
      return;
    if (
      (order.configurationId !== null &&
        order.configurationId !== provider.configurationId) ||
      order.provider !== provider.name ||
      order.providerEnvironment !== provider.environment ||
      order.merchantId !== provider.merchantId
    )
      throw new ApiError(
        409,
        'MERCHANT_MISMATCH',
        '订单渠道配置已变更，需人工核对',
      );
  }
  async function gateway(method: PaymentMethod, selection?: GatewaySelection) {
    const gateways = await resolveGateways(source, selection);
    const provider = gateways[providerFor(method)];
    if (
      !provider ||
      (provider.enabledMethods && !provider.enabledMethods.includes(method))
    )
      throw new ApiError(
        503,
        'PAYMENT_NOT_CONFIGURED',
        '此支付渠道尚未完成配置',
      );
    return provider;
  }
  const gatewayOrder = (order: repo.OrderRecord): GatewayOrder => ({
    id: order.id,
    method: order.method,
    amountMinor: order.amountMinor,
    currency: order.currency,
    title: order.title,
    expiresAt: order.expiresAt,
  });
  async function ensureCheckout(
    order: repo.OrderRecord,
    provider: NonNullable<Gateways[ProviderName]>,
  ) {
    if (!order.checkout) {
      const checkout = await provider.create(gatewayOrder(order));
      await query(
        "UPDATE purchase_orders SET checkout=$2 WHERE id=$1 AND status='pending' AND expires_at>now() AND checkout IS NULL",
        [order.id, JSON.stringify(checkout)],
      );
    }
    return requireRow(await repo.order(order.id));
  }
  async function grant(
    db: Db,
    order: repo.OrderRecord,
    provider: ProviderName,
    environment: 'test' | 'live',
    result: VerifiedPayment,
  ) {
    if (
      !result.transactionId ||
      result.amountMinor !== order.amountMinor ||
      result.currency !== order.currency
    )
      throw new ApiError(
        409,
        'PAYMENT_MISMATCH',
        '支付金额、币种或交易信息不一致，需人工核对',
      );
    const [existing] = await query<{
      id: string;
      transaction_id: string;
      refunded: boolean;
    }>(
      `SELECT id,transaction_id,refunded FROM payment_transactions WHERE order_id=$1`,
      [order.id],
      db,
    );
    if (existing && existing.transaction_id !== result.transactionId)
      throw new ApiError(
        409,
        'TRANSACTION_CONFLICT',
        '订单存在不同支付交易，需人工核对',
      );
    const [t] = existing
      ? [existing]
      : await query<{ id: string; refunded: boolean }>(
          `INSERT INTO payment_transactions(order_id,provider,environment,transaction_id,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,refunded`,
          [
            order.id,
            provider,
            environment,
            result.transactionId,
            result.amountMinor,
            result.currency,
          ],
          db,
        );
    const payment = requireRow(t);
    if (result.fullyRefunded || payment.refunded) {
      await revoke(db, order.id, payment.id);
      return;
    }
    await db.query(`UPDATE purchase_orders SET status='paid' WHERE id=$1`, [
      order.id,
    ]);
    await db.query(
      'INSERT INTO entitlement_grants(user_id,product_id,transaction_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [order.userId, order.productId, payment.id],
    );
  }
  async function reconcile(
    id: string,
    event?: PaymentNotification & { provider: ProviderName },
    fence?: PaymentFence,
  ) {
    let order = requireRow(await repo.order(id));
    if (order.method === 'app_store' || order.method === 'google_play') {
      if (event || fence)
        throw new ApiError(409, 'STORE_TASK_REQUIRED', '请使用商店恢复流程');
      return (await import('./stores')).recheckStoreOrder(id);
    }
    const gateways = await resolveGateways(source, {
      provider: providerFor(order.method),
      ...(order.merchantId ? { merchantId: order.merchantId } : {}),
      ...(order.providerEnvironment
        ? { environment: order.providerEnvironment }
        : {}),
      ...(order.configurationId
        ? { configurationId: order.configurationId }
        : {}),
    });
    const provider = gateways[providerFor(order.method)];
    if (!provider)
      throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '支付渠道未配置');
    verifySnapshot(order, provider, true);
    if (event && event.provider !== provider.name)
      throw new ApiError(400, 'WRONG_PROVIDER', '通知渠道与订单不一致');
    if (
      provider.name === 'stripe' &&
      !order.checkout &&
      order.provider !== null &&
      !event?.transactionId &&
      Date.now() - Date.parse(order.createdAt) < 23 * 3600000
    ) {
      const checkout = await provider.create(gatewayOrder(order));
      await query(
        'UPDATE purchase_orders SET checkout=COALESCE(checkout,$2::jsonb) WHERE id=$1',
        [id, JSON.stringify(checkout)],
      );
      order = requireRow(await repo.order(id));
    }
    const result = await budget('payment:lookup', 3, () =>
      provider.lookup(gatewayOrder(order), event?.transactionId),
    );
    if (event?.transactionId && result.transactionId !== event.transactionId)
      throw new ApiError(409, 'TRANSACTION_CONFLICT', '通知交易与查单不一致');
    if (event?.fullRefund) {
      const f = event.fullRefund;
      if (
        f.transactionId !== result.transactionId ||
        f.amountMinor !== result.amountMinor ||
        f.currency !== result.currency
      )
        throw new ApiError(
          409,
          'REFUND_MISMATCH',
          '退款通知与渠道查单结果不一致',
        );
      result.fullyRefunded = true;
      result.state = 'paid';
    }
    if (event && result.state === 'pending')
      throw new ApiError(503, 'PAYMENT_NOT_FINAL', '渠道结果尚未就绪');
    if (fence?.kind === 'bill' && result.state !== 'paid')
      throw new ApiError(409, 'BILL_NOT_CONFIRMED', '账单交易未被渠道查单确认');
    await transaction(async (db) => {
      await assertFence(db, fence);
      let current = requireRow(await repo.order(id, db, true));
      if (
        current.provider === null &&
        current.providerEnvironment === null &&
        current.merchantId === null
      ) {
        if (
          result.state !== 'paid' ||
          !result.transactionId ||
          result.amountMinor !== current.amountMinor ||
          result.currency !== current.currency
        )
          throw new ApiError(
            409,
            'LEGACY_MERCHANT_UNVERIFIED',
            '历史订单需先核对渠道收款事实',
          );
        const [existing] = await query<{
          provider: string;
          environment: string;
          transaction_id: string;
        }>(
          'SELECT provider,environment,transaction_id FROM payment_transactions WHERE order_id=$1',
          [id],
          db,
        );
        if (
          existing &&
          (existing.provider !== provider.name ||
            existing.environment !== provider.environment ||
            existing.transaction_id !== result.transactionId)
        )
          throw new ApiError(409, 'MERCHANT_MISMATCH', '历史交易配置不匹配');
        await db.query(
          'UPDATE purchase_orders SET provider=$2,provider_environment=$3,merchant_id=$4 WHERE id=$1',
          [id, provider.name, provider.environment, provider.merchantId],
        );
        current = requireRow(await repo.order(id, db));
        await db.query(
          "INSERT INTO admin_audit_logs(actor_type,action,resource_type,resource_id,request_id,changes) VALUES('system','payment.merchant_bound','order',$1,$2,'{}')",
          [id, randomUUID()],
        );
      }
      verifySnapshot(current, provider);
      if (event) {
        const result = await db.query(
          'INSERT INTO payment_events(provider,event_id,order_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id',
          [
            event.provider,
            createHash('sha256')
              .update(
                provider.environment +
                  '\0' +
                  provider.merchantId +
                  '\0' +
                  event.eventId,
              )
              .digest('hex'),
            id,
          ],
        );
        if (!result.rowCount) {
          if (fence?.kind === 'inbox')
            await db.query(
              "UPDATE payment_inbox SET status='succeeded',locked_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
              [fence.id, fence.token],
            );
          return;
        }
      }
      if (result.state === 'paid')
        await grant(db, current, provider.name, provider.environment, result);
      else if (
        current.status === 'pending' &&
        (result.state === 'closed' ||
          Date.parse(current.expiresAt) <= Date.now())
      )
        await db.query(
          "UPDATE purchase_orders SET status='expired' WHERE id=$1",
          [id],
        );
      if (result.state === 'paid')
        await db.query(
          "INSERT INTO admin_audit_logs(actor_type,action,resource_type,resource_id,request_id,changes) VALUES('system','payment.verified','order',$1,$2,$3)",
          [
            id,
            randomUUID(),
            JSON.stringify({
              provider: provider.name,
              refunded: result.fullyRefunded,
            }),
          ],
        );
      if (fence?.kind === 'inbox')
        await db.query(
          "UPDATE payment_inbox SET status='succeeded',locked_until=NULL,error_code=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
          [fence.id, fence.token],
        );
    });
    if (!fence) await retryRefund(id);
    return requireRow(await repo.order(id));
  }
  async function retryRefund(id: string, fence?: PaymentFence) {
    const order = requireRow(await repo.order(id));
    const [refund] = await query<{
      id: string;
      transaction_id: string;
      provider_refund_id: string | null;
    }>(
      `SELECT r.id,r.provider_refund_id,t.transaction_id FROM refunds r JOIN payment_transactions t ON t.order_id=r.order_id WHERE r.order_id=$1 AND r.status='pending'`,
      [id],
    );
    if (!refund) return;
    const gateways = await resolveGateways(source, {
      provider: providerFor(order.method),
      ...(order.merchantId ? { merchantId: order.merchantId } : {}),
      ...(order.providerEnvironment
        ? { environment: order.providerEnvironment }
        : {}),
      ...(order.configurationId
        ? { configurationId: order.configurationId }
        : {}),
    });
    const provider = gateways[providerFor(order.method)];
    if (!provider)
      throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '支付渠道未配置');
    verifySnapshot(order, provider);
    const result = await budget('payment:lookup', 3, () =>
      provider.refund(
        gatewayOrder(order),
        refund.id,
        refund.transaction_id,
        refund.provider_refund_id ?? undefined,
      ),
    );
    await transaction(async (db) => {
      await assertFence(db, fence);
      const current = requireRow(await repo.order(id, db, true));
      verifySnapshot(current, provider);
      if (result.completed) {
        const [t] = await query<{ id: string }>(
          'SELECT id FROM payment_transactions WHERE order_id=$1',
          [id],
          db,
        );
        await revoke(db, id, requireRow(t).id);
      }
      await db.query(
        "UPDATE refunds SET provider_refund_id=$2,status=CASE WHEN status='succeeded' THEN status ELSE $3 END,updated_at=now() WHERE id=$1",
        [refund.id, result.id, result.completed ? 'succeeded' : 'pending'],
      );
      void current;
    });
  }
  return {
    async methods(): Promise<{ enabled: boolean; methods: PaymentMethod[] }> {
      const gateways = await resolveGateways(source);
      const stores = await (await import('./stores')).availableStores();
      const available = methods.filter((m) => {
        const provider = gateways[providerFor(m)];
        return !!provider && (provider.enabledMethods?.includes(m) ?? true);
      });
      const supported: PaymentMethod[] = [...available, ...stores];
      return { enabled: supported.length > 0, methods: supported };
    },
    async create(
      actor: Identity,
      input: { productId: string; priceId: string; method: PaymentMethod },
      key: string,
    ) {
      if (!actor.registered)
        throw new ApiError(401, 'ACCOUNT_REQUIRED', '购买前请登录正式账号');
      const provider = await gateway(input.method);
      const hash = createHash('sha256')
        .update(JSON.stringify(input))
        .digest('hex');
      const order = await transaction(async (db) => {
        const [user] = await query(
          "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
          [actor.userId],
          db,
        );
        if (!user) throw new ApiError(401, 'ACCOUNT_DISABLED', '账号不可用');
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          'order:' + actor.userId + ':' + input.productId,
        ]);
        const [old] = await query<{ id: string; request_hash: string }>(
          'SELECT id,request_hash FROM purchase_orders WHERE user_id=$1 AND idempotency_key=$2',
          [actor.userId, key],
          db,
        );
        if (old) {
          if (old.request_hash !== hash)
            throw new ApiError(
              409,
              'IDEMPOTENCY_CONFLICT',
              '重复请求内容不一致',
            );
          return requireRow(await repo.order(old.id, db));
        }
        const [p] = await query<{
          kind: 'episode' | 'drama';
          drama_id: string;
          episode_id: string | null;
          title: string;
          amount_minor: number;
          currency: string;
        }>(
          `SELECT p.kind,p.drama_id,p.episode_id,d.title||CASE WHEN e.id IS NULL THEN ' · 整剧' ELSE ' · 第 '||e.episode_no||' 集' END AS title,r.amount_minor,r.currency FROM commerce_products p JOIN product_prices r ON r.product_id=p.id AND r.active JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id WHERE p.id=$1 AND r.id=$2 AND ${repo.sellableProduct} FOR SHARE OF p,r`,
          [input.productId, input.priceId],
          db,
        );
        if (!p)
          throw new ApiError(
            409,
            'PRODUCT_UNAVAILABLE',
            '商品或价格已变化，请刷新',
          );
        if (
          input.method !== 'stripe' &&
          !['apple_pay', 'google_pay'].includes(input.method) &&
          p.currency !== 'CNY'
        )
          throw new ApiError(
            400,
            'CURRENCY_UNSUPPORTED',
            '该支付方式仅支持人民币商品',
          );
        if (
          await repo.hasEntitlement(actor.userId, p.drama_id, p.episode_id, db)
        )
          throw new ApiError(
            409,
            'ALREADY_OWNED',
            '已拥有该内容，无需重复购买',
          );
        const pending = await repo.pendingOrder(
          actor.userId,
          { dramaId: p.drama_id, episodeId: p.episode_id },
          db,
        );
        if (pending) {
          if (
            pending.productId !== input.productId ||
            pending.method !== input.method ||
            pending.priceId !== input.priceId ||
            pending.configurationId !== (provider.configurationId ?? null) ||
            pending.merchantId !== provider.merchantId ||
            pending.providerEnvironment !== provider.environment
          )
            throw new ApiError(
              409,
              'ORDER_PENDING',
              '已有相关待付款订单，请先完成或取消',
            );
          return pending;
        }
        const [created] = await query<{ id: string }>(
          `INSERT INTO purchase_orders(user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash,provider,provider_environment,merchant_id,payment_config_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [
            actor.userId,
            input.productId,
            input.priceId,
            input.method,
            p.amount_minor,
            p.currency,
            JSON.stringify({
              kind: p.kind,
              dramaId: p.drama_id,
              episodeId: p.episode_id,
              title: p.title,
            }),
            key,
            hash,
            provider.name,
            provider.environment,
            provider.merchantId,
            provider.configurationId ?? null,
          ],
          db,
        );
        return requireRow(await repo.order(requireRow(created).id, db));
      });
      verifySnapshot(order, provider);
      if (order.status !== 'pending')
        return { order: customerOrder(order), checkout: null };
      if (Date.parse(order.expiresAt) <= Date.now())
        throw new ApiError(409, 'ORDER_EXPIRED', '订单已过期，请重新下单');
      const current = await ensureCheckout(order, provider);
      const customer = customerOrder(current);
      return {
        order: customer,
        checkout: customer.status === 'pending' ? current.checkout : null,
      };
    },
    async resume(actor: Identity, id: string) {
      const order = await ownedOrder(id, actor);
      if (order.method === 'app_store' || order.method === 'google_play')
        throw new ApiError(
          409,
          'STORE_RESTORE_REQUIRED',
          '请在 App 中恢复购买',
        );
      if (customerOrder(order).status !== 'pending')
        throw new ApiError(409, 'ORDER_EXPIRED', '订单不可继续支付');
      if (
        await repo.hasEntitlement(
          actor.userId,
          order.snapshot.dramaId,
          order.snapshot.episodeId,
        )
      )
        throw new ApiError(
          409,
          'ALREADY_OWNED',
          '已拥有该内容，请取消待付款订单',
        );
      const provider = await gateway(order.method, {
        provider: providerFor(order.method),
        ...(order.merchantId ? { merchantId: order.merchantId } : {}),
        ...(order.providerEnvironment
          ? { environment: order.providerEnvironment }
          : {}),
        ...(order.configurationId
          ? { configurationId: order.configurationId }
          : {}),
      });
      verifySnapshot(order, provider);
      const current = await ensureCheckout(order, provider);
      if (customerOrder(current).status !== 'pending')
        throw new ApiError(409, 'ORDER_EXPIRED', '订单不可继续支付');
      return requireRow(current.checkout);
    },
    async cancel(actor: Identity, id: string) {
      return transaction(async (db) => {
        const order = await ownedOrder(id, actor, db);
        const customer = customerOrder(order);
        if (customer.status !== 'pending') return customer;
        if (order.method === 'app_store' || order.method === 'google_play')
          throw new ApiError(
            409,
            'STORE_RESTORE_REQUIRED',
            '请在 App 中恢复购买',
          );
        await db.query(
          "UPDATE purchase_orders SET status='cancelled' WHERE id=$1 AND status='pending' AND expires_at>now()",
          [id],
        );
        return customerOrder(requireRow(await repo.order(id, db)));
      });
    },
    reconcile,
    retryRefund,
    async hook(
      providerName: ProviderName,
      raw: string,
      headers: Headers,
      configurationId?: string,
    ) {
      const pid =
        providerName === 'zpay'
          ? (new URLSearchParams(raw).get('pid') ?? undefined)
          : undefined;
      const gateways = await resolveGateways(source, {
        provider: providerName,
        hook: true,
        ...(pid ? { merchantId: pid } : {}),
        ...(configurationId ? { configurationId } : {}),
      });
      const provider = gateways[providerName];
      if (!provider)
        throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '渠道未配置');
      const event = await provider.hook(raw, headers);
      if (!event) return;
      if (event.payment && event.orderId) {
        const order = requireRow(await repo.order(event.orderId));
        verifySnapshot(order, provider);
        if (
          order.amountMinor !== event.payment.amountMinor ||
          order.currency !== event.payment.currency ||
          order.method !== event.payment.method
        )
          throw new ApiError(
            400,
            'PAYMENT_MISMATCH',
            '通知金额、币种或支付方式不一致',
          );
      }
      await query(
        `INSERT INTO payment_inbox(provider,environment,merchant_id,event_id,notification,payment_config_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(provider,environment,merchant_id,event_id) DO NOTHING`,
        [
          provider.name,
          provider.environment,
          provider.merchantId,
          event.eventId,
          JSON.stringify(event),
          provider.configurationId ?? null,
        ],
      );
    },
    async refund(actor: Actor, requestId: string, id: string, reason: string) {
      await transaction(async (db) => {
        const order = requireRow(await repo.order(id, db, true));
        if (order.method === 'app_store' || order.method === 'google_play')
          throw new ApiError(
            409,
            'STORE_REFUND_REQUIRED',
            '请通过购买时的商店申请退款，退款核验后将同步权益',
          );
        if (!['paid', 'refunded'].includes(order.status))
          throw new ApiError(409, 'NOT_PAID', '订单尚未付款');
        await db.query(
          'INSERT INTO refunds(order_id,amount_minor,requested_by,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [id, order.amountMinor, actor.id, reason],
        );
        await audit(db, actor, requestId, 'refund.request', 'order', id, {
          reason,
        });
      });
      await retryRefund(id);
      return { ok: true };
    },
    async setProduct(
      actor: Actor,
      requestId: string,
      input: {
        kind: 'episode' | 'drama';
        dramaId: string;
        episodeId: string | null;
        status: 'active' | 'disabled';
        rowVersion?: string | undefined;
        amountMinor: number;
        currency: string;
      },
    ) {
      const paidEpisodeId = input.status === 'active' ? input.episodeId : null;
      const paymentsEnabled = !!paidEpisodeId && (await this.methods()).enabled;
      const { product, access } = await transaction(async (db) => {
        await lockEpisodeList(db, input.dramaId);
        await requireManualPricing(db, input.dramaId);
        const episode = paidEpisodeId
          ? requireRow(
              await repo.episodeAccess(
                db,
                paidEpisodeId,
                'write',
                input.dramaId,
              ),
              '分集不存在',
            )
          : null;
        const old = await repo.productForTarget(db, input, true);
        if (old && old.rowVersion !== input.rowVersion) throw conflict();
        const needsPaidAccess = paidEpisodeId && episode?.policy === 'free';
        if (needsPaidAccess) requirePaymentChannel(paymentsEnabled);
        const product = await saveProductPrice(
          db,
          actor,
          requestId,
          old?.id ?? null,
          input,
        );
        const access = needsPaidAccess
          ? await saveEpisodeAccess(db, actor, requestId, paidEpisodeId, 'paid')
          : null;
        return { product, access };
      });
      if (access) await refreshEpisodeAccess(access);
      return product;
    },
    async accessPolicy(
      actor: Actor,
      requestId: string,
      id: string,
      policy: 'paid' | 'free',
    ) {
      if (policy === 'paid')
        requirePaymentChannel((await this.methods()).enabled);
      const update = await transaction(async (db) => {
        const dramaId = requireRow(
          await repo.episodeDramaId(db, id),
          '分集不存在',
        );
        await lockEpisodeList(db, dramaId);
        await requireManualPricing(db, dramaId);
        const episode = requireRow(
          await repo.episodeAccess(db, id, 'write'),
          '分集不存在',
        );
        if (policy === 'free') {
          const product = await repo.productForTarget(db, {
            dramaId: episode.dramaId,
            episodeId: id,
          });
          if (product?.status === 'active')
            throw new ApiError(
              409,
              'EPISODE_ON_SALE',
              '请先停用单集售卖，再设为免费观看',
            );
        }
        return saveEpisodeAccess(db, actor, requestId, id, policy);
      });
      await refreshEpisodeAccess(update);
      return { ok: true };
    },
  };
}
export async function revoke(db: Db, orderId: string, transactionId: string) {
  await db.query(
    "UPDATE refunds SET status='succeeded',updated_at=now() WHERE order_id=$1",
    [orderId],
  );
  await db.query('UPDATE payment_transactions SET refunded=true WHERE id=$1', [
    transactionId,
  ]);
  await db.query(
    'UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE transaction_id=$1',
    [transactionId],
  );
  await db.query("UPDATE purchase_orders SET status='refunded' WHERE id=$1", [
    orderId,
  ]);
}
export function publicOrder(order: repo.OrderRecord) {
  const {
    checkout,
    snapshot,
    priceId,
    provider,
    providerEnvironment,
    merchantId,
    ...safe
  } = order;
  void checkout;
  void snapshot;
  void priceId;
  void provider;
  void providerEnvironment;
  void merchantId;
  return safe;
}
export function customerOrder(order: repo.OrderRecord): CustomerPurchaseOrder {
  return {
    ...publicOrder(order),
    status:
      order.status === 'pending' && Date.parse(order.expiresAt) <= Date.now()
        ? 'expired'
        : order.status,
    dramaId: order.snapshot.dramaId,
    episodeId: order.snapshot.episodeId,
  };
}
export const ownedOrder = async (id: string, identity: Identity, db?: Db) => {
  const order = requireRow(await repo.order(id, db));
  if (order.userId !== identity.userId)
    throw new ApiError(404, 'NOT_FOUND', '订单不存在');
  return order;
};
export async function playbackEntitlement(
  userId: string,
  episodeId: string,
  db?: Db,
) {
  const [e] = await query<{ drama_id: string; access_policy: string }>(
    'SELECT drama_id,access_policy FROM episodes WHERE id=$1',
    [episodeId],
    db,
  );
  if (!e) throw new ApiError(404, 'CONTENT_UNAVAILABLE', '本集暂不可播放');
  if (
    e?.access_policy === 'paid' &&
    !(await repo.hasEntitlement(userId, e.drama_id, episodeId, db))
  )
    throw new ApiError(403, 'PURCHASE_REQUIRED', '请购买本集或整剧后继续观看');
}

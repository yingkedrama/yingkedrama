import * as paidMedia from '../services/paid-media-transition';
import { Hono } from 'hono';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import { audit } from '../repositories/auth';
import { budget } from '@shortvideo/runtime/security';
import { rateLimit, digest } from '@shortvideo/runtime';
import {
  uuid,
  storeProvider,
  storeSettingsInput,
  storeSkuInput,
  storeIntentInput,
  storeVerifyInput,
  orderInput,
  productInput,
  adminProductQuoteQuery,
  productQuoteDecision,
  dramaPricingUpdate,
  zpaySettingsInput,
  paymentChannelInput,
  paymentChannelNames,
  creatorSearch,
  creatorStatusInput,
} from '@shortvideo/contracts';
import type { Variables } from './admin';
import { registered, identify } from '../services/identity';
import type { Identity } from '../services/identity';
import type { GatewaySource } from '../adapters/payments';
import {
  commerceService,
  customerOrder,
  ownedOrder,
  publicOrder,
} from '../services/commerce';
import { decideQuote, listQuotes } from '../services/product-quotes';
import { adminDramaPricing, setDramaPricing } from '../services/drama-pricing';
import * as repo from '../repositories/commerce';
import { accounts } from '../repositories/creators';
import { setCreatorEnabled } from '../services/creators';
import { resolveGateways } from '../adapters/payments';
import {
  readZpaySettings,
  saveZpaySettings,
} from '../services/payment-settings';
import {
  readPaymentChannels,
  savePaymentChannel,
} from '../services/payment-channels';
import { ApiError } from '../errors';
import type { StoreGatewayFactory } from '../adapters/stores';
import { runtimeStoreGateway } from '../adapters/stores';
import {
  readStoreSettings,
  saveStoreSettings,
  saveStoreSku,
} from '../services/store-settings';
import { currentStore, storeSkus } from '../repositories/stores';
import {
  storeCatalog,
  storeIntent,
  storeRestoreContext,
  submitStorePurchase,
} from '../services/stores';
import { receiveStoreNotification } from '../services/store-maintenance';
export function commerceRoutes(
  gateways: GatewaySource,
  stores: StoreGatewayFactory = runtimeStoreGateway,
) {
  const service = commerceService(gateways);
  const api = new Hono<{ Variables: Variables & { identity: Identity } }>();
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!(await rateLimit('commerce:ip:' + digest(c.get('remote')), 120, 60)))
      throw new ApiError(429, 'RATE_LIMIT', '请求过于频繁');
    await next();
  });
  api.get('/methods', async (c) => c.json(await service.methods()));
  api.get('/products/:dramaId', async (c) => {
    const id = uuid.parse(c.req.param('dramaId'));
    const [d] = await query(
      "SELECT id FROM dramas WHERE id=$1 AND status='published'",
      [id],
    );
    if (!d) throw new ApiError(404, 'NOT_FOUND', '剧目不存在');
    return c.json(await repo.buyableProducts(id));
  });
  api.use('*', async (c, next) => {
    c.set(
      'identity',
      registered(await identify(c.req.header('authorization'))),
    );
    await next();
  });
  api.get('/store/catalog/:dramaId', async (c) =>
    c.json(
      await storeCatalog(
        c.get('identity').userId,
        uuid.parse(c.req.param('dramaId')),
        c.req.query('provider')
          ? storeProvider.parse(c.req.query('provider'))
          : undefined,
      ),
    ),
  );
  api.get('/store/context/:provider', async (c) =>
    c.json(
      await storeRestoreContext(
        c.get('identity').userId,
        storeProvider.parse(c.req.param('provider')),
      ),
    ),
  );
  api.post('/store/intents', async (c) => {
    await rateLimit('store:intent:' + c.get('identity').userId, 10, 60);
    return c.json(
      await storeIntent(
        c.get('identity').userId,
        storeIntentInput.parse(await c.req.json()).skuId,
        uuid.parse(c.req.header('idempotency-key')),
      ),
      201,
    );
  });
  api.post('/store/verify', async (c) => {
    await rateLimit('store:verify:' + c.get('identity').userId, 30, 60);
    return c.json(
      customerOrder(
        await submitStorePurchase(
          c.get('identity').userId,
          storeVerifyInput.parse(await c.req.json()),
          stores,
        ),
      ),
    );
  });
  api.get('/entitlements/:dramaId', async (c) => {
    const id = uuid.parse(c.req.param('dramaId'));
    const rows = await query<{ kind: string; episodeId: string | null }>(
      `SELECT DISTINCT p.kind,p.episode_id AS "episodeId" FROM entitlement_grants g JOIN commerce_products p ON p.id=g.product_id JOIN payment_transactions t ON t.id=g.transaction_id WHERE g.user_id=$1 AND p.drama_id=$2 AND g.revoked_at IS NULL AND NOT t.refunded LIMIT 501`,
      [c.get('identity').userId, id],
    );
    return c.json({
      wholeDrama: rows.some((r) => r.kind === 'drama'),
      episodeIds: rows.flatMap((r) => (r.episodeId ? [r.episodeId] : [])),
    });
  });
  api.post('/orders', async (c) => {
    await rateLimit(
      'order:create:' + c.get('identity').userId,
      Number(process.env.ORDER_CREATE_PER_MINUTE ?? 10),
      60,
    );
    return c.json(
      await service.create(
        c.get('identity'),
        orderInput.parse(await c.req.json()),
        uuid.parse(c.req.header('idempotency-key')),
      ),
      201,
    );
  });
  api.get('/orders', async (c) => {
    const cursor = z.uuid().optional().parse(c.req.query('cursor'));
    const rows = await query<repo.OrderRecord>(
      `SELECT ${repo.orderColumns} FROM purchase_orders o WHERE o.user_id=$1 AND ($2::uuid IS NULL OR o.id<$2) ORDER BY o.id DESC LIMIT 21`,
      [c.get('identity').userId, cursor ?? null],
    );
    return c.json({
      items: rows.slice(0, 20).map(customerOrder),
      nextCursor: rows.length > 20 ? rows[19]?.id : null,
    });
  });
  api.get('/orders/pending', async (c) => {
    const order = await repo.pendingOrder(c.get('identity').userId, {
      dramaId: uuid.parse(c.req.query('dramaId')),
      episodeId: uuid.optional().parse(c.req.query('episodeId')) ?? null,
    });
    return c.json({ order: order ? customerOrder(order) : null });
  });
  api.get('/orders/:id', async (c) =>
    c.json(
      customerOrder(
        await ownedOrder(uuid.parse(c.req.param('id')), c.get('identity')),
      ),
    ),
  );
  api.post('/orders/:id/reconcile', async (c) => {
    const id = uuid.parse(c.req.param('id'));
    await ownedOrder(id, c.get('identity'));
    if (!(await rateLimit('order:query:' + id, 6, 60)))
      throw new ApiError(429, 'QUERY_LIMIT', '请稍后再次查询');
    return c.json(customerOrder(await service.reconcile(id)));
  });
  api.post('/orders/:id/checkout', async (c) =>
    c.json(
      await service.resume(c.get('identity'), uuid.parse(c.req.param('id'))),
    ),
  );
  api.post('/orders/:id/cancel', async (c) => {
    const id = uuid.parse(c.req.param('id'));
    return c.json({
      ok: true,
      order: await service.cancel(c.get('identity'), id),
    });
  });
  return api;
}
export function adminCommerceRoutes(gateways: GatewaySource) {
  const api = new Hono<{ Variables: Variables }>(),
    service = commerceService(gateways);
  // Each subrouter is mounted after the parent admin authentication/CSRF middleware.
  const products = new Hono<{ Variables: Variables }>();
  products.use('*', async (c, next) => {
    if (!c.get('session').actor.permissions.includes('commerce:write'))
      throw new ApiError(403, 'FORBIDDEN', '需要商品管理权限');
    await next();
  });
  products.get('/', async (c) => {
    const dramaId = uuid.optional().parse(c.req.query('dramaId'));
    return c.json(await repo.products(dramaId));
  });
  products.post('/', async (c) =>
    c.json(
      await service.setProduct(
        c.get('session').actor,
        c.get('requestId'),
        productInput.parse(await c.req.json()),
      ),
    ),
  );
  products.put('/episodes/:id', async (c) => {
    const v = z
      .object({ policy: z.enum(['free', 'paid']) })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await service.accessPolicy(
        c.get('session').actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')),
        v.policy,
      ),
    );
  });
  products.get('/quotes', async (c) => {
    const { status, cursor } = adminProductQuoteQuery.parse(c.req.query());
    return c.json(await listQuotes(status, cursor));
  });
  products.post('/quotes/:id/decision', async (c) =>
    c.json(
      await decideQuote(
        c.get('session').actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')),
        productQuoteDecision.parse(await c.req.json()),
        () => service.methods(),
      ),
    ),
  );
  products.get('/dramas/:id/pricing', async (c) =>
    c.json(
      await adminDramaPricing(uuid.parse(c.req.param('id')).toLowerCase()),
    ),
  );
  products.put('/dramas/:id/pricing', async (c) => {
    const input = dramaPricingUpdate.parse(await c.req.json());
    return c.json(
      await setDramaPricing(
        c.get('session').actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')).toLowerCase(),
        input.pricing,
        input.rowVersion,
        () => service.methods(),
      ),
    );
  });
  const transition = '/dramas/:id/paid-media-transition';
  products.get(transition, async (c) =>
    c.json(await paidMedia.paidTransitionStatus(uuid.parse(c.req.param('id')))),
  );
  products.post(transition, async (c) => {
    const actor = c.get('session').actor;
    if (!actor.permissions.includes('content:publish'))
      throw new ApiError(403, 'FORBIDDEN', '需要内容发布权限');
    await rateLimit('paid-media:prepare:' + actor.id, 8, 60);
    return c.json(
      await paidMedia.preparePaidTransition(
        actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')),
        paidMedia.transitionInput.parse(await c.req.json()),
        (await service.methods()).enabled,
      ),
      202,
    );
  });
  products.post(transition + '/:transitionId/confirm', async (c) => {
    const actor = c.get('session').actor;
    if (!actor.permissions.includes('content:publish'))
      throw new ApiError(403, 'FORBIDDEN', '需要内容发布权限');
    await rateLimit('paid-media:confirm:' + actor.id, 8, 60);
    const { reviews } = z
      .object({
        reviews: z
          .array(
            z
              .object({
                id: uuid,
                versionId: uuid,
                checks: z.tuple([
                  z.literal(true),
                  z.literal(true),
                  z.literal(true),
                  z.literal(true),
                ]),
              })
              .strict(),
          )
          .min(1)
          .max(100),
      })
      .strict()
      .parse(await c.req.json());
    await paidMedia.confirmPaidTransition(
      actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      uuid.parse(c.req.param('transitionId')),
      reviews,
      (await service.methods()).enabled,
    );
    return c.json({ ok: true });
  });
  products.delete(transition + '/:transitionId', async (c) => {
    const actor = c.get('session').actor;
    if (!actor.permissions.includes('content:publish'))
      throw new ApiError(403, 'FORBIDDEN', '需要内容发布权限');
    await paidMedia.cancelPaidTransition(
      actor,
      c.get('requestId'),
      uuid.parse(c.req.param('id')),
      uuid.parse(c.req.param('transitionId')),
    );
    return c.json({ ok: true });
  });
  products.get('/capabilities', async (c) => c.json(await service.methods()));
  api.route('/products', products);
  const settings = new Hono<{ Variables: Variables }>();
  settings.use('*', async (c, next) => {
    if (c.get('session').actor.role !== 'system_admin')
      throw new ApiError(403, 'FORBIDDEN', '仅系统管理员可配置支付');
    await next();
  });
  settings.get('/', async (c) => c.json(await readPaymentChannels()));
  settings.put('/channels/:provider', async (c) =>
    c.json(
      await savePaymentChannel(
        c.get('session').actor,
        c.get('requestId'),
        z.enum(paymentChannelNames).parse(c.req.param('provider')),
        paymentChannelInput.parse(await c.req.json()),
      ),
    ),
  );
  settings.get('/stores/:provider', async (c) =>
    c.json(
      await readStoreSettings(storeProvider.parse(c.req.param('provider'))),
    ),
  );
  settings.put('/stores/:provider', async (c) =>
    c.json(
      await saveStoreSettings(
        c.get('session').actor,
        c.get('requestId'),
        storeProvider.parse(c.req.param('provider')),
        storeSettingsInput.parse(await c.req.json()),
      ),
    ),
  );
  settings.get('/stores/:provider/skus', async (c) => {
    const provider = storeProvider.parse(c.req.param('provider')),
      config = await currentStore(provider);
    return c.json(
      config ? await storeSkus(provider, config.app_identifier) : [],
    );
  });
  settings.put('/stores/:provider/skus', async (c) =>
    c.json(
      await saveStoreSku(
        c.get('session').actor,
        c.get('requestId'),
        storeProvider.parse(c.req.param('provider')),
        storeSkuInput.parse(await c.req.json()),
      ),
    ),
  );
  settings.get('/zpay', async (c) => c.json(await readZpaySettings()));
  settings.put('/zpay', async (c) =>
    c.json(
      await saveZpaySettings(
        c.get('session').actor,
        c.get('requestId'),
        zpaySettingsInput.parse(await c.req.json()),
      ),
    ),
  );
  api.route('/settings', settings);

  api.get('/orders', async (c) => {
    if (!c.get('session').actor.permissions.includes('orders:read'))
      throw new ApiError(403, 'FORBIDDEN', '需要订单查询权限');
    const cursor = z.uuid().optional().parse(c.req.query('cursor'));
    const rows = await query<repo.OrderRecord>(
      `SELECT ${repo.orderColumns} FROM purchase_orders o WHERE ($1::uuid IS NULL OR o.id<$1) ORDER BY o.id DESC LIMIT 21`,
      [cursor ?? null],
    );
    return c.json({
      items: rows.slice(0, 20).map(publicOrder),
      nextCursor: rows.length > 20 ? rows[19]?.id : null,
    });
  });
  api.post('/orders/:id/refund', async (c) => {
    if (!c.get('session').actor.permissions.includes('refunds:write'))
      throw new ApiError(403, 'FORBIDDEN', '需要退款权限');
    const v = z
      .object({ reason: z.string().trim().min(1).max(500) })
      .strict()
      .parse(await c.req.json());
    return c.json(
      await service.refund(
        c.get('session').actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')),
        v.reason,
      ),
    );
  });
  api.post('/orders/:id/reconcile', async (c) => {
    if (!c.get('session').actor.permissions.includes('orders:read'))
      throw new ApiError(403, 'FORBIDDEN', '需要订单查询权限');
    return c.json(
      publicOrder(await service.reconcile(uuid.parse(c.req.param('id')))),
    );
  });

  const finance = new Hono<{ Variables: Variables }>();
  finance.use('*', async (c, next) => {
    if (!c.get('session').actor.permissions.includes('finance:reconcile'))
      throw new ApiError(403, 'FORBIDDEN', '需要财务对账权限');
    await next();
  });
  finance.get('/runs', async (c) =>
    c.json(
      await query(
        `SELECT id,provider,environment,bill_date::text,status,attempts,row_count,error_code,updated_at FROM reconciliation_runs ORDER BY bill_date DESC,id DESC LIMIT 100`,
      ),
    ),
  );
  finance.get('/issues', async (c) =>
    c.json(
      await query(
        `SELECT id,run_id,inbox_id,reference,code,status,created_at FROM reconciliation_issues WHERE status<>'resolved' ORDER BY created_at,id LIMIT 100`,
      ),
    ),
  );
  finance.get('/alerts', async (c) =>
    c.json(
      await query(
        `SELECT id,code,reference,created_at FROM security_alerts WHERE status='open' ORDER BY created_at,id LIMIT 100`,
      ),
    ),
  );
  finance.get('/inbox', async (c) =>
    c.json(
      await query(
        `SELECT id,provider,environment,status,attempts,error_code,received_at FROM payment_inbox WHERE status<>'succeeded' ORDER BY received_at,id LIMIT 100`,
      ),
    ),
  );
  finance.get('/stores', async (c) =>
    c.json({
      inbox: await query(
        "SELECT id,configuration_id,status,attempts,error_code,created_at FROM store_inbox WHERE status<>'succeeded' ORDER BY created_at,id LIMIT 100",
      ),
      purchases: await query(
        'SELECT order_id,acknowledged,attention,attempts,error_code,check_at FROM store_purchases WHERE attention OR NOT acknowledged ORDER BY check_at,order_id LIMIT 100',
      ),
    }),
  );
  finance.post('/stores/retry/:kind/:id', async (c) => {
    const kind = z.enum(['inbox', 'purchase']).parse(c.req.param('kind')),
      id = uuid.parse(c.req.param('id'));
    await transaction(async (db) => {
      const result =
        kind === 'inbox'
          ? await db.query(
              "UPDATE store_inbox SET status='pending',attempts=0,next_attempt_at=now(),lease_token=NULL,locked_until=NULL WHERE id=$1 AND (locked_until IS NULL OR locked_until<=now())",
              [id],
            )
          : await db.query(
              'UPDATE store_purchases SET attention=false,attempts=0,check_at=now(),lease_token=NULL,locked_until=NULL WHERE order_id=$1 AND (locked_until IS NULL OR locked_until<=now())',
              [id],
            );
      if (!result.rowCount)
        throw new ApiError(409, 'STORE_TASK_BUSY', '任务不存在或仍在处理中');
      await audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'store.retry',
        kind,
        id,
        {},
      );
    });
    return c.json({ ok: true });
  });
  finance.post('/runs', async (c) => {
    const input = z
      .object({
        provider: z.enum(['stripe', 'wechat', 'alipay']),
        date: z.iso.date(),
      })
      .strict()
      .parse(await c.req.json());
    const provider = (await resolveGateways(gateways))[input.provider];
    if (!provider)
      throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '渠道未配置');
    if (
      Date.parse(input.date) > Date.now() - 86400000 ||
      Date.parse(input.date) < Date.now() - 90 * 86400000
    )
      throw new ApiError(400, 'INVALID_DATE', '请选择最近九十天的完整账日');
    await transaction(async (db) => {
      await db.query(
        `INSERT INTO reconciliation_runs(provider,environment,merchant_id,bill_date,payment_config_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider,environment,merchant_id,bill_date) DO UPDATE SET status='pending',attempts=0,next_attempt_at=now(),lease_token=NULL,locked_until=NULL,updated_at=now() WHERE reconciliation_runs.locked_until IS NULL OR reconciliation_runs.locked_until<=now()`,
        [
          provider.name,
          provider.environment,
          provider.merchantId,
          input.date,
          provider.configurationId ?? null,
        ],
      );
      await audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'finance.schedule',
        'bill',
        input.date,
        { provider: provider.name },
      );
    });
    return c.json({ ok: true });
  });
  finance.post('/retry/:kind/:id', async (c) => {
    const kind = z.enum(['inbox', 'runs', 'issues']).parse(c.req.param('kind')),
      id = uuid.parse(c.req.param('id'));
    await transaction(async (db) => {
      const table = kind === 'inbox' ? 'payment_inbox' : 'reconciliation_runs';
      if (kind === 'issues') {
        const [item] = await query<{
          run_id: string | null;
          inbox_id: string | null;
        }>(
          'SELECT run_id,inbox_id FROM reconciliation_issues WHERE id=$1 FOR UPDATE',
          [id],
          db,
        );
        if (!item) throw new ApiError(404, 'NOT_FOUND', '差异不存在');
        const target = item.run_id ? 'reconciliation_runs' : 'payment_inbox';
        await db.query(
          `UPDATE ${target} SET status='pending',attempts=0,next_attempt_at=now(),locked_until=NULL,lease_token=NULL WHERE id=$1 AND (locked_until IS NULL OR locked_until<=now())`,
          [item.run_id ?? item.inbox_id],
        );
        await db.query(
          "UPDATE reconciliation_issues SET status='retrying',updated_at=now() WHERE id=$1",
          [id],
        );
      } else
        await db.query(
          `UPDATE ${table} SET status='pending',attempts=0,next_attempt_at=now(),locked_until=NULL,lease_token=NULL,updated_at=now() WHERE id=$1 AND (locked_until IS NULL OR locked_until<=now())`,
          [id],
        );
      await audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'finance.retry',
        kind,
        id,
        {},
      );
    });
    return c.json({ ok: true });
  });
  api.route('/finance', finance);
  api.get('/users', async (c) => {
    if (!c.get('session').actor.permissions.includes('users:write'))
      throw new ApiError(403, 'FORBIDDEN', '需要用户管理权限');
    const input = z
      .object({
        q: creatorSearch.optional(),
        cursor: uuid.optional(),
      })
      .parse(c.req.query());
    const rows = await accounts(input.q ?? '', input.cursor ?? null);
    return c.json({
      items: rows.slice(0, 20),
      nextCursor: rows.length > 20 ? rows[19]?.id : null,
    });
  });
  api.put('/users/:id/creator', async (c) => {
    const actor = c.get('session').actor;
    if (!actor.permissions.includes('users:write'))
      throw new ApiError(403, 'FORBIDDEN', '需要用户管理权限');
    const input = creatorStatusInput.parse(await c.req.json());
    return c.json(
      await setCreatorEnabled(
        actor,
        c.get('requestId'),
        uuid.parse(c.req.param('id')),
        input.enabled,
      ),
    );
  });
  api.put('/users/:id', async (c) => {
    if (!c.get('session').actor.permissions.includes('users:write'))
      throw new ApiError(403, 'FORBIDDEN', '需要用户管理权限');
    const input = z
      .object({ status: z.enum(['active', 'disabled']) })
      .strict()
      .parse(await c.req.json());
    const id = uuid.parse(c.req.param('id'));
    await transaction(async (db) => {
      const result = await db.query(
        "UPDATE users SET status=$2,updated_at=now() WHERE id=$1 AND status<>'closed' AND account_kind='registered'",
        [id, input.status],
      );
      if (!result.rowCount)
        throw new ApiError(409, 'USER_UNAVAILABLE', '用户不存在或已注销');
      await db.query(
        'UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1',
        [id],
      );
      await audit(
        db,
        c.get('session').actor,
        c.get('requestId'),
        'user.status',
        'user',
        id,
        { status: input.status },
      );
    });
    return c.json({ ok: true });
  });
  return api;
}
export function paymentHooks(gateways: GatewaySource) {
  const api = new Hono<{ Variables: Variables }>(),
    service = commerceService(gateways);
  api.on(['GET', 'POST'], '/:provider', async (c) =>
    budget('payment:notify', 4, async () => {
      const provider = z
        .enum(['wechat', 'alipay', 'stripe', 'zpay'])
        .parse(c.req.param('provider'));
      if (c.req.method === 'GET' && provider !== 'zpay')
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', '不支持此请求方法');
      c.header('Cache-Control', 'no-store');
      const raw =
        c.req.method === 'GET'
          ? new URL(c.req.url).search.slice(1)
          : new TextDecoder('utf-8', { fatal: true }).decode(
              await c.req.arrayBuffer(),
            );
      await service.hook(
        provider,
        raw,
        c.req.raw.headers,
        z.uuid().optional().parse(c.req.query('config')),
      );
      return provider === 'alipay' || provider === 'zpay'
        ? c.text('success')
        : c.json(
            provider === 'wechat'
              ? { code: 'SUCCESS', message: '成功' }
              : { received: true },
          );
    }),
  );
  return api;
}

export function storeHooks(stores: StoreGatewayFactory = runtimeStoreGateway) {
  const api = new Hono<{ Variables: Variables }>();
  api.post('/:provider/:configurationId', async (c) => {
    c.header('Cache-Control', 'no-store');
    await receiveStoreNotification(
      storeProvider.parse(c.req.param('provider')),
      uuid.parse(c.req.param('configurationId')),
      new TextDecoder('utf-8', { fatal: true }).decode(
        await c.req.arrayBuffer(),
      ),
      c.req.raw.headers,
      stores,
    );
    return c.json({ received: true });
  });
  return api;
}

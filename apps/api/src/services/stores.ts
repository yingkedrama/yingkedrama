import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { budget } from '@shortvideo/runtime/security';
import type { StoreProvider, StoreCatalog } from '@shortvideo/contracts';
import { currentStore, storeVersion } from '../repositories/stores';
import type { StoreConfig } from '../repositories/stores';
import { runtimeStoreGateway } from '../adapters/stores';
import type { StoreGatewayFactory } from '../adapters/stores';
import { storeCredentials, storeFieldsComplete } from './store-settings';
import { encryptPaymentKey, decryptPaymentKey } from './payment-settings';
import { revoke } from './commerce';
import * as commerce from '../repositories/commerce';
import { ApiError, requireRow } from '../errors';

export const storeReferenceHash = (
  provider: StoreProvider,
  reference: string,
) =>
  createHash('sha256')
    .update(provider + ':' + reference)
    .digest('hex');
export const isStore = (value: string): value is StoreProvider =>
  value === 'app_store' || value === 'google_play';
export async function storeAvailable(
  provider: StoreProvider,
): Promise<StoreProvider | null> {
  const config = await currentStore(provider);
  return config?.public_config.publicBaseUrl &&
    storeFieldsComplete(
      provider,
      config.public_config.fields,
      storeCredentials(config),
      config.environment,
    )
    ? provider
    : null;
}
export async function availableStores(): Promise<StoreProvider[]> {
  const providers = await Promise.all([
    storeAvailable('app_store'),
    storeAvailable('google_play'),
  ]);
  return providers.filter((p): p is StoreProvider => p !== null);
}
async function accountBinding(userId: string, db?: Db) {
  const id = randomUUID(),
    google = createHash('sha256')
      .update('google:' + id)
      .digest('hex');
  await query(
    'INSERT INTO store_accounts(id,user_id,google_account_id) VALUES($1,$2,$3) ON CONFLICT(user_id) DO NOTHING',
    [id, userId, google],
    db,
  );
  return requireRow(
    (
      await query<{ id: string; google_account_id: string }>(
        'SELECT id,google_account_id FROM store_accounts WHERE user_id=$1',
        [userId],
        db,
      )
    )[0],
  );
}
const availableSkuSql = `SELECT s.id AS "skuId",s.product_id AS "productId",s.sku,d.title||CASE WHEN p.kind='drama' THEN ' · 整剧' ELSE ' · 第 '||e.episode_no||' 集' END AS title FROM store_skus s JOIN commerce_products p ON p.id=s.product_id JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id WHERE s.provider=$1 AND s.app_identifier=$2 AND s.enabled AND p.status='active' AND d.status='published' AND ((p.kind='episode' AND e.status='published' AND e.access_policy='paid') OR (p.kind='drama' AND EXISTS(SELECT 1 FROM episodes x WHERE x.drama_id=d.id AND x.status='published' AND x.access_policy='paid')))`;
export async function storeRestoreContext(
  userId: string,
  provider: StoreProvider,
) {
  const config = await currentStore(provider);
  if (!config) throw new ApiError(503, 'STORE_NOT_CONFIGURED', '商店尚未配置');
  const binding = await accountBinding(userId);
  return {
    provider,
    accountToken:
      provider === 'app_store' ? binding.id : binding.google_account_id,
  };
}
export async function storeCatalog(
  userId: string,
  dramaId: string,
  requested?: StoreProvider,
): Promise<StoreCatalog> {
  const available = await availableStores();
  const provider = requested
    ? available.find((p) => p === requested)
    : available.length === 1
      ? available[0]
      : null;
  if (!provider)
    throw new ApiError(503, 'STORE_NOT_AVAILABLE', '当前商店尚未开放购买');
  const config = requireRow(await currentStore(provider));
  allowStoreTest(config, userId);
  const binding = await accountBinding(userId);
  const products = await query<StoreCatalog['products'][number]>(
    availableSkuSql + ' AND p.drama_id=$3 ORDER BY s.id LIMIT 100',
    [provider, config.app_identifier, dramaId],
  );
  return {
    provider,
    accountToken:
      provider === 'app_store' ? binding.id : binding.google_account_id,
    products,
  };
}
export async function storeIntent(userId: string, skuId: string, key: string) {
  const skuProvider = (
    await query<{ provider: StoreProvider }>(
      'SELECT provider FROM store_skus WHERE id=$1',
      [skuId],
    )
  )[0]?.provider;
  const provider = skuProvider ? await storeAvailable(skuProvider) : null;
  if (!provider)
    throw new ApiError(503, 'STORE_NOT_AVAILABLE', '当前商店尚未开放购买');
  const config = requireRow(await currentStore(provider));
  allowStoreTest(config, userId);
  return transaction(async (db) => {
    requireRow(
      (
        await query(
          "SELECT id FROM users WHERE id=$1 AND status='active' AND account_kind='registered' FOR UPDATE",
          [userId],
          db,
        )
      )[0],
    );
    const [old] = await query<{ id: string; sku_id: string; expires_at: Date }>(
      'SELECT id,sku_id,expires_at FROM store_intents WHERE user_id=$1 AND idempotency_key=$2',
      [userId, key],
      db,
    );
    if (old && (old.sku_id !== skuId || old.expires_at.getTime() <= Date.now()))
      throw new ApiError(
        409,
        'STORE_INTENT_EXPIRED',
        '购买请求已变化或过期，请重新选择商品',
      );
    const sku = requireRow(
      (
        await query<{
          skuId: string;
          productId: string;
          sku: string;
          title: string;
        }>(
          availableSkuSql + ' AND s.id=$3 FOR SHARE OF s,p,d',
          [provider, config.app_identifier, skuId],
          db,
        )
      )[0],
      '商店商品尚未就绪',
    );
    const product = requireRow(
      (
        await query<{ drama_id: string; episode_id: string | null }>(
          'SELECT drama_id,episode_id FROM commerce_products WHERE id=$1',
          [sku.productId],
          db,
        )
      )[0],
    );
    if (
      await commerce.hasEntitlement(
        userId,
        product.drama_id,
        product.episode_id,
        db,
      )
    )
      throw new ApiError(409, 'ALREADY_OWNED', '已拥有此内容，请使用恢复购买');
    const binding = await accountBinding(userId, db);
    const id =
      old?.id ??
      requireRow(
        (
          await query<{ id: string }>(
            'INSERT INTO store_intents(user_id,configuration_id,sku_id,idempotency_key) VALUES($1,$2,$3,$4) RETURNING id',
            [userId, config.id, skuId, key],
            db,
          )
        )[0],
      ).id;
    return {
      intentId: id,
      provider,
      sku: sku.sku,
      accountToken:
        provider === 'app_store' ? binding.id : binding.google_account_id,
    };
  });
}
export interface StoreFence {
  kind: 'inbox' | 'purchase';
  id: string;
  token: string;
}
async function assertStoreFence(db: Db, fence?: StoreFence) {
  if (!fence) return;
  const table = fence.kind === 'inbox' ? 'store_inbox' : 'store_purchases',
    id = fence.kind === 'inbox' ? 'id' : 'order_id';
  const [valid] = await query(
    `SELECT ${id} FROM ${table} WHERE ${id}=$1 AND lease_token=$2 AND locked_until>now() FOR UPDATE`,
    [fence.id, fence.token],
    db,
  );
  if (!valid) throw new ApiError(409, 'STALE_STORE_TASK', '商店任务租约已失效');
}
export function allowStoreTest(config: StoreConfig, userId: string) {
  if (
    config.environment === 'test' &&
    process.env.NODE_ENV === 'production' &&
    !(process.env.STORE_SANDBOX_USER_IDS ?? '')
      .split(',')
      .map((x) => x.trim())
      .includes(userId)
  )
    throw new ApiError(
      403,
      'STORE_SANDBOX_ACCOUNT_REQUIRED',
      '此账号未获沙箱验收授权',
    );
}
export async function persistStoreRevocation(
  db: Db,
  config: StoreConfig,
  reference: string,
) {
  const hash = storeReferenceHash(config.provider, reference);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    'store-reference:' + hash,
  ]);
  await db.query(
    'INSERT INTO store_revocations(provider,app_identifier,environment,reference_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [config.provider, config.app_identifier, config.environment, hash],
  );
  const known = await query<{ id: string; transaction_id: string }>(
    `SELECT o.id,t.id AS transaction_id FROM store_purchases s JOIN purchase_orders o ON o.id=s.order_id JOIN payment_transactions t ON t.order_id=o.id WHERE s.reference_hash=$1 AND o.provider=$2 AND o.merchant_id=$3 AND o.provider_environment=$4 FOR UPDATE OF o,t`,
    [hash, config.provider, config.app_identifier, config.environment],
    db,
  );
  for (const row of known) await revoke(db, row.id, row.transaction_id);
}
export async function verifyStorePurchase(
  config: StoreConfig,
  reference: string,
  expectedUser?: string,
  intentId?: string,
  factory: StoreGatewayFactory = runtimeStoreGateway,
  fence?: StoreFence,
  expectRevoked = false,
) {
  const gateway = factory(config);
  const fact = await budget('store:lookup', 2, () => gateway.verify(reference));
  if (fact.state === 'pending')
    throw new ApiError(
      503,
      'STORE_PURCHASE_PENDING',
      '商店购买尚待确认，请稍后恢复购买',
    );
  if (expectRevoked && !fact.revoked)
    throw new ApiError(503, 'STORE_EVENT_NOT_FINAL', '商店退款状态尚未就绪');
  const binding = requireRow(
    (
      await query<{ user_id: string }>(
        config.provider === 'app_store'
          ? 'SELECT user_id FROM store_accounts WHERE id::text=$1'
          : 'SELECT user_id FROM store_accounts WHERE google_account_id=$1',
        [fact.accountToken],
      )
    )[0],
    '购买未绑定本站账号，请使用购买时的账号',
  );
  if (expectedUser && binding.user_id !== expectedUser)
    throw new ApiError(
      403,
      'STORE_ACCOUNT_MISMATCH',
      '此购买属于另一个账号，不能转移权益',
    );
  allowStoreTest(config, binding.user_id);
  const referenceHash = storeReferenceHash(config.provider, reference);
  // Commit authoritative revocations even if a refunded channel no longer exposes its original price.
  if (fact.revoked)
    await transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'store-reference:' + referenceHash,
      ]);
      await assertStoreFence(db, fence);
      await persistStoreRevocation(db, config, reference);
    });
  const outcome = await transaction(async (db) => {
    // Use the same order for API, notification and maintenance locks.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      'store-reference:' + referenceHash,
    ]);
    await assertStoreFence(db, fence);
    requireRow(
      (
        await query(
          'SELECT id FROM users WHERE id=$1 FOR UPDATE',
          [binding.user_id],
          db,
        )
      )[0],
      '购买账号不可用',
    );
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      'store-transaction:' +
        config.provider +
        ':' +
        config.environment +
        ':' +
        fact.transactionId,
    ]);
    const sku = requireRow(
      (
        await query<{
          id: string;
          product_id: string;
          title: string;
          kind: string;
          drama_id: string;
          episode_id: string | null;
        }>(
          `SELECT s.id,s.product_id,p.kind,p.drama_id,p.episode_id,d.title||CASE WHEN p.kind='drama' THEN ' · 整剧' ELSE ' · 第 '||e.episode_no||' 集' END AS title FROM store_skus s JOIN commerce_products p ON p.id=s.product_id JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id WHERE s.provider=$1 AND s.app_identifier=$2 AND s.sku=$3 FOR SHARE OF s,p`,
          [config.provider, config.app_identifier, fact.sku],
          db,
        )
      )[0],
      '商店商品未绑定本站内容',
    );
    if (intentId) {
      const [intent] = await query(
        'SELECT id FROM store_intents WHERE id=$1 AND user_id=$2 AND sku_id=$3 AND configuration_id=$4',
        [intentId, binding.user_id, sku.id, config.id],
        db,
      );
      if (!intent)
        throw new ApiError(
          409,
          'STORE_INTENT_MISMATCH',
          '购买与申请商品不一致',
        );
    }
    const [existing] = await query<{
      id: string;
      user_id: string;
      product_id: string;
      refunded: boolean;
      amount_minor: number;
      currency: string;
      transaction: string;
      store_sku_id: string;
      merchant_id: string;
    }>(
      `SELECT o.id,o.user_id,o.product_id,o.amount_minor,o.currency,o.store_sku_id,o.merchant_id,t.id AS transaction,t.refunded FROM payment_transactions t JOIN purchase_orders o ON o.id=t.order_id WHERE t.provider=$1 AND t.environment=$2 AND t.transaction_id=$3 FOR UPDATE OF o,t`,
      [config.provider, config.environment, fact.transactionId],
      db,
    );
    if (
      existing &&
      (existing.user_id !== binding.user_id ||
        existing.product_id !== sku.product_id ||
        existing.store_sku_id !== sku.id ||
        existing.merchant_id !== config.app_identifier)
    )
      throw new ApiError(
        409,
        'STORE_TRANSACTION_CLAIMED',
        '商店交易已关联其他订单',
      );
    if (existing) {
      const claim = requireRow(
        (
          await query<{ reference_hash: string }>(
            'SELECT reference_hash FROM store_purchases WHERE order_id=$1',
            [existing.id],
            db,
          )
        )[0],
      );
      if (claim.reference_hash !== referenceHash)
        throw new ApiError(409, 'STORE_REFERENCE_MISMATCH', '交易来源不一致');
    }
    const tombstone =
      (
        await query(
          'SELECT 1 FROM store_revocations WHERE provider=$1 AND app_identifier=$2 AND environment=$3 AND reference_hash=$4',
          [
            config.provider,
            config.app_identifier,
            config.environment,
            referenceHash,
          ],
          db,
        )
      ).length > 0;
    const revoked = fact.revoked || existing?.refunded === true || tombstone;
    if (
      existing &&
      !revoked &&
      (existing.amount_minor !== fact.amountMinor ||
        existing.currency !== fact.currency)
    )
      throw new ApiError(
        409,
        'STORE_AMOUNT_MISMATCH',
        '商店订单金额发生异常变化',
      );
    if (fact.state === 'cancelled' && !existing)
      throw new ApiError(409, 'STORE_PURCHASE_CANCELLED', '商店已取消此购买');
    let id = existing?.id,
      transactionId = existing?.transaction;
    if (!id) {
      if (
        !fact.transactionId ||
        !Number.isSafeInteger(fact.amountMinor) ||
        fact.amountMinor < 1 ||
        fact.amountMinor > 100000000 ||
        !/^[A-Z]{3}$/.test(fact.currency)
      )
        throw new ApiError(
          409,
          'STORE_PRICE_UNAVAILABLE',
          '商店未返回有效价格，无法入账',
        );
      const price = requireRow(
        (
          await query<{ id: string }>(
            'INSERT INTO product_prices(product_id,amount_minor,currency,active) VALUES($1,$2,$3,false) RETURNING id',
            [sku.product_id, fact.amountMinor, fact.currency],
            db,
          )
        )[0],
      );
      id = randomUUID();
      await db.query(
        `INSERT INTO purchase_orders(id,user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash,provider,provider_environment,merchant_id,store_config_id,store_sku_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$5,$11,$12,$13,$14)`,
        [
          id,
          binding.user_id,
          sku.product_id,
          price.id,
          config.provider,
          fact.amountMinor,
          fact.currency,
          JSON.stringify({
            kind: sku.kind,
            dramaId: sku.drama_id,
            episodeId: sku.episode_id,
            title: sku.title,
          }),
          randomUUID(),
          referenceHash,
          config.environment,
          config.app_identifier,
          config.id,
          sku.id,
        ],
      );
      transactionId = requireRow(
        (
          await query<{ id: string }>(
            'INSERT INTO payment_transactions(order_id,provider,environment,transaction_id,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
            [
              id,
              config.provider,
              config.environment,
              fact.transactionId,
              fact.amountMinor,
              fact.currency,
            ],
            db,
          )
        )[0],
      ).id;
      await db.query(
        'INSERT INTO store_purchases(order_id,reference_hash,encrypted_reference,acknowledged) VALUES($1,$2,$3,$4)',
        [
          id,
          referenceHash,
          JSON.stringify(encryptPaymentKey('store-reference:' + id, reference)),
          fact.acknowledged || revoked,
        ],
      );
    }
    if (!transactionId) throw new Error('Missing store transaction');
    if (revoked) {
      await db.query(
        'INSERT INTO store_revocations(provider,app_identifier,environment,reference_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [
          config.provider,
          config.app_identifier,
          config.environment,
          referenceHash,
        ],
      );
      await revoke(db, id, transactionId);
    } else {
      await db.query("UPDATE purchase_orders SET status='paid' WHERE id=$1", [
        id,
      ]);
      await db.query(
        'INSERT INTO entitlement_grants(user_id,product_id,transaction_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [binding.user_id, sku.product_id, transactionId],
      );
    }
    await db.query(
      "UPDATE store_purchases SET acknowledged=acknowledged OR $2,check_at=now()+interval '6 hours' WHERE order_id=$1",
      [id, fact.acknowledged || revoked],
    );
    await db.query(
      `INSERT INTO admin_audit_logs(actor_type,action,resource_type,resource_id,request_id,changes) VALUES('system','store.verified','order',$1,$2,$3)`,
      [
        id,
        randomUUID(),
        JSON.stringify({ provider: config.provider, refunded: revoked }),
      ],
    );
    if (fence?.kind === 'inbox')
      await db.query(
        "UPDATE store_inbox SET status='succeeded',locked_until=NULL,error_code=NULL WHERE id=$1 AND lease_token=$2",
        [fence.id, fence.token],
      );
    return { id, revoked };
  });
  const orderId = outcome.id;
  if (
    config.provider === 'google_play' &&
    !fact.acknowledged &&
    !outcome.revoked
  ) {
    try {
      await budget('store:lookup', 2, () =>
        gateway.acknowledge(reference, fact.sku),
      );
      await query(
        'UPDATE store_purchases SET acknowledged=true WHERE order_id=$1',
        [orderId],
      );
    } catch {
      await query(
        "UPDATE store_purchases SET check_at=LEAST(check_at,now()+interval '30 seconds'),error_code='STORE_ACK_PENDING' WHERE order_id=$1",
        [orderId],
      );
    }
  }
  return requireRow(await commerce.order(orderId));
}
export async function submitStorePurchase(
  userId: string,
  input: {
    provider: StoreProvider;
    reference: string;
    intentId?: string | undefined;
  },
  factory: StoreGatewayFactory = runtimeStoreGateway,
) {
  const [known] = await query<{ store_config_id: string; user_id: string }>(
    `SELECT o.store_config_id,o.user_id FROM store_purchases s JOIN purchase_orders o ON o.id=s.order_id WHERE s.reference_hash=$1 AND o.provider=$2 LIMIT 1`,
    [storeReferenceHash(input.provider, input.reference), input.provider],
  );
  if (known && known.user_id !== userId)
    throw new ApiError(403, 'STORE_ACCOUNT_MISMATCH', '此购买属于另一个账号');
  const intent = input.intentId
    ? (
        await query<{ configuration_id: string }>(
          'SELECT configuration_id FROM store_intents WHERE id=$1 AND user_id=$2',
          [input.intentId, userId],
        )
      )[0]
    : null;
  if (input.intentId && !intent)
    throw new ApiError(404, 'NOT_FOUND', '购买请求不存在');
  const config = requireRow(
    known
      ? await storeVersion(known.store_config_id)
      : intent
        ? await storeVersion(intent.configuration_id)
        : await currentStore(input.provider),
    '商店尚未配置',
  );
  if (config.provider !== input.provider)
    throw new ApiError(409, 'STORE_CONFIG_MISMATCH', '商店渠道不匹配');
  return verifyStorePurchase(
    config,
    input.reference,
    userId,
    input.intentId,
    factory,
  );
}
export async function recheckStoreOrder(
  id: string,
  factory: StoreGatewayFactory = runtimeStoreGateway,
  fence?: StoreFence,
) {
  const [source] = await query<{
    store_config_id: string;
    encrypted_reference: unknown;
    user_id: string;
  }>(
    `SELECT o.store_config_id,o.user_id,s.encrypted_reference FROM store_purchases s JOIN purchase_orders o ON o.id=s.order_id WHERE o.id=$1`,
    [id],
  );
  const row = requireRow(source),
    config = requireRow(await storeVersion(row.store_config_id));
  const order = await verifyStorePurchase(
    config,
    decryptPaymentKey('store-reference:' + id, row.encrypted_reference),
    row.user_id,
    undefined,
    factory,
    fence,
  );
  if (fence?.kind === 'purchase') {
    const [claim] = await query<{ acknowledged: boolean }>(
      'SELECT acknowledged FROM store_purchases WHERE order_id=$1',
      [id],
    );
    if (!claim?.acknowledged)
      throw new ApiError(503, 'STORE_ACK_PENDING', '商店确认尚待重试');
  }
  return order;
}

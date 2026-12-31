import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { Product, PurchaseOrder, Checkout } from '@shortvideo/contracts';
import { maxDramaEpisodes } from '@shortvideo/contracts';
export interface OrderRecord extends PurchaseOrder {
  provider: string | null;
  providerEnvironment: string | null;
  merchantId: string | null;
  priceId: string;
  configurationId: string | null;
  checkout: Checkout | null;
  snapshot: {
    kind: 'episode' | 'drama';
    dramaId: string;
    episodeId: string | null;
    title: string;
  };
}
export const orderColumns = `o.payment_config_id AS "configurationId",o.provider,o.provider_environment AS "providerEnvironment",o.merchant_id AS "merchantId",o.id,o.user_id AS "userId",o.product_id AS "productId",o.price_id AS "priceId",o.method,o.amount_minor AS "amountMinor",o.currency,o.status,o.snapshot,o.snapshot->>'title' AS title,o.checkout,(to_jsonb(o.created_at)#>>'{}') AS "createdAt",(to_jsonb(o.expires_at)#>>'{}') AS "expiresAt"`;
export const order = async (id: string, db?: Db, lock = false) =>
  (
    await query<OrderRecord>(
      `SELECT ${orderColumns} FROM purchase_orders o WHERE o.id=$1${lock ? ' FOR UPDATE' : ''}`,
      [id],
      db,
    )
  )[0];

export async function pendingOrder(
  userId: string,
  { dramaId, episodeId }: ProductTarget,
  db?: Db,
) {
  const [pending] = await query<OrderRecord>(
    `SELECT ${orderColumns} FROM purchase_orders o JOIN commerce_products p ON p.id=o.product_id
     WHERE o.user_id=$1 AND p.drama_id=$2 AND o.status='pending' AND o.expires_at>now()
       AND (p.episode_id IS NULL OR $3::uuid IS NULL OR p.episode_id=$3)
     ORDER BY (p.episode_id IS NOT DISTINCT FROM $3) DESC,o.created_at DESC,o.id DESC LIMIT 1`,
    [userId, dramaId, episodeId],
    db,
  );
  return pending;
}
const productSelect = `SELECT p.id,p.kind,p.drama_id AS "dramaId",p.episode_id AS "episodeId",
  d.title||CASE WHEN e.id IS NULL THEN ' · 整剧' ELSE ' · 第 '||e.episode_no||' 集' END AS title,
  p.status,p.row_version::text AS "rowVersion",dp.drama_id IS NOT NULL AS "managedPricing",
  COALESCE((SELECT json_agg(json_build_object('id',r.id,'amountMinor',r.amount_minor,'currency',r.currency) ORDER BY r.currency)
            FROM product_prices r WHERE r.product_id=p.id AND r.active),'[]') AS prices
  FROM commerce_products p JOIN dramas d ON d.id=p.drama_id AND d.archived_at IS NULL
  LEFT JOIN episodes e ON e.id=p.episode_id LEFT JOIN drama_pricing dp ON dp.drama_id=p.drama_id`;

export const sellableProduct = `p.status='active' AND d.status='published' AND (
  (p.kind='episode' AND e.deleted_at IS NULL AND e.status='published' AND e.access_policy='paid')
  OR (p.kind='drama' AND EXISTS(SELECT 1 FROM episodes x
      WHERE x.drama_id=d.id AND x.deleted_at IS NULL AND x.status='published' AND x.access_policy='paid'))
)`;

export function products(dramaId?: string, db?: Db) {
  return query<Product>(
    dramaId
      ? `${productSelect} WHERE e.deleted_at IS NULL AND p.drama_id=$1 ORDER BY e.episode_no NULLS FIRST,p.id LIMIT $2`
      : `${productSelect} WHERE e.deleted_at IS NULL ORDER BY p.id DESC LIMIT 100`,
    dramaId ? [dramaId, maxDramaEpisodes + 1] : [],
    db,
  );
}

export function buyableProducts(dramaId: string) {
  return query<Product>(
    `${productSelect} WHERE p.drama_id=$1 AND ${sellableProduct}
     ORDER BY e.episode_no NULLS FIRST,p.id LIMIT $2`,
    [dramaId, maxDramaEpisodes + 1],
  );
}
export async function hasEntitlement(
  userId: string,
  dramaId: string,
  episodeId: string | null,
  db?: Db,
) {
  const [row] = await query(
    `SELECT g.id FROM entitlement_grants g JOIN commerce_products p ON p.id=g.product_id JOIN payment_transactions t ON t.id=g.transaction_id WHERE g.user_id=$1 AND g.revoked_at IS NULL AND NOT t.refunded AND p.drama_id=$2 AND (p.kind='drama' OR p.episode_id=$3) LIMIT 1`,
    [userId, dramaId, episodeId],
    db,
  );
  return !!row;
}

export interface ProductTarget {
  dramaId: string;
  episodeId: string | null;
}

export async function productForTarget(
  db: Db,
  { dramaId, episodeId }: ProductTarget,
  lock = false,
) {
  const [row] = await query<Pick<Product, 'id' | 'rowVersion' | 'status'>>(
    `SELECT id,row_version::text AS "rowVersion",status FROM commerce_products
     WHERE drama_id=$1 AND kind=$2 AND episode_id IS NOT DISTINCT FROM $3${lock ? ' FOR UPDATE' : ''}`,
    [dramaId, episodeId ? 'episode' : 'drama', episodeId],
    db,
  );
  return row;
}

export async function insertProduct(
  db: Db,
  target: ProductTarget,
  status: Product['status'],
) {
  const [row] = await query<{ id: string }>(
    'INSERT INTO commerce_products(kind,drama_id,episode_id,status) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
    [
      target.episodeId ? 'episode' : 'drama',
      target.dramaId,
      target.episodeId,
      status,
    ],
    db,
  );
  return row;
}

export async function updateProductStatus(
  db: Db,
  id: string,
  status: Product['status'],
) {
  await db.query(
    'UPDATE commerce_products SET status=$2,row_version=row_version+1 WHERE id=$1',
    [id, status],
  );
}

export async function replacePrice(
  db: Db,
  id: string,
  currency: string,
  amountMinor: number,
) {
  await db.query(
    'UPDATE product_prices SET active=false WHERE product_id=$1 AND currency=$2 AND active',
    [id, currency],
  );
  await db.query(
    'INSERT INTO product_prices(product_id,amount_minor,currency) VALUES($1,$2,$3)',
    [id, amountMinor, currency],
  );
}

export async function episodeAccess(
  db: Db,
  episodeId: string,
  lock: 'read' | 'write',
  dramaId?: string,
) {
  const [row] = await query<{ dramaId: string; policy: 'paid' | 'free' }>(
    `SELECT drama_id AS "dramaId",access_policy AS policy FROM episodes
     WHERE id=$1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR drama_id=$2)
     ${lock === 'write' ? 'FOR NO KEY UPDATE' : 'FOR KEY SHARE'}`,
    [episodeId, dramaId ?? null],
    db,
  );
  return row;
}

export async function episodeDramaId(db: Db, episodeId: string) {
  const [episode] = await query<{ dramaId: string }>(
    'SELECT drama_id AS "dramaId" FROM episodes WHERE id=$1 AND deleted_at IS NULL',
    [episodeId],
    db,
  );
  return episode?.dramaId;
}

export async function updateEpisodeAccess(
  db: Db,
  id: string,
  policy: 'paid' | 'free',
) {
  const [row] = await query<{ dramaId: string }>(
    'UPDATE episodes SET access_policy=$2,row_version=row_version+1,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING drama_id AS "dramaId"',
    [id, policy],
    db,
  );
  return row;
}

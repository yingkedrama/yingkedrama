import { maxDramaEpisodes } from '@shortvideo/contracts';
import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  Product,
  ProductQuote,
  ProductQuoteInput,
  ProductQuoteStatus,
} from '@shortvideo/contracts';

const columns = `q.id,q.drama_id AS "dramaId",d.title AS "dramaTitle",q.episode_id AS "episodeId",
  e.episode_no AS "episodeNo",COALESCE(u.display_name,'故事收藏家') AS "creatorName",
  q.action,q.sale_status AS "saleStatus",q.currency,q.amount_minor AS "amountMinor",q.access_policy AS "accessPolicy",
  p.status AS "currentSaleStatus",
  COALESCE((SELECT json_agg(json_build_object('currency',r.currency,'amountMinor',r.amount_minor) ORDER BY r.currency)
            FROM product_prices r WHERE r.product_id=p.id AND r.active),'[]') AS "currentPrices",
  e.access_policy AS "currentAccessPolicy",
  q.status,q.resolution_note AS "resolutionNote",q.resolved_at AS "resolvedAt",q.created_at AS "createdAt"`;
const joins = `FROM creator_product_quotes q JOIN dramas d ON d.id=q.drama_id
  JOIN users u ON u.id=q.creator_user_id LEFT JOIN episodes e ON e.id=q.episode_id
  LEFT JOIN commerce_products p ON p.drama_id=q.drama_id AND p.kind=CASE WHEN q.episode_id IS NULL THEN 'drama' ELSE 'episode' END
       AND p.episode_id IS NOT DISTINCT FROM q.episode_id`;

export async function quotes(
  cursor: string | undefined,
  filter:
    | { creatorId: string; dramaId: string }
    | { status: ProductQuoteStatus | 'all' },
  db?: Db,
) {
  const byCreator = 'creatorId' in filter;
  const scope = byCreator
    ? 'q.creator_user_id=$2 AND q.drama_id=$3'
    : "($2='all' OR q.status=$2)";
  const rows = await query<ProductQuote>(
    `SELECT ${columns} ${joins} WHERE ${scope}
     AND ($1::uuid IS NULL OR (q.created_at,q.id) < (SELECT q.created_at,q.id FROM creator_product_quotes q WHERE q.id=$1${byCreator ? ' AND ' + scope : ''}))
     ORDER BY q.created_at DESC,q.id DESC LIMIT 21`,
    byCreator
      ? [cursor ?? null, filter.creatorId, filter.dramaId]
      : [cursor ?? null, filter.status],
    db,
  );
  const items = rows.slice(0, 20);
  return {
    items,
    nextCursor: rows.length > 20 ? (items.at(-1)?.id ?? null) : null,
  };
}

export type QuoteRecord = Pick<
  ProductQuote,
  | 'id'
  | 'dramaId'
  | 'episodeId'
  | 'action'
  | 'saleStatus'
  | 'currency'
  | 'amountMinor'
  | 'accessPolicy'
  | 'status'
  | 'resolutionNote'
> & {
  creatorId: string;
  baseProductId: string | null;
  baseProductVersion: string | null;
  baseAccessPolicy: ProductQuote['accessPolicy'];
};

export async function quote(
  id: string,
  db?: Db,
  owner?: { creatorId: string; dramaId: string },
) {
  const [row] = await query<QuoteRecord>(
    `SELECT id,drama_id AS "dramaId",episode_id AS "episodeId",creator_user_id AS "creatorId",
      action,sale_status AS "saleStatus",currency,amount_minor AS "amountMinor",access_policy AS "accessPolicy",
      base_product_id AS "baseProductId",base_product_version::text AS "baseProductVersion",
      base_access_policy AS "baseAccessPolicy",status,resolution_note AS "resolutionNote"
     FROM creator_product_quotes WHERE id=$1${owner ? ' AND creator_user_id=$2 AND drama_id=$3' : ''}${db ? ' FOR UPDATE' : ''}`,
    owner ? [id, owner.creatorId, owner.dramaId] : [id],
    db,
  );
  return row;
}

export async function episodePolicies(db: Db, dramaId: string) {
  const rows = await query<{ id: string; policy: 'paid' | 'free' }>(
    'SELECT id,access_policy AS policy FROM episodes WHERE drama_id=$1 ORDER BY episode_no LIMIT $2',
    [dramaId, maxDramaEpisodes],
    db,
  );
  return Object.fromEntries(rows.map(({ id, policy }) => [id, policy]));
}

export async function episodeAccess(
  db: Db,
  dramaId: string,
  episodeId: string,
  lock: 'read' | 'write',
) {
  const [row] = await query<{ policy: 'paid' | 'free' }>(
    `SELECT access_policy AS policy FROM episodes WHERE id=$1 AND drama_id=$2${lock === 'write' ? ' FOR NO KEY UPDATE' : ' FOR KEY SHARE'}`,
    [episodeId, dramaId],
    db,
  );
  return row;
}

export async function insertQuote(
  db: Db,
  creatorId: string,
  dramaId: string,
  input: ProductQuoteInput,
  product: Pick<Product, 'id' | 'rowVersion'> | undefined,
  previousPolicy: ProductQuote['accessPolicy'],
) {
  const [row] = await query<{ id: string }>(
    `INSERT INTO creator_product_quotes(
       creator_user_id,drama_id,episode_id,action,sale_status,currency,amount_minor,
       access_policy,base_product_id,base_product_version,base_access_policy)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
    [
      creatorId,
      dramaId,
      input.episodeId,
      input.action,
      input.saleStatus,
      input.action === 'price' ? input.currency : null,
      input.action === 'price' ? input.amountMinor : null,
      input.action === 'price' ? (input.accessPolicy ?? null) : null,
      product?.id ?? null,
      product?.rowVersion ?? null,
      previousPolicy,
    ],
    db,
  );
  return row;
}

export async function resolveQuote(
  db: Db,
  id: string,
  status: Exclude<ProductQuoteStatus, 'pending'>,
  reason: string | null,
) {
  await db.query(
    'UPDATE creator_product_quotes SET status=$2,resolution_note=$3,resolved_at=now() WHERE id=$1',
    [id, status, reason],
  );
}

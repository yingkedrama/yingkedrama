import { maxDramaEpisodes } from '@shortvideo/contracts';
import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type {
  Product,
  ProductQuote,
  ProductQuoteInput,
  ProductQuoteStatus,
  DramaPricingInput,
} from '@shortvideo/contracts';

const proposal = `CASE WHEN q.action='schedule' THEN json_build_object(
  'paidFromEpisode',q.paid_from_episode,'currency',q.currency,
  'episodeAmountMinor',q.amount_minor,'dramaAmountMinor',q.drama_amount_minor) END`;
const columns = `q.id,q.drama_id AS "dramaId",d.title AS "dramaTitle",q.episode_id AS "episodeId",
  e.episode_no AS "episodeNo",COALESCE(u.display_name,'故事收藏家') AS "creatorName",
  q.action,q.sale_status AS "saleStatus",q.currency,q.amount_minor AS "amountMinor",q.access_policy AS "accessPolicy",
  p.status AS "currentSaleStatus",
  COALESCE((SELECT json_agg(json_build_object('currency',r.currency,'amountMinor',r.amount_minor) ORDER BY r.currency)
            FROM product_prices r WHERE r.product_id=p.id AND r.active),'[]') AS "currentPrices",
  e.access_policy AS "currentAccessPolicy",
  ${proposal} AS pricing,
  CASE WHEN dp.drama_id IS NOT NULL THEN json_build_object(
    'paidFromEpisode',dp.paid_from_episode,'currency',dp.currency,
    'episodeAmountMinor',dp.episode_amount_minor,'dramaAmountMinor',dp.drama_amount_minor,
    'rowVersion',dp.row_version::text) END AS "currentPricing",
  CASE WHEN t.state='pending' THEN json_build_object(
    'ready', progress.ready, 'total', progress.total) END AS "mediaPreparation",
  CASE WHEN q.status='pending' THEN t.failure_note END AS "mediaFailure",
  q.status,q.resolution_note AS "resolutionNote",q.resolved_at AS "resolvedAt",q.created_at AS "createdAt"`;
const joins = `FROM creator_product_quotes q JOIN dramas d ON d.id=q.drama_id
  JOIN users u ON u.id=q.creator_user_id LEFT JOIN episodes e ON e.id=q.episode_id
  LEFT JOIN commerce_products p ON p.drama_id=q.drama_id AND p.kind=CASE WHEN q.episode_id IS NULL THEN 'drama' ELSE 'episode' END
       AND p.episode_id IS NOT DISTINCT FROM q.episode_id
  LEFT JOIN drama_pricing dp ON dp.drama_id=q.drama_id
  LEFT JOIN LATERAL (
    SELECT id,state,failure_note FROM paid_media_transitions
    WHERE quote_id=q.id ORDER BY created_at DESC,id DESC LIMIT 1
  ) t ON q.status='pending'
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS total,count(*) FILTER (WHERE j.status='succeeded')::int AS ready
    FROM paid_media_transition_episodes a JOIN transcode_jobs j ON j.media_version_id=a.new_version
    WHERE a.transition_id=t.id AND t.state='pending'
  ) progress ON true`;

export async function preparingQuote(db: Db, id: string) {
  return Boolean(
    (
      await query(
        "SELECT 1 FROM paid_media_transitions WHERE quote_id=$1 AND state='pending' LIMIT 1",
        [id],
        db,
      )
    ).length,
  );
}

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
  | 'pricing'
> & {
  creatorId: string;
  baseProductId: string | null;
  baseProductVersion: string | null;
  baseAccessPolicy: ProductQuote['accessPolicy'];
  basePricingVersion: string | null;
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
      base_access_policy AS "baseAccessPolicy",status,resolution_note AS "resolutionNote",
      ${proposal} AS pricing,base_pricing_version::text AS "basePricingVersion"
     FROM creator_product_quotes q WHERE id=$1${owner ? ' AND creator_user_id=$2 AND drama_id=$3' : ''}${db ? ' FOR UPDATE' : ''}`,
    owner ? [id, owner.creatorId, owner.dramaId] : [id],
    db,
  );
  return row;
}

export async function episodePolicies(db: Db, dramaId: string) {
  const rows = await query<{ id: string; policy: 'paid' | 'free' }>(
    'SELECT id,access_policy AS policy FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL ORDER BY episode_no LIMIT $2',
    [dramaId, maxDramaEpisodes],
    db,
  );
  return Object.fromEntries(rows.map(({ id, policy }) => [id, policy]));
}

export async function insertQuote(
  db: Db,
  creatorId: string,
  dramaId: string,
  input: Exclude<ProductQuoteInput, { action: 'schedule' }>,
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

export async function insertScheduleQuote(
  db: Db,
  creatorId: string,
  dramaId: string,
  pricing: DramaPricingInput,
  baseVersion: string | null,
) {
  const [row] = await query<{ id: string }>(
    `INSERT INTO creator_product_quotes(
       creator_user_id,drama_id,action,sale_status,currency,amount_minor,paid_from_episode,drama_amount_minor,base_pricing_version)
     VALUES($1,$2,'schedule',$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [
      creatorId,
      dramaId,
      pricing.paidFromEpisode === null ? 'disabled' : 'active',
      pricing.currency,
      pricing.episodeAmountMinor,
      pricing.paidFromEpisode,
      pricing.dramaAmountMinor,
      baseVersion,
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

import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { DramaPricing, DramaPricingInput } from '@shortvideo/contracts';

const columns = `paid_from_episode AS "paidFromEpisode",currency,
  episode_amount_minor AS "episodeAmountMinor",drama_amount_minor AS "dramaAmountMinor",
  row_version::text AS "rowVersion"`;

export async function dramaPricing(dramaId: string, db?: Db) {
  const [pricing] = await query<DramaPricing>(
    `SELECT ${columns} FROM drama_pricing WHERE drama_id=$1`,
    [dramaId],
    db,
  );
  return pricing ?? null;
}

export async function saveDramaPricing(
  db: Db,
  dramaId: string,
  input: DramaPricingInput,
) {
  await db.query(
    `INSERT INTO drama_pricing(drama_id,paid_from_episode,currency,episode_amount_minor,drama_amount_minor)
     VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(drama_id) DO UPDATE SET paid_from_episode=EXCLUDED.paid_from_episode,
       currency=EXCLUDED.currency,episode_amount_minor=EXCLUDED.episode_amount_minor,
       drama_amount_minor=EXCLUDED.drama_amount_minor,row_version=drama_pricing.row_version+1`,
    [
      dramaId,
      input.paidFromEpisode,
      input.currency,
      input.episodeAmountMinor,
      input.dramaAmountMinor,
    ],
  );
}

// Callers hold the episode-list lock. Product IDs survive changes to scope or price.
export async function syncDramaPricing(db: Db, dramaId: string) {
  const pricing = await dramaPricing(dramaId, db);
  if (!pricing) return false;
  const updated = await db.query(
    `UPDATE episodes e
     SET access_policy=desired.policy,row_version=e.row_version+1,updated_at=now()
     FROM (SELECT id,CASE WHEN episode_no >= $2 THEN 'paid' ELSE 'free' END AS policy
           FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL) desired
     WHERE e.id=desired.id AND e.access_policy<>desired.policy`,
    [dramaId, pricing.paidFromEpisode],
  );
  if (pricing.paidFromEpisode !== null) {
    await db.query(
      `INSERT INTO commerce_products(kind,drama_id,episode_id,status)
       SELECT 'drama',$1::uuid,NULL::uuid,'active'
       UNION ALL
       SELECT 'episode',$1::uuid,e.id,'active' FROM episodes e
       WHERE e.drama_id=$1 AND e.deleted_at IS NULL AND e.episode_no >= $2
       ON CONFLICT DO NOTHING`,
      [dramaId, pricing.paidFromEpisode],
    );
  }

  const targets = `SELECT p.id,CASE
      WHEN $2::int IS NULL THEN NULL
      WHEN p.kind='drama' THEN $5::int
      WHEN e.deleted_at IS NULL AND e.episode_no >= $2 THEN $4::int
    END AS amount,$3::char(3) AS currency
    FROM commerce_products p LEFT JOIN episodes e ON e.id=p.episode_id
    WHERE p.drama_id=$1`;
  const params = [
    dramaId,
    pricing.paidFromEpisode,
    pricing.currency,
    pricing.episodeAmountMinor,
    pricing.dramaAmountMinor,
  ];
  await db.query(
    `WITH desired AS (${targets})
     UPDATE commerce_products p
     SET status=CASE WHEN d.amount IS NULL THEN 'disabled' ELSE 'active' END,
         row_version=p.row_version+1
     FROM desired d WHERE p.id=d.id AND (
       (p.status='active') <> (d.amount IS NOT NULL)
       OR (d.amount IS NOT NULL AND (
         NOT EXISTS (SELECT 1 FROM product_prices r WHERE r.product_id=p.id AND r.active AND (r.currency,r.amount_minor)=(d.currency,d.amount))
         OR EXISTS (SELECT 1 FROM product_prices r WHERE r.product_id=p.id AND r.active AND r.currency<>d.currency)
       ))
     )`,
    params,
  );
  await db.query(
    `WITH desired AS (${targets})
     UPDATE product_prices r SET active=false FROM desired d
     WHERE r.product_id=d.id AND r.active AND d.amount IS NOT NULL
       AND (r.currency,r.amount_minor)<>(d.currency,d.amount)`,
    params,
  );
  await db.query(
    `WITH desired AS (${targets})
     INSERT INTO product_prices(product_id,currency,amount_minor)
     SELECT d.id,d.currency,d.amount FROM desired d WHERE d.amount IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM product_prices r WHERE r.product_id=d.id AND r.currency=d.currency AND r.active)
     ON CONFLICT (product_id,currency) WHERE active DO NOTHING`,
    params,
  );
  return Boolean(updated.rowCount);
}

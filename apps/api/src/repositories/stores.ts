import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { StoreProvider, StoreSku } from '@shortvideo/contracts';
export interface StoreConfig {
  id: string;
  provider: StoreProvider;
  app_identifier: string;
  environment: 'test' | 'live';
  public_config: { fields: Record<string, string>; publicBaseUrl: string };
  encrypted_credentials: unknown;
  enabled?: boolean;
  row_version?: string;
}
export const currentStore = async (provider: StoreProvider, db?: Db) =>
  (
    await query<StoreConfig>(
      `SELECT v.*,s.enabled,s.row_version::text FROM store_settings s JOIN store_config_versions v ON v.id=s.configuration_id WHERE s.provider=$1`,
      [provider],
      db,
    )
  )[0];
export const storeVersion = async (id: string, db?: Db) =>
  (
    await query<StoreConfig>(
      'SELECT * FROM store_config_versions WHERE id=$1',
      [id],
      db,
    )
  )[0];
export const storeSkus = (provider: StoreProvider, app: string, db?: Db) =>
  query<StoreSku>(
    `SELECT s.id,s.provider,s.app_identifier AS "appIdentifier",s.product_id AS "productId",s.sku,s.enabled,s.row_version::text AS "rowVersion",d.title||CASE WHEN p.kind='drama' THEN ' · 整剧' ELSE ' · 第 '||e.episode_no||' 集' END AS title
  FROM store_skus s JOIN commerce_products p ON p.id=s.product_id JOIN dramas d ON d.id=p.drama_id LEFT JOIN episodes e ON e.id=p.episode_id
  WHERE s.provider=$1 AND s.app_identifier=$2 ORDER BY s.id DESC LIMIT 100`,
    [provider, app],
    db,
  );

import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
export interface ZpayConfigRecord {
  pid: string;
  encrypted_key: unknown;
  current_merchant: boolean;
  public_base_url: string;
  alipay_enabled: boolean;
  wechat_enabled: boolean;
  alipay_cid: string;
  wechat_cid: string;
  row_version: string;
}
export async function zpayConfig(merchantId?: string, db?: Db) {
  const [row] = await query<ZpayConfigRecord>(
    `SELECT a.pid,a.encrypted_key,(a.pid=s.pid) AS current_merchant,s.public_base_url,s.alipay_enabled,s.wechat_enabled,s.alipay_cid,s.wechat_cid,s.row_version::text
     FROM zpay_settings s JOIN zpay_accounts a ON a.pid=COALESCE($1,s.pid) WHERE s.singleton`,
    [merchantId ?? null],
    db,
  );
  return row;
}

export interface ChannelConfigRecord {
  id: string;
  provider: import('@shortvideo/contracts').PaymentChannelName;
  merchant_id: string;
  environment: 'test' | 'live';
  public_config: import('@shortvideo/contracts').PaymentChannelInput;
  encrypted_credentials: unknown;
  enabled: boolean;
  row_version: string;
}
export async function channelConfigs(db?: Db) {
  return query<ChannelConfigRecord>(
    `SELECT v.*,s.enabled,s.row_version::text FROM payment_channel_settings s JOIN payment_config_versions v ON v.id=s.configuration_id ORDER BY s.provider`,
    [],
    db,
  );
}
export async function channelConfigVersion(id: string) {
  return (
    await query<ChannelConfigRecord>(
      `SELECT v.*,false AS enabled,'0' AS row_version FROM payment_config_versions v WHERE id=$1`,
      [id],
    )
  )[0];
}

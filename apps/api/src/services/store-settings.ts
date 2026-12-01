import { createPrivateKey, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import { storeFields } from '@shortvideo/contracts';
import type {
  Actor,
  StoreProvider,
  StoreSettings,
  StoreSettingsInput,
} from '@shortvideo/contracts';
import { currentStore, storeSkus } from '../repositories/stores';
import type { StoreConfig } from '../repositories/stores';
import { encryptPaymentKey, decryptPaymentKey } from './payment-settings';
import { audit } from '../repositories/auth';
import { ApiError, requireRow } from '../errors';
export function storeCredentials(row: StoreConfig) {
  return z
    .record(z.string(), z.string())
    .parse(
      JSON.parse(
        decryptPaymentKey('store-config:' + row.id, row.encrypted_credentials),
      ),
    );
}
export function storeFieldsComplete(
  provider: StoreProvider,
  fields: Record<string, string>,
  secret: Record<string, string>,
  environment: 'test' | 'live',
) {
  return storeFields[provider].every(
    (f) =>
      (f.key === 'privateKey' ? secret[f.key] : fields[f.key]) ||
      (f.key === 'appAppleId' && environment === 'test'),
  );
}
export function storeSalesEnabled(provider: StoreProvider) {
  return (
    process.env.PAYMENTS_ENABLED === 'true' &&
    process.env.STORE_MAINTENANCE_READY === 'true' &&
    process.env.PAYMENT_DISTRIBUTION === provider
  );
}
export async function readStoreSettings(
  provider: StoreProvider,
): Promise<StoreSettings> {
  const row = await currentStore(provider);
  let encryptionReady = false;
  try {
    encryptPaymentKey('store-config:readiness', '');
    encryptionReady = true;
  } catch {
    /* Missing master key is a configuration state. */
  }
  const secrets = row && encryptionReady ? storeCredentials(row) : {};
  const fields =
    row?.public_config.fields ??
    (provider === 'app_store'
      ? { bundleId: 'com.yingke.drama' }
      : { packageName: 'com.yingke.drama' });
  const base =
    row?.public_config.publicBaseUrl ??
    process.env.PAYMENT_PUBLIC_BASE_URL ??
    '';
  return {
    provider,
    rowVersion: row?.row_version ?? '0',
    enabled: row?.enabled ?? false,
    environment: row?.environment ?? 'test',
    publicBaseUrl: base,
    fields,
    configured:
      !!row && storeFieldsComplete(provider, fields, secrets, row.environment),
    configuredSecrets: Object.keys(secrets),
    configurationId: row?.id ?? null,
    webhookUrl:
      row && base ? base + '/payments/store/' + provider + '/' + row.id : '',
    encryptionReady,
    paymentsEnabled: process.env.PAYMENTS_ENABLED === 'true',
    maintenanceReady: process.env.STORE_MAINTENANCE_READY === 'true',
  };
}
export async function saveStoreSettings(
  actor: Actor,
  requestId: string,
  provider: StoreProvider,
  input: StoreSettingsInput,
) {
  const allowed = new Set<string>(storeFields[provider].map((f) => f.key));
  if (Object.keys(input.fields).some((key) => !allowed.has(key)))
    throw new ApiError(400, 'INVALID_FIELD', '包含未知商店配置字段');
  const fields = Object.fromEntries(
    Object.entries(input.fields)
      .filter(([key]) => key !== 'privateKey')
      .map(([key, value]) => [key, value.trim()]),
  );
  const app =
    fields[provider === 'app_store' ? 'bundleId' : 'packageName'] ?? '';
  if (
    !/^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/.test(app) ||
    app.length > 200
  )
    throw new ApiError(400, 'STORE_APP_REQUIRED', '请填写正确的应用包标识');
  if (provider === 'app_store') {
    if (fields.issuerId && !z.uuid().safeParse(fields.issuerId).success)
      throw new ApiError(400, 'STORE_CONFIG_INVALID', 'Issuer ID 格式错误');
    if (fields.keyId && !/^[A-Z0-9]{10}$/.test(fields.keyId))
      throw new ApiError(
        400,
        'STORE_CONFIG_INVALID',
        'Key ID 应为 10 位字母数字',
      );
    if (fields.appAppleId && !/^[1-9]\d{0,14}$/.test(fields.appAppleId))
      throw new ApiError(400, 'STORE_CONFIG_INVALID', '应用数字 ID 格式错误');
  } else
    for (const key of ['serviceAccountEmail', 'pushServiceAccountEmail'])
      if (
        fields[key] &&
        (!z.email().safeParse(fields[key]).success ||
          !fields[key]?.endsWith('.gserviceaccount.com'))
      )
        throw new ApiError(
          400,
          'STORE_CONFIG_INVALID',
          '请填写 Google 服务账号邮箱',
        );
  if (input.fields.privateKey) {
    try {
      const key = createPrivateKey(input.fields.privateKey);
      if (
        provider === 'app_store'
          ? key.asymmetricKeyType !== 'ec' ||
            key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
          : key.asymmetricKeyType !== 'rsa' ||
            (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
      )
        throw new Error();
    } catch {
      throw new ApiError(
        400,
        'STORE_KEY_INVALID',
        provider === 'app_store'
          ? '请填写 P-256 内购私钥'
          : '请填写 RSA 2048 位以上的服务账号私钥',
      );
    }
  }
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      'store-settings:' + provider,
    ]);
    const old = await currentStore(provider, db);
    if ((old?.row_version ?? '0') !== input.rowVersion)
      throw new ApiError(409, 'VERSION_CONFLICT', '配置已更新，请重新加载');
    const identity =
      provider === 'app_store'
        ? ['bundleId', 'issuerId', 'keyId']
        : ['packageName', 'serviceAccountEmail'];
    const changed =
      old &&
      identity.some(
        (k) => (old.public_config.fields[k] ?? '') !== (fields[k] ?? ''),
      );
    const secrets = input.fields.privateKey
      ? { privateKey: input.fields.privateKey.trim() }
      : old && !changed
        ? storeCredentials(old)
        : {};
    if (
      input.enabled &&
      (!storeFieldsComplete(provider, fields, secrets, input.environment) ||
        !input.publicBaseUrl)
    )
      throw new ApiError(
        400,
        'STORE_CONFIG_INCOMPLETE',
        '启用前请完成应用、凭证和通知域名配置',
      );
    const id = randomUUID(),
      encrypted = encryptPaymentKey(
        'store-config:' + id,
        JSON.stringify(secrets),
      );
    await db.query(
      'INSERT INTO store_config_versions(id,provider,app_identifier,environment,public_config,encrypted_credentials) VALUES($1,$2,$3,$4,$5,$6)',
      [
        id,
        provider,
        app,
        input.environment,
        JSON.stringify({ fields, publicBaseUrl: input.publicBaseUrl }),
        JSON.stringify(encrypted),
      ],
    );
    await db.query(
      `INSERT INTO store_settings(provider,configuration_id,enabled) VALUES($1,$2,$3) ON CONFLICT(provider) DO UPDATE SET configuration_id=$2,enabled=$3,row_version=store_settings.row_version+1`,
      [provider, id, input.enabled],
    );
    await audit(
      db,
      actor,
      requestId,
      'store.settings',
      'store_configuration',
      id,
      {
        provider,
        enabled: input.enabled,
        environment: input.environment,
        keyChanged: !!input.fields.privateKey,
      },
    );
  });
  return readStoreSettings(provider);
}
export async function saveStoreSku(
  actor: Actor,
  requestId: string,
  provider: StoreProvider,
  input: {
    productId: string;
    sku: string;
    enabled: boolean;
    rowVersion: string;
  },
) {
  const config = requireRow(
    await currentStore(provider),
    '请先保存商店应用配置',
  );
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      'store-sku:' +
        provider +
        ':' +
        config.app_identifier +
        ':' +
        input.productId,
    ]);
    const product = requireRow(
      (
        await query(
          'SELECT id FROM commerce_products WHERE id=$1 FOR SHARE',
          [input.productId],
          db,
        )
      )[0],
    );
    void product;
    const [old] = await query<{ id: string; row_version: string; sku: string }>(
      'SELECT id,row_version::text,sku FROM store_skus WHERE provider=$1 AND app_identifier=$2 AND product_id=$3 FOR UPDATE',
      [provider, config.app_identifier, input.productId],
      db,
    );
    if ((old?.row_version ?? '0') !== input.rowVersion)
      throw new ApiError(409, 'VERSION_CONFLICT', '商品映射已更新');
    if (old && old.sku !== input.sku)
      throw new ApiError(
        409,
        'STORE_SKU_IMMUTABLE',
        '已绑定的商店商品 ID 不能替换或挪给其他内容',
      );
    const row = await query<{ id: string }>(
      `INSERT INTO store_skus(provider,app_identifier,product_id,sku,enabled) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider,app_identifier,product_id) DO UPDATE SET enabled=$5,row_version=store_skus.row_version+1 RETURNING id`,
      [
        provider,
        config.app_identifier,
        input.productId,
        input.sku,
        input.enabled,
      ],
      db,
    );
    await audit(
      db,
      actor,
      requestId,
      'store.sku',
      'store_sku',
      requireRow(row[0]).id,
      { provider, productId: input.productId, enabled: input.enabled },
    );
  });
  return storeSkus(provider, config.app_identifier);
}

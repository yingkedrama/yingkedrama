import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { transaction } from '@shortvideo/database';
import {
  paymentChannelNames,
  paymentConfigFields,
} from '@shortvideo/contracts';
import type {
  Actor,
  PaymentChannelName,
  PaymentChannelInput,
  PaymentChannelSettings,
  PaymentSettingsOverview,
} from '@shortvideo/contracts';
import { createGateways } from '../adapters/payments';
import { channelConfigs } from '../repositories/payment-settings';
import type { ChannelConfigRecord } from '../repositories/payment-settings';
import {
  encryptPaymentKey,
  decryptPaymentKey,
  readZpaySettings,
} from './payment-settings';
import { audit } from '../repositories/auth';
import { ApiError } from '../errors';

const merchantFields = {
  wechat: 'WECHAT_MCH_ID',
  alipay: 'ALIPAY_SELLER_ID',
  stripe: 'STRIPE_ACCOUNT_ID',
} as const;
export function merchantId(
  provider: PaymentChannelName,
  fields: Record<string, string>,
) {
  return fields[merchantFields[provider]] ?? '';
}
export function channelEnvironment(
  provider: PaymentChannelName,
  values: NodeJS.ProcessEnv,
): 'test' | 'live' {
  return provider === 'wechat' ||
    (provider === 'alipay'
      ? values.ALIPAY_ENV === 'live'
      : (values.STRIPE_SECRET_KEY_FILE
          ? readFileSync(values.STRIPE_SECRET_KEY_FILE, 'utf8').trim()
          : values.STRIPE_SECRET_KEY
        )?.startsWith('sk_live_'))
    ? 'live'
    : 'test';
}
function envFields(
  provider: PaymentChannelName,
  secrets: boolean,
): Record<string, string> {
  return Object.fromEntries(
    paymentConfigFields[provider]
      .filter((field) => !!field.secret === secrets)
      .flatMap((field) => {
        const file = process.env[field.key + '_FILE'];
        const value = file
          ? secrets
            ? readFileSync(file, 'utf8').trim()
            : ''
          : process.env[field.key];
        return value ? [[field.key, value]] : [];
      }),
  );
}
export function channelValues(
  provider: PaymentChannelName,
  input: PaymentChannelInput,
  secrets: Record<string, string>,
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    ...input.fields,
    ...secrets,
    PAYMENT_PUBLIC_BASE_URL: input.publicBaseUrl,
    ...(provider === 'alipay' ? { ALIPAY_ENV: input.environment } : {}),
  };
}
export function channelSecrets(
  record: ChannelConfigRecord,
): Record<string, string> {
  return z
    .record(z.string(), z.string())
    .parse(
      JSON.parse(
        decryptPaymentKey('channel:' + record.id, record.encrypted_credentials),
      ),
    );
}
function environmentSetting(
  provider: PaymentChannelName,
): PaymentChannelSettings {
  const fields = envFields(provider, false);
  const configuredSecrets = paymentConfigFields[provider]
    .filter(
      (f) => f.secret && (process.env[f.key] || process.env[f.key + '_FILE']),
    )
    .map((f) => f.key);
  const publicBaseUrl = process.env.PAYMENT_PUBLIC_BASE_URL ?? '';
  const environment = channelEnvironment(provider, process.env);
  const configured =
    !!publicBaseUrl &&
    paymentConfigFields[provider].every((f) =>
      f.secret ? configuredSecrets.includes(f.key) : !!fields[f.key],
    );
  return {
    provider,
    fields,
    configuredSecrets,
    rowVersion: '0',
    enabled: configured,
    environment,
    publicBaseUrl,
    source: 'environment',
    configured,
    configurationId: null,
    webhookUrl: publicBaseUrl
      ? publicBaseUrl + '/payments/hooks/' + provider
      : '',
    applePayEnabled: process.env.STRIPE_APPLE_PAY_ENABLED === 'true',
    googlePayEnabled: process.env.STRIPE_GOOGLE_PAY_ENABLED === 'true',
  };
}
export function channelSetting(
  record: ChannelConfigRecord,
): PaymentChannelSettings {
  const data = record.public_config;
  const configuredSecrets = z
    .array(z.string())
    .parse(Reflect.get(data, 'configuredSecrets') ?? []);
  return {
    ...data,
    provider: record.provider,
    enabled: record.enabled,
    rowVersion: record.row_version,
    configuredSecrets,
    source: 'admin',
    configurationId: record.id,
    configured:
      !!data.publicBaseUrl &&
      paymentConfigFields[record.provider].every((f) =>
        f.secret ? configuredSecrets.includes(f.key) : !!data.fields[f.key],
      ),
    webhookUrl: data.publicBaseUrl
      ? data.publicBaseUrl +
        '/payments/hooks/' +
        record.provider +
        '?config=' +
        record.id
      : '',
  };
}
export async function readPaymentChannels(): Promise<PaymentSettingsOverview> {
  const records = await channelConfigs();
  const channels = paymentChannelNames.map((provider) => {
    const record = records.find((r) => r.provider === provider);
    return record ? channelSetting(record) : environmentSetting(provider);
  });
  return {
    encryptionReady: (await readZpaySettings()).encryptionReady,
    paymentsEnabled: process.env.PAYMENTS_ENABLED === 'true',
    distribution: process.env.PAYMENT_DISTRIBUTION ?? 'unconfigured',
    distributionAllowsPayments: ['web', 'direct_android'].includes(
      process.env.PAYMENT_DISTRIBUTION ?? '',
    ),
    channels,
  };
}
function validateCredentials(
  provider: PaymentChannelName,
  input: PaymentChannelInput,
  credentials: Record<string, string>,
) {
  for (const field of paymentConfigFields[provider]) {
    const value = field.secret
      ? credentials[field.key]
      : input.fields[field.key];
    if (input.enabled && !value)
      throw new ApiError(
        400,
        'PAYMENT_FIELD_REQUIRED',
        '启用前请填写' + field.label,
      );
    if (value && !field.secret && !/^[A-Za-z0-9_.-]{1,200}$/.test(value))
      throw new ApiError(
        400,
        'PAYMENT_FIELD_INVALID',
        field.label + '格式不正确',
      );
    if (value && field.key.endsWith('PRIVATE_KEY')) {
      try {
        if (
          !value.startsWith('-----BEGIN ' + 'PRIVATE KEY-----') ||
          createPrivateKey(value).asymmetricKeyType !== 'rsa'
        )
          throw new Error();
      } catch {
        throw new ApiError(
          400,
          'PAYMENT_KEY_INVALID',
          '请填写有效的 RSA PKCS8 私钥',
        );
      }
    }
    if (value && field.key.endsWith('PUBLIC_KEY')) {
      try {
        if (createPublicKey(value).asymmetricKeyType !== 'rsa')
          throw new Error();
      } catch {
        throw new ApiError(
          400,
          'PAYMENT_KEY_INVALID',
          '请填写有效的 RSA 公钥 PEM',
        );
      }
    }
  }
  if (
    credentials.WECHAT_API_V3_KEY &&
    Buffer.byteLength(credentials.WECHAT_API_V3_KEY) !== 32
  )
    throw new ApiError(
      400,
      'PAYMENT_KEY_INVALID',
      '微信 API v3 密钥必须为 32 字节',
    );
  if (provider === 'wechat' && input.environment !== 'live')
    throw new ApiError(
      400,
      'PAYMENT_ENVIRONMENT_INVALID',
      '微信直连仅支持正式环境',
    );
  if (
    provider === 'stripe' &&
    credentials.STRIPE_SECRET_KEY &&
    (!/^sk_(live|test)_[A-Za-z0-9]+$/.test(credentials.STRIPE_SECRET_KEY) ||
      channelEnvironment(provider, credentials) !== input.environment)
  )
    throw new ApiError(
      400,
      'PAYMENT_KEY_INVALID',
      'Stripe 密钥与所选环境不一致',
    );
  if (
    credentials.STRIPE_WEBHOOK_SECRET &&
    !/^whsec_[A-Za-z0-9]+$/.test(credentials.STRIPE_WEBHOOK_SECRET)
  )
    throw new ApiError(
      400,
      'PAYMENT_KEY_INVALID',
      'Webhook 签名密钥格式不正确',
    );
  if (input.enabled && !input.publicBaseUrl)
    throw new ApiError(
      400,
      'PAYMENT_FIELD_REQUIRED',
      '启用前请填写 HTTPS 回调公网域名',
    );
  if (
    input.enabled &&
    process.env.NODE_ENV === 'production' &&
    input.environment !== 'live'
  )
    throw new ApiError(
      400,
      'PAYMENT_ENVIRONMENT_INVALID',
      '生产部署不允许启用测试支付渠道',
    );
}
export async function savePaymentChannel(
  actor: Actor,
  requestId: string,
  provider: PaymentChannelName,
  input: PaymentChannelInput,
) {
  const specs = paymentConfigFields[provider];
  if (
    Object.keys(input.fields).some((key) => !specs.some((f) => f.key === key))
  )
    throw new ApiError(400, 'INVALID_INPUT', '存在未知支付配置字段');
  const publicFields = Object.fromEntries(
    specs
      .filter((f) => !f.secret)
      .map((f) => [f.key, input.fields[f.key]?.trim() ?? '']),
  );
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      'payment-channel:' + provider,
    ]);
    const current = (await channelConfigs(db)).find(
      (r) => r.provider === provider,
    );
    if ((current?.row_version ?? '0') !== input.rowVersion)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        '支付渠道配置已变更，请重新加载',
      );
    const previous = current
      ? channelSetting(current)
      : environmentSetting(provider);
    const sameIdentity =
      input.environment === previous.environment &&
      specs
        .filter((f) => !f.secret)
        .every((f) => publicFields[f.key] === previous.fields[f.key]);
    const credentials: Record<string, string> = sameIdentity
      ? current
        ? channelSecrets(current)
        : envFields(provider, true)
      : {};
    for (const f of specs.filter((f) => f.secret))
      if (input.fields[f.key]?.trim())
        credentials[f.key] = input.fields[f.key]?.trim() ?? '';
    const config = {
      ...input,
      fields: publicFields,
      publicBaseUrl: input.publicBaseUrl
        ? new URL(input.publicBaseUrl).origin
        : '',
    };
    validateCredentials(provider, config, credentials);
    const id = randomUUID();
    // Encrypt before opening a version; even an empty draft requires a valid master key.
    const encrypted = encryptPaymentKey(
      'channel:' + id,
      JSON.stringify(credentials),
    );
    if (input.enabled)
      createGateways(channelValues(provider, config, credentials), id);
    await db.query(
      `INSERT INTO payment_config_versions(id,provider,merchant_id,environment,public_config,encrypted_credentials) VALUES($1,$2,$3,$4,$5,$6)`,
      [
        id,
        provider,
        merchantId(provider, publicFields),
        input.environment,
        JSON.stringify({
          ...config,
          configuredSecrets: Object.keys(credentials),
        }),
        JSON.stringify(encrypted),
      ],
    );
    await db.query(
      `INSERT INTO payment_channel_settings(provider,enabled,configuration_id) VALUES($1,$2,$3) ON CONFLICT(provider) DO UPDATE SET enabled=$2,configuration_id=$3,row_version=payment_channel_settings.row_version+1,updated_at=now()`,
      [provider, input.enabled, id],
    );
    await audit(
      db,
      actor,
      requestId,
      'payment.channel_settings',
      'payment_channel',
      provider,
      {
        enabled: input.enabled,
        environment: input.environment,
        configurationId: id,
        changedSecretFields: specs
          .filter((f) => f.secret && input.fields[f.key]?.trim())
          .map((f) => f.key),
      },
    );
  });
  return readPaymentChannels();
}

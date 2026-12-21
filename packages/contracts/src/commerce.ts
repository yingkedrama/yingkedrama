import { z } from 'zod';
const uuid = z.uuid();
export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const phone = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, '手机号需包含国际区号，如 +86138…');
export const password = z.string().min(12, '密码至少 12 位').max(128);
const userDisplayName = z.string().trim().min(1).max(80);
export const adminUserQuery = z.object({
  q: z.string().trim().min(1).max(254).optional(),
  cursor: uuid.optional(),
});
export const adminUserCreateInput = z.strictObject({
  email,
  displayName: userDisplayName,
});
export const adminUserStatusInput = z.strictObject({
  status: z.enum(['active', 'disabled']),
});
export interface AdminUser {
  id: string;
  displayName: string;
  email: string | null;
  emailVerified: boolean;
  status: 'active' | 'disabled' | 'closed';
  creatorEnabled: boolean;
  createdAt: string;
}
export const accountChallengePurposes = [
  'bind',
  'close',
  'replace_device',
] as const;
export const challengeInput = z.strictObject({
  kind: z.literal('email'),
  identifier: email,
  purpose: z.enum(['register', 'reset', ...accountChallengePurposes]),
});
export type EmailChallenge = z.infer<typeof challengeInput>;
export const proofInput = z
  .object({ challengeId: uuid, code: z.string().regex(/^\d{6}$/) })
  .strict();
export const registerInput = proofInput
  .extend({
    password,
    displayName: userDisplayName,
    deviceLabel: z.string().max(80).default('我的设备'),
    guestToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export const userLoginInput = z
  .object({
    email,
    password: z.string().min(1).max(128),
    deviceLabel: z.string().max(80).default('我的设备'),
    guestToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export const methods = [
  'wechat',
  'alipay',
  'stripe',
  'google_pay',
  'apple_pay',
  'zpay_wechat',
  'zpay_alipay',
] as const;
export type PaymentMethod =
  | (typeof methods)[number]
  | 'app_store'
  | 'google_play';
export const productCurrencies = [
  'CNY',
  'USD',
  'EUR',
  'GBP',
  'HKD',
  'JPY',
] as const;
export const productInput = z
  .object({
    kind: z.enum(['episode', 'drama']),
    dramaId: uuid,
    episodeId: uuid.nullable(),
    status: z.enum(['active', 'disabled']),
    rowVersion: z
      .string()
      .regex(/^[1-9]\d*$/)
      .optional(),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.enum(productCurrencies),
  })
  .strict()
  .refine(
    (v) => (v.kind === 'episode' ? !!v.episodeId : v.episodeId === null),
    '商品与分集归属不一致',
  );
export const orderInput = z
  .object({ productId: uuid, priceId: uuid, method: z.enum(methods) })
  .strict();
export const maxAvatarBytes = 3 * 1024 * 1024;
export const maxAvatarBodyBytes = maxAvatarBytes + 16 * 1024;
export interface AccountAvatar {
  avatarId: string | null;
}
export interface UserProfile extends AccountAvatar {
  id: string;
  displayName: string;
  kind: 'guest' | 'registered';
  email: string | null;
  hasPassword: boolean;
  creatorEnabled: boolean;
}
export interface UserTokens {
  verifiedDeviceId?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: UserProfile;
}
export interface Product {
  id: string;
  kind: 'episode' | 'drama';
  dramaId: string;
  episodeId: string | null;
  title: string;
  status: 'active' | 'disabled';
  rowVersion: string;
  managedPricing?: boolean;
  prices: { id: string; amountMinor: number; currency: string }[];
}
export interface PurchaseOrder {
  id: string;
  userId: string;
  productId: string;
  method: PaymentMethod;
  amountMinor: number;
  currency: string;
  status: 'pending' | 'paid' | 'expired' | 'cancelled' | 'refunded';
  createdAt: string;
  expiresAt: string;
  title: string;
}
export interface CustomerPurchaseOrder extends PurchaseOrder {
  dramaId: string;
  episodeId: string | null;
}
export interface Checkout {
  kind: 'redirect' | 'wechat_app' | 'alipay_app';
  url?: string;
  payload?: Record<string, string>;
  orderInfo?: string;
}

const httpsOrigin = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  }, '请填写 HTTPS 公网域名，不含路径、参数或账号');
export const zpaySettingsInput = z
  .object({
    rowVersion: z.string().regex(/^(0|[1-9]\d*)$/),
    // Rolling upgrade compatibility only; availability is derived by the server.
    enabled: z.boolean().optional(),
    pid: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{1,64}$/),
    key: z.string().min(1).max(256).optional(),
    publicBaseUrl: httpsOrigin,
    alipayEnabled: z.boolean().optional(),
    wechatEnabled: z.boolean().optional(),
    alipayCid: z
      .string()
      .regex(/^(\d{1,20}(,\d{1,20})*)?$/)
      .max(200),
    wechatCid: z
      .string()
      .regex(/^(\d{1,20}(,\d{1,20})*)?$/)
      .max(200),
  })
  .strict();
export type ZpaySettingsInput = z.infer<typeof zpaySettingsInput>;
export interface ZpaySettings extends Omit<ZpaySettingsInput, 'key'> {
  enabled: boolean;
  alipayEnabled: boolean;
  wechatEnabled: boolean;
  hasKey: boolean;
  encryptionReady: boolean;
}

export const paymentChannelNames = ['wechat', 'alipay', 'stripe'] as const;
export type PaymentChannelName = (typeof paymentChannelNames)[number];
export interface PaymentConfigField {
  key: string;
  label: string;
  secret?: boolean;
  multiline?: boolean;
}
export const paymentConfigFields: Record<
  PaymentChannelName,
  readonly PaymentConfigField[]
> = {
  wechat: [
    { key: 'WECHAT_MCH_ID', label: '微信商户号' },
    { key: 'WECHAT_APP_ID', label: '微信 APP ID' },
    { key: 'WECHAT_CERT_SERIAL', label: '商户证书序列号' },
    { key: 'WECHAT_PLATFORM_KEY_ID', label: '微信平台公钥 ID' },
    {
      key: 'WECHAT_PRIVATE_KEY',
      label: '商户私钥（PKCS8 PEM）',
      secret: true,
      multiline: true,
    },
    {
      key: 'WECHAT_PLATFORM_PUBLIC_KEY',
      label: '微信平台公钥（PEM）',
      secret: true,
      multiline: true,
    },
    { key: 'WECHAT_API_V3_KEY', label: 'API v3 密钥（32 字节）', secret: true },
  ],
  alipay: [
    { key: 'ALIPAY_APP_ID', label: '支付宝 APP ID' },
    { key: 'ALIPAY_SELLER_ID', label: '支付宝商家 PID / Seller ID' },
    {
      key: 'ALIPAY_PRIVATE_KEY',
      label: '应用私钥（PKCS8 PEM）',
      secret: true,
      multiline: true,
    },
    {
      key: 'ALIPAY_PUBLIC_KEY',
      label: '支付宝公钥（PEM）',
      secret: true,
      multiline: true,
    },
  ],
  stripe: [
    { key: 'STRIPE_ACCOUNT_ID', label: 'Stripe Account ID' },
    { key: 'STRIPE_SECRET_KEY', label: 'Stripe Secret Key', secret: true },
    {
      key: 'STRIPE_WEBHOOK_SECRET',
      label: 'Webhook Signing Secret',
      secret: true,
    },
  ],
};
export const paymentChannelInput = z
  .object({
    rowVersion: z.string().regex(/^(0|[1-9]\d*)$/),
    // Rolling upgrade compatibility only; availability is derived by the server.
    enabled: z.boolean().optional(),
    environment: z.enum(['test', 'live']),
    publicBaseUrl: z.union([httpsOrigin, z.literal('')]),
    fields: z.record(z.string().max(80), z.string().max(16384)),
    applePayEnabled: z.boolean().optional(),
    googlePayEnabled: z.boolean().optional(),
  })
  .strict();
export type PaymentChannelInput = z.infer<typeof paymentChannelInput>;
export interface PaymentChannelSettings
  extends Omit<PaymentChannelInput, 'fields'> {
  provider: PaymentChannelName;
  fields: Record<string, string>;
  configuredSecrets: string[];
  source: 'environment' | 'admin';
  configured: boolean;
  configurationId: string | null;
  webhookUrl: string;
}
export interface PaymentSettingsOverview {
  encryptionReady: boolean;
  paymentsEnabled: boolean;
  channels: PaymentChannelSettings[];
}

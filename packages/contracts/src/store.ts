import { z } from 'zod';
export const storeProviders = ['app_store', 'google_play'] as const;
export type StoreProvider = (typeof storeProviders)[number];
export const storeProvider = z.enum(storeProviders);
export const storeFields = {
  app_store: [
    { key: 'bundleId', label: 'Bundle ID' },
    { key: 'appAppleId', label: 'App Store 应用数字 ID' },
    { key: 'issuerId', label: 'Issuer ID' },
    { key: 'keyId', label: '内购密钥 Key ID' },
    { key: 'privateKey', label: '内购私钥（P8 / PKCS8 PEM）', secret: true },
  ],
  google_play: [
    { key: 'packageName', label: 'Android Package Name' },
    { key: 'serviceAccountEmail', label: 'Publisher 服务账号邮箱' },
    { key: 'pushServiceAccountEmail', label: 'Pub/Sub 推送身份邮箱' },
    {
      key: 'privateKey',
      label: 'Publisher 服务账号私钥（PKCS8 PEM）',
      secret: true,
    },
  ],
} as const;
export const storeSettingsInput = z
  .object({
    rowVersion: z.string().regex(/^(0|[1-9]\d*)$/),
    enabled: z.boolean(),
    environment: z.enum(['test', 'live']),
    publicBaseUrl: z.union([
      z.url().refine((s) => {
        const u = new URL(s);
        return (
          u.protocol === 'https:' &&
          u.origin === s &&
          !u.username &&
          !u.password
        );
      }),
      z.literal(''),
    ]),
    fields: z.record(z.string().max(80), z.string().max(16384)),
  })
  .strict();
export type StoreSettingsInput = z.infer<typeof storeSettingsInput>;
export interface StoreSettings extends StoreSettingsInput {
  provider: StoreProvider;
  configured: boolean;
  configuredSecrets: string[];
  configurationId: string | null;
  webhookUrl: string;
  encryptionReady: boolean;
  paymentsEnabled: boolean;
  maintenanceReady: boolean;
}
export const storeSkuInput = z
  .object({
    productId: z.uuid(),
    sku: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$/),
    enabled: z.boolean(),
    rowVersion: z.string().regex(/^(0|[1-9]\d*)$/),
  })
  .strict();
export interface StoreSku {
  id: string;
  provider: StoreProvider;
  appIdentifier: string;
  productId: string;
  sku: string;
  enabled: boolean;
  rowVersion: string;
  title: string;
}
export const storeIntentInput = z.object({ skuId: z.uuid() }).strict();
export const storeVerifyInput = z
  .object({
    provider: storeProvider,
    reference: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[\x21-\x7e]+$/),
    intentId: z.uuid().optional(),
  })
  .strict();
export interface StoreCatalog {
  provider: StoreProvider;
  accountToken: string;
  products: { skuId: string; productId: string; sku: string; title: string }[];
}

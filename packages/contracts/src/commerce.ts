import { z } from 'zod';
const uuid = z.uuid();
export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const phone = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, '手机号需包含国际区号，如 +86138…');
export const password = z.string().min(12, '密码至少 12 位').max(128);
export const challengeInput = z
  .object({
    kind: z.enum(['email', 'phone']),
    identifier: z.string().max(254),
    purpose: z.enum(['register', 'reset', 'login', 'bind', 'close']),
  })
  .strict()
  .superRefine((v, c) => {
    if (!(v.kind === 'email' ? email : phone).safeParse(v.identifier).success)
      c.addIssue({ code: 'custom', message: '邮箱或手机号格式不正确' });
  });
export const proofInput = z
  .object({ challengeId: uuid, code: z.string().regex(/^\d{6}$/) })
  .strict();
export const registerInput = proofInput
  .extend({
    password,
    displayName: z.string().trim().min(1).max(80),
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
export const phoneLoginInput = proofInput
  .extend({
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
] as const;
export type PaymentMethod = (typeof methods)[number];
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
    currency: z.enum(['CNY', 'USD', 'EUR', 'GBP', 'HKD', 'JPY']),
  })
  .strict()
  .refine(
    (v) => (v.kind === 'episode' ? !!v.episodeId : v.episodeId === null),
    '商品与分集归属不一致',
  );
export const orderInput = z
  .object({ productId: uuid, priceId: uuid, method: z.enum(methods) })
  .strict();
export interface UserProfile {
  id: string;
  displayName: string;
  kind: 'guest' | 'registered';
  email: string | null;
  phone: string | null;
  hasPassword: boolean;
}
export interface UserTokens {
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
export interface Checkout {
  kind: 'redirect' | 'wechat_app' | 'alipay_app';
  url?: string;
  payload?: Record<string, string>;
  orderInfo?: string;
}

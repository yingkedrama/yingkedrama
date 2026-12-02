import { z } from 'zod';
import { email, phone } from './commerce';

export const verificationChannel = z.enum([
  'email',
  'china-sms',
  'international-sms',
]);
export const verificationProvider = z.enum([
  'resend',
  'aliyun',
  'twilio-messaging',
  'twilio-verify',
]);

export type VerificationChannel = z.infer<typeof verificationChannel>;
export type VerificationProvider = z.infer<typeof verificationProvider>;

export const verificationProviders = {
  email: ['resend'],
  'china-sms': ['twilio-verify', 'aliyun'],
  'international-sms': ['twilio-messaging', 'twilio-verify'],
} as const satisfies Record<
  VerificationChannel,
  readonly VerificationProvider[]
>;

const accountSid = z
  .string()
  .regex(/^AC[0-9a-f]{32}$/i, '请输入有效的 Twilio Account SID');
const token = z.string().regex(/^[A-Za-z0-9_-]{8,256}$/, '密钥格式无效');

export const verificationPublicFields = {
  resend: z.strictObject({ from: email }),
  aliyun: z.strictObject({
    accessKeyId: token,
    signName: z.string().min(2).max(32),
    templateCode: z.string().regex(/^SMS_\d+$/, '请输入有效的短信模板编码'),
  }),
  'twilio-messaging': z.strictObject({
    accountSid,
    sender: z.union([
      phone,
      z.string().regex(/^MG[0-9a-f]{32}$/i),
      z.string().regex(/^(?=.*[a-z])[a-z0-9 ]{1,11}$/i),
      z.string().regex(/^\d{3,6}$/),
    ]),
  }),
  'twilio-verify': z.strictObject({
    accountSid,
    serviceSid: z
      .string()
      .regex(/^VA[0-9a-f]{32}$/i, '请输入有效的 Twilio Verify Service SID'),
  }),
} as const;

export const verificationSecret = z.string().trim().pipe(token);
const version = z.string().regex(/^(0|[1-9]\d{0,17})$/);

export const verificationSettingsInput = z.strictObject({
  rowVersion: version,
  enabled: z.boolean(),
  provider: verificationProvider,
  fields: z.record(z.string().max(32), z.string().trim().max(254)),
  secret: verificationSecret.optional(),
});
export const verificationTestInput = z.strictObject({
  rowVersion: version,
  recipient: z.string().trim().min(1).max(254),
});

export type VerificationSettingsInput = z.infer<
  typeof verificationSettingsInput
>;
export type VerificationSettingsItem = {
  channel: VerificationChannel;
  provider: VerificationProvider;
  rowVersion: string;
  enabled: boolean;
  fields: Record<string, string>;
  hasSecret: boolean;
  configured: boolean;
};
export type VerificationSettings = {
  encryptionReady: boolean;
  channels: VerificationSettingsItem[];
};

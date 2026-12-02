import nodemailer from 'nodemailer';
import { createHmac, randomUUID } from 'node:crypto';
import { verificationPublicFields } from '@shortvideo/contracts';
import type { VerificationChannel } from '@shortvideo/contracts';
import { ApiError } from '../errors';
import { findVerificationChannel } from '../repositories/verification-channels';
import type { VerificationChannelRecord } from '../repositories/verification-channels';
import { verificationCredential } from '../security/verification-secrets';

export type DeliveryReceipt = {
  channel: Exclude<VerificationChannel, 'email'>;
  rowVersion: string;
  sid: string;
};

export interface CodeDelivery {
  send(
    kind: 'email' | 'phone',
    identifier: string,
    code: string,
  ): Promise<void | DeliveryReceipt>;
  approved?(receipt: DeliveryReceipt): Promise<void>;
}

export function verificationChannelFor(
  kind: 'email' | 'phone',
  identifier: string,
): VerificationChannel {
  if (kind === 'email') return 'email';
  return identifier.startsWith('+86') ? 'china-sms' : 'international-sms';
}

const verificationBrand = '呼拉圈';
const emailSubject = verificationBrand + ' · 账号验证码';
const emailText = (code: string) =>
  '【' +
  verificationBrand +
  '】您的验证码是 ' +
  code +
  '，10 分钟内有效。请勿向他人透露。若非本人操作，请忽略。';

const unavailable = () =>
  new ApiError(
    503,
    'DELIVERY_UNAVAILABLE',
    '发信服务未接受请求，请检查渠道配置和服务商状态',
  );
const unconfigured = () =>
  new ApiError(503, 'VERIFICATION_NOT_CONFIGURED', '验证码渠道未配置或已停用');

async function post(
  url: string,
  headers: Record<string, string>,
  body: string | URLSearchParams,
  timeout = 8000,
) {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  return response;
}

function twilioHeaders(accountSid: string, token: string) {
  return {
    Authorization:
      'Basic ' + Buffer.from(accountSid + ':' + token).toString('base64'),
    'content-type': 'application/x-www-form-urlencoded',
  };
}

function verifyUrl(serviceSid: string) {
  return (
    'https://verify.twilio.com/v2/Services/' +
    encodeURIComponent(serviceSid) +
    '/Verifications'
  );
}

async function twilioMessage(
  accountSid: string,
  secret: string,
  sender: string,
  identifier: string,
  code: string,
) {
  const response = await post(
    'https://api.twilio.com/2010-04-01/Accounts/' +
      encodeURIComponent(accountSid) +
      '/Messages.json',
    twilioHeaders(accountSid, secret),
    new URLSearchParams({
      To: identifier,
      ...(/^MG[0-9a-f]{32}$/i.test(sender)
        ? { MessagingServiceSid: sender }
        : { From: sender }),
      Body:
        verificationBrand +
        '验证码 ' +
        code +
        '，10分钟内有效。请勿透露给他人。',
    }),
  );
  await response.body?.cancel().catch(() => {});
}

export async function sendUsingVerificationChannel(
  row: VerificationChannelRecord,
  identifier: string,
  code: string,
): Promise<void | DeliveryReceipt> {
  try {
    const secret = verificationCredential(row);
    switch (row.provider) {
      case 'resend': {
        const { from } = verificationPublicFields.resend.parse(row.fields);
        const response = await post(
          'https://api.resend.com/emails',
          {
            Authorization: 'Bearer ' + secret,
            'content-type': 'application/json',
          },
          JSON.stringify({
            from: verificationBrand + ' <' + from + '>',
            to: [identifier],
            subject: emailSubject,
            text: emailText(code),
          }),
        );
        await response.body?.cancel().catch(() => {});
        return;
      }
      case 'aliyun': {
        const { accessKeyId, signName, templateCode } =
          verificationPublicFields.aliyun.parse(row.fields);
        return await aliyun(
          accessKeyId,
          secret,
          signName,
          templateCode,
          identifier,
          code,
        );
      }
      case 'twilio-messaging': {
        const { accountSid, sender } = verificationPublicFields[
          'twilio-messaging'
        ].parse(row.fields);
        return await twilioMessage(
          accountSid,
          secret,
          sender,
          identifier,
          code,
        );
      }
      case 'twilio-verify': {
        if (row.channel === 'email') throw unavailable();
        const { accountSid, serviceSid } = verificationPublicFields[
          'twilio-verify'
        ].parse(row.fields);
        const response = await post(
          verifyUrl(serviceSid),
          twilioHeaders(accountSid, secret),
          new URLSearchParams({
            To: identifier,
            Channel: 'sms',
            CustomCode: code,
          }),
        );
        const report = (await response.json()) as {
          sid?: string;
          status?: string;
        };
        if (
          report.status !== 'pending' ||
          !report.sid ||
          !/^VE[0-9a-fA-F]{32}$/.test(report.sid)
        )
          throw unavailable();
        return {
          channel: row.channel,
          rowVersion: row.rowVersion,
          sid: report.sid,
        };
      }
    }
  } catch {
    // Provider errors can contain the recipient, message, or credentials.
    throw unavailable();
  }
}

export const delivery: CodeDelivery = {
  async send(kind, identifier, code) {
    const row = await findVerificationChannel(
      verificationChannelFor(kind, identifier),
    );
    if (!row) return legacyDelivery(kind, identifier, code);
    if (!row.enabled) throw unconfigured();
    return sendUsingVerificationChannel(row, identifier, code);
  },
  async approved(receipt) {
    const row = await findVerificationChannel(receipt.channel);
    if (
      !row?.enabled ||
      row.provider !== 'twilio-verify' ||
      row.rowVersion !== receipt.rowVersion
    )
      return;
    const { accountSid, serviceSid } = verificationPublicFields[
      'twilio-verify'
    ].parse(row.fields);
    const response = await post(
      verifyUrl(serviceSid) + '/' + encodeURIComponent(receipt.sid),
      twilioHeaders(accountSid, verificationCredential(row)),
      new URLSearchParams({ Status: 'approved' }),
      2000,
    );
    await response.body?.cancel().catch(() => {});
  },
};

async function legacyDelivery(
  kind: 'email' | 'phone',
  identifier: string,
  code: string,
) {
  if (kind === 'email') {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } =
      process.env;
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD || !SMTP_FROM)
      throw unconfigured();
    const port = Number(SMTP_PORT || 465);
    const transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: port !== 465,
      auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
      connectionTimeout: 5000,
      socketTimeout: 10000,
    });
    try {
      await transport.sendMail({
        from: SMTP_FROM,
        to: identifier,
        subject: emailSubject,
        text: emailText(code),
      });
    } finally {
      transport.close();
    }
    return;
  }

  const {
    ALIYUN_SMS_ACCESS_KEY_ID,
    ALIYUN_SMS_ACCESS_KEY_SECRET,
    ALIYUN_SMS_SIGN_NAME,
    ALIYUN_SMS_TEMPLATE_CODE,
    TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN,
    TWILIO_FROM,
  } = process.env;
  if (identifier.startsWith('+86') && ALIYUN_SMS_ACCESS_KEY_ID) {
    if (
      !ALIYUN_SMS_ACCESS_KEY_SECRET ||
      !ALIYUN_SMS_SIGN_NAME ||
      !ALIYUN_SMS_TEMPLATE_CODE
    )
      throw unconfigured();
    return aliyun(
      ALIYUN_SMS_ACCESS_KEY_ID,
      ALIYUN_SMS_ACCESS_KEY_SECRET,
      ALIYUN_SMS_SIGN_NAME,
      ALIYUN_SMS_TEMPLATE_CODE,
      identifier,
      code,
    );
  }
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM)
    throw unconfigured();
  return twilioMessage(
    TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN,
    TWILIO_FROM,
    identifier,
    code,
  );
}

async function aliyun(
  id: string,
  secret: string,
  sign: string,
  template: string,
  identifier: string,
  code: string,
) {
  const params: Record<string, string> = {
    Action: 'SendSms',
    Version: '2017-05-25',
    RegionId: 'cn-hangzhou',
    Format: 'JSON',
    AccessKeyId: id,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    PhoneNumbers: identifier.slice(3),
    SignName: sign,
    TemplateCode: template,
    TemplateParam: JSON.stringify({ code }),
  };
  const encode = (v: string) =>
    encodeURIComponent(v).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
    );
  const canonical = Object.keys(params)
    .sort()
    .map((k) => encode(k) + '=' + encode(params[k] ?? ''))
    .join('&');
  params.Signature = createHmac('sha1', secret + '&')
    .update('POST&%2F&' + encode(canonical))
    .digest('base64');
  const response = await post(
    'https://dysmsapi.aliyuncs.com/',
    { 'content-type': 'application/x-www-form-urlencoded' },
    new URLSearchParams(params),
  );
  const result = (await response.json()) as { Code?: string };
  if (result.Code !== 'OK') throw unavailable();
}

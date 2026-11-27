import nodemailer from 'nodemailer';
import { createHmac, randomUUID } from 'node:crypto';
import { ApiError } from '../errors';
export interface CodeDelivery {
  send(
    kind: 'email' | 'phone',
    identifier: string,
    code: string,
  ): Promise<void>;
}
export const delivery: CodeDelivery = {
  async send(kind, identifier, code) {
    if (kind === 'email') {
      const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } =
        process.env;
      if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD || !SMTP_FROM)
        throw new ApiError(503, 'EMAIL_NOT_CONFIGURED', '邮件服务尚未配置');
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
          subject: '映刻 · 账号验证码',
          text: `您的验证码是 ${code}，10 分钟内有效。请勿向他人透露。若非本人操作，请忽略。`,
        });
      } finally {
        transport.close();
      }
    } else {
      if (
        identifier.startsWith('+86') &&
        process.env.ALIYUN_SMS_ACCESS_KEY_ID
      ) {
        await aliyun(identifier, code);
        return;
      }
      const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM } =
        process.env;
      if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM)
        throw new ApiError(503, 'SMS_NOT_CONFIGURED', '短信服务尚未配置');
      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_ACCOUNT_SID)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization:
              'Basic ' +
              Buffer.from(
                TWILIO_ACCOUNT_SID + ':' + TWILIO_AUTH_TOKEN,
              ).toString('base64'),
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            To: identifier,
            From: TWILIO_FROM,
            Body: `映刻验证码 ${code}，10分钟内有效。请勿透露给他人。`,
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok)
        throw new ApiError(503, 'SMS_UNAVAILABLE', '短信发送失败，请稍后重试');
    }
  },
};

async function aliyun(identifier: string, code: string) {
  const id = process.env.ALIYUN_SMS_ACCESS_KEY_ID,
    secret = process.env.ALIYUN_SMS_ACCESS_KEY_SECRET,
    sign = process.env.ALIYUN_SMS_SIGN_NAME,
    template = process.env.ALIYUN_SMS_TEMPLATE_CODE;
  if (!id || !secret || !sign || !template)
    throw new ApiError(503, 'SMS_NOT_CONFIGURED', '短信服务尚未配置');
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
  const response = await fetch('https://dysmsapi.aliyuncs.com/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10000),
  });
  const value = (await response.json()) as { Code?: string };
  if (!response.ok || value.Code !== 'OK')
    throw new ApiError(503, 'SMS_UNAVAILABLE', '短信发送失败，请稍后重试');
}

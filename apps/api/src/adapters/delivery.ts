import { brand } from '../brand';
import nodemailer from 'nodemailer';
import { verificationPublicFields } from '@shortvideo/contracts';
import { ApiError } from '../errors';
import { findVerificationChannel } from '../repositories/verification-channels';
import type { VerificationChannelRecord } from '../repositories/verification-channels';
import { verificationCredential } from '../security/verification-secrets';

export interface CodeDelivery {
  send(kind: 'email', identifier: string, code: string): Promise<void>;
}

const subject = brand.name + ' · 账号验证码';
const emailText = (code: string) =>
  '【' +
  brand.name +
  '】您的验证码是 ' +
  code +
  '，10 分钟内有效。请勿向他人透露。若非本人操作，请忽略。';

const unavailable = () =>
  new ApiError(503, 'DELIVERY_UNAVAILABLE', '邮件投递失败，请检查渠道配置');
const unconfigured = () =>
  new ApiError(
    503,
    'VERIFICATION_NOT_CONFIGURED',
    '邮箱验证码渠道未配置或已停用',
  );

export async function sendUsingVerificationChannel(
  row: VerificationChannelRecord,
  identifier: string,
  code: string,
) {
  if (row.channel !== 'email' || row.provider !== 'resend')
    throw unconfigured();
  try {
    const { from } = verificationPublicFields.resend.parse(row.fields);
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + verificationCredential(row),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: brand.name + ' <' + from + '>',
        to: [identifier],
        subject,
        text: emailText(code),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw unavailable();
  } catch {
    throw unavailable();
  }
}

export const delivery: CodeDelivery = {
  async send(_kind, identifier, code) {
    const row = await findVerificationChannel('email');
    if (row) {
      if (!row.enabled) throw unconfigured();
      return sendUsingVerificationChannel(row, identifier, code);
    }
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
        subject,
        text: emailText(code),
      });
    } catch {
      throw unavailable();
    } finally {
      transport.close();
    }
  },
};

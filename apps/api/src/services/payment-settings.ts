import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import type {
  Actor,
  ZpaySettings,
  ZpaySettingsInput,
} from '@shortvideo/contracts';
import { audit } from '../repositories/auth';
import { zpayConfig } from '../repositories/payment-settings';
import { ApiError } from '../errors';

const encryptionKey = () => {
  const value = (
    process.env.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE
      ? readFileSync(process.env.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE, 'utf8')
      : process.env.PAYMENT_CONFIG_ENCRYPTION_KEY
  )?.trim();
  if (!value || !/^[a-fA-F0-9]{64}$/.test(value))
    throw new ApiError(
      503,
      'PAYMENT_CONFIG_KEY_REQUIRED',
      '请先配置支付配置加密密钥',
    );
  return Buffer.from(value, 'hex');
};
export function encryptPaymentKey(pid: string, value: string): unknown {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from('zpay:' + pid));
  const ciphertext = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}
export function decryptPaymentKey(pid: string, value: unknown): string {
  const data = z
    .object({ iv: z.string(), tag: z.string(), ciphertext: z.string() })
    .parse(value);
  const cipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey(),
    Buffer.from(data.iv, 'base64'),
  );
  cipher.setAAD(Buffer.from('zpay:' + pid));
  cipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  return Buffer.concat([
    cipher.update(Buffer.from(data.ciphertext, 'base64')),
    cipher.final(),
  ]).toString('utf8');
}
export async function readZpaySettings(): Promise<ZpaySettings> {
  const row = await zpayConfig();
  let encryptionReady = false;
  try {
    encryptionKey();
    encryptionReady = true;
  } catch {
    /* Configure before enabling. */
  }
  return {
    rowVersion: row?.row_version ?? '0',
    enabled: encryptionReady && !!(row?.alipay_enabled || row?.wechat_enabled),
    pid: row?.pid ?? '',
    hasKey: !!row,
    encryptionReady,
    publicBaseUrl:
      row?.public_base_url ?? process.env.PAYMENT_PUBLIC_BASE_URL ?? '',
    alipayEnabled: row?.alipay_enabled ?? false,
    wechatEnabled: row?.wechat_enabled ?? false,
    alipayCid: row?.alipay_cid ?? '',
    wechatCid: row?.wechat_cid ?? '',
  };
}
export async function saveZpaySettings(
  actor: Actor,
  requestId: string,
  input: ZpaySettingsInput,
) {
  // Validate the master key even when keeping the existing merchant secret.
  encryptionKey();
  await transaction(async (db) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('zpay:settings',0))",
    );
    const current = await zpayConfig(undefined, db);
    if ((current?.row_version ?? '0') !== input.rowVersion)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        '支付配置已更新，请刷新后重试',
      );
    const [account] = await query(
      'SELECT pid FROM zpay_accounts WHERE pid=$1',
      [input.pid],
      db,
    );
    if (!account && !input.key)
      throw new ApiError(400, 'PAYMENT_KEY_REQUIRED', '新商户必须填写商户密钥');
    const sameMerchant = current?.pid === input.pid;
    const alipayEnabled =
      input.alipayEnabled ?? (sameMerchant && current.alipay_enabled);
    const wechatEnabled =
      input.wechatEnabled ?? (sameMerchant && current.wechat_enabled);
    if (input.key)
      await db.query(
        `INSERT INTO zpay_accounts(pid,encrypted_key) VALUES($1,$2) ON CONFLICT(pid) DO UPDATE SET encrypted_key=$2,updated_at=now()`,
        [input.pid, JSON.stringify(encryptPaymentKey(input.pid, input.key))],
      );
    await db.query(
      `INSERT INTO zpay_settings(singleton,pid,enabled,public_base_url,alipay_enabled,wechat_enabled,alipay_cid,wechat_cid)
      VALUES(true,$1,$2,$3,$4,$5,$6,$7) ON CONFLICT(singleton) DO UPDATE SET pid=$1,enabled=$2,public_base_url=$3,alipay_enabled=$4,wechat_enabled=$5,alipay_cid=$6,wechat_cid=$7,row_version=zpay_settings.row_version+1,updated_at=now()`,
      [
        input.pid,
        alipayEnabled || wechatEnabled,
        new URL(input.publicBaseUrl).origin,
        alipayEnabled,
        wechatEnabled,
        input.alipayCid,
        input.wechatCid,
      ],
    );
    await audit(db, actor, requestId, 'payment.settings', 'zpay', input.pid, {
      configured: true,
      alipayEnabled,
      wechatEnabled,
      keyChanged: !!input.key,
    });
  });
  return readZpaySettings();
}

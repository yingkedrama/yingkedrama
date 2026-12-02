import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { verificationSecret } from '@shortvideo/contracts';
import { ApiError } from '../errors';
import type { VerificationChannelRecord } from '../repositories/verification-channels';

export function verificationKey() {
  let value: string | undefined;
  try {
    const file = process.env.PAYMENT_CONFIG_ENCRYPTION_KEY_FILE;
    value = (
      file
        ? readFileSync(file, 'utf8')
        : process.env.PAYMENT_CONFIG_ENCRYPTION_KEY
    )?.trim();
  } catch {
    value = undefined;
  }
  if (!value || !/^[a-f0-9]{64}$/i.test(value))
    throw new ApiError(
      503,
      'VERIFICATION_KEY_REQUIRED',
      '后台配置加密主密钥不可用',
    );
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(value, 'hex'),
      '',
      'yingke:verification-channels:v1',
      32,
    ),
  );
}

export function encryptVerificationSecret(context: string, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', verificationKey(), iv);
  cipher.setAAD(Buffer.from(context));
  return {
    iv: iv.toString('base64'),
    ciphertext: Buffer.concat([
      cipher.update(secret, 'utf8'),
      cipher.final(),
    ]).toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

const envelope = z.strictObject({
  iv: z.string(),
  ciphertext: z.string(),
  tag: z.string(),
});

export function verificationCredential(row: VerificationChannelRecord) {
  const encrypted = envelope.parse(row.encrypted_secret);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    verificationKey(),
    Buffer.from(encrypted.iv, 'base64'),
  );
  decipher.setAAD(Buffer.from(row.channel + ':' + row.provider));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
  return verificationSecret.parse(
    Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8'),
  );
}

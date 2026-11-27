import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const ringSchema = z.object({
  active: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  keys: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});
function ring() {
  const path = process.env.MEDIA_KEYRING_FILE;
  if (!path) throw new Error('MEDIA_KEYRING_FILE is required');
  return ringSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
export interface WrappedKey {
  version: string;
  iv: string;
  ciphertext: string;
  tag: string;
}
export function wrapMediaKey(key: Uint8Array, context: string): WrappedKey {
  if (key.length !== 16) throw new Error('Invalid media key length');
  const config = ring(),
    master = config.keys[config.active];
  if (!master) throw new Error('Missing active media master key');
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', Buffer.from(master, 'hex'), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(key), cipher.final()]);
  return {
    version: config.active,
    iv: iv.toString('hex'),
    ciphertext: ciphertext.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
  };
}
export function unwrapMediaKey(wrapped: WrappedKey, context: string): Buffer {
  const master = ring().keys[wrapped.version];
  if (!master) throw new Error('Unknown media master key version');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(master, 'hex'),
    Buffer.from(wrapped.iv, 'hex'),
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(wrapped.tag, 'hex'));
  const result = Buffer.concat([
    decipher.update(Buffer.from(wrapped.ciphertext, 'hex')),
    decipher.final(),
  ]);
  if (result.length !== 16) throw new Error('Invalid media key');
  return result;
}

export function validateMediaKeyring() {
  const config = ring();
  if (!config.keys[config.active] || Object.keys(config.keys).length > 16)
    throw new Error('Invalid active media keyring');
}

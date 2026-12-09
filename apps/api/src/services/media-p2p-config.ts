import { createPrivateKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

function inProduction() {
  return (
    (process.env.VERCEL_TARGET_ENV ??
      process.env.VERCEL_ENV ??
      process.env.NODE_ENV) === 'production'
  );
}

let previousKey: string | undefined;
let cachedKey: KeyObject | undefined;
export function peerSigningKey() {
  const configured = process.env.MEDIA_P2P_SIGNING_KEY?.trim();
  if (configured !== previousKey) {
    previousKey = configured;
    cachedKey = undefined;
    if (configured) {
      try {
        const key = createPrivateKey({
          key: Buffer.from(configured, 'base64'),
          format: 'der',
          type: 'pkcs8',
        });
        if (key.asymmetricKeyDetails?.namedCurve === 'prime256v1')
          cachedKey = key;
      } catch {
        // An invalid key turns off P2P; ordinary HTTPS authorization still works.
      }
    }
  }
  return cachedKey;
}

export function peerServiceEnabled() {
  const flag = process.env.MEDIA_P2P_ENABLED?.trim() || undefined;
  return (
    (flag === undefined ? inProduction() : flag === '1') && !!peerSigningKey()
  );
}

export function androidPeerAvailable() {
  return (
    peerServiceEnabled() &&
    /^[a-f0-9]{64}$/.test(process.env.MEDIA_DEVICE_LEASE_SECRET ?? '')
  );
}

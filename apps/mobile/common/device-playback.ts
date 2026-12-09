import { credentials } from './credentials';

type NativeCall = (request: string, callback: (result: string) => void) => void;
let native: NativeCall | undefined;
export function installDevicePlaybackBridge(call: NativeCall) {
  native = call;
}

function call<T>(input: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const unavailable = () =>
      reject(new Error('本机无法完成设备验证，请使用支持的正式版本'));
    if (!native) return unavailable();
    native(JSON.stringify(input), (raw) => {
      try {
        const result = JSON.parse(raw) as T & { error?: string };
        if (result.error) unavailable();
        else resolve(result);
      } catch {
        unavailable();
      }
    });
  });
}

export const openUpdateStore = (url: string) =>
  call({ operation: 'openStore', url });

export const attestDevice = (account: string, challenge: string) =>
  call<{ platform: string }>({ operation: 'attest', account, challenge });
export async function signDeviceAction(
  account: string,
  deviceId: string,
  purpose: string,
  challenge: string,
  context: string,
) {
  const payload = ['yk-device-v1', purpose, challenge, context].join('\n');
  const { assertion } = await call<{ assertion: string }>({
    operation: 'proof',
    account,
    payload,
  });
  return { deviceId, challenge, assertion };
}
export const openDeviceMedia = (
  account: string,
  id: string,
  url: string,
  lease: string,
  expires: number,
  peerContext?: {
    strict: boolean;
    peer: boolean;
    token: string;
    device: string;
  },
) =>
  call<{ url: string }>({
    operation: 'play',
    account,
    id,
    url,
    lease,
    expires,
    ...peerContext,
  });
export const renewDeviceMedia = (id: string, lease: string, expires: number) =>
  call({ operation: 'renew', id, lease, expires });
export const stopDeviceMedia = (id: string) =>
  call({ operation: 'stop', id }).catch(() => {});
export const stopAllDeviceMedia = () =>
  call({ operation: 'stopAll' }).catch(() => {});

export function rememberDevice(
  email: string,
  account: string,
  deviceId: string,
) {
  if (email)
    credentials.set(
      'yingke.verified:' + email.trim().toLowerCase(),
      JSON.stringify({ account, deviceId }),
    );
}
export function knownDevice(email: string) {
  const key = 'yingke.verified:' + email.trim().toLowerCase();
  const saved = credentials.get(key);
  if (!saved) return null;
  try {
    return JSON.parse(saved) as { account: string; deviceId: string };
  } catch {
    return null;
  }
}

export const setNativePeerState = (
  id: string,
  upload: boolean,
  buffer: boolean,
  position: number,
) =>
  call({ operation: 'peerState', id, upload, buffer, position }).catch(
    () => {},
  );
export const setNativePeerToken = (id: string, token: string) =>
  call({ operation: 'peerToken', id, token }).catch(() => {});

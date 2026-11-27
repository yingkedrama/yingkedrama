import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Opt-in adapter for managed platforms without runtime secret file mounts.
// The values are read only at process startup, never during image construction.
export function materializePlatformSecrets(
  role: 'api' | 'worker' | 'payments',
  values: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (values.RUNTIME_SECRETS_FROM_ENV !== 'vercel') return;
  const fields = [
    ...(role !== 'payments' ? ['MEDIA_KEYRING_JSON'] : []),
    ...(role === 'api' ? ['GATEWAY_AUTH_SECRET'] : []),
    ...(role !== 'worker'
      ? [
          'WECHAT_PRIVATE_KEY',
          'WECHAT_PLATFORM_PUBLIC_KEY',
          'ALIPAY_PRIVATE_KEY',
          'ALIPAY_PUBLIC_KEY',
        ]
      : []),
  ];
  const pending = fields.filter(
    (name) =>
      !values[
        name === 'MEDIA_KEYRING_JSON' ? 'MEDIA_KEYRING_FILE' : name + '_FILE'
      ] && values[name],
  );
  if (!pending.length) return;
  const directory = mkdtempSync(join(tmpdir(), 'yingke-secrets-'));
  const created: [string, string][] = [];
  try {
    for (const name of pending) {
      const value = values[name];
      if (!value || value.length > 65536)
        throw new Error('Invalid runtime secret size');
      const path = join(directory, name.toLowerCase());
      writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
      created.push([
        name === 'MEDIA_KEYRING_JSON' ? 'MEDIA_KEYRING_FILE' : name + '_FILE',
        path,
      ]);
    }
    for (const [name, path] of created) values[name] = path;
    return directory;
  } catch {
    rmSync(directory, { recursive: true, force: true });
    throw new Error('Runtime secret materialization failed');
  }
}

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// The dashboard accepts a single module. Keep the deployed host allowlist
// scoped to one brand and the upstream fixed at build time.
export async function relaySource(brand) {
  const base = await readFile(
    new URL('../infra/cloudflare/apk-relay.mjs', import.meta.url),
    'utf8',
  );
  if (brand.id === 'hulaquan') return base;
  if (brand.id !== 'ouba' || brand.media !== 'media.oouba.tv')
    throw new Error('Unknown APK relay brand');
  const code = base
    .replaceAll('hulaquan.tv', 'oouba.tv')
    .replace(
      'hulaquan-apk-download.yingkedrama.workers.dev',
      'ouba-apk-download.yingkedrama.workers.dev',
    )
    .replace('Hulaquan-APK-Relay', 'Ouba-APK-Relay');
  if (
    /hulaquan/i.test(code) ||
    !code.includes("'download.oouba.tv'") ||
    !code.includes("'https://media.oouba.tv'")
  )
    throw new Error('Unexpected APK relay template');
  return code;
}
export async function buildRelay(root, brand) {
  const dir = join(root, '.local/edge');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, brand.id + '-apk-download.mjs');
  await writeFile(path, await relaySource(brand), { mode: 0o600 });
  console.log(path);
}

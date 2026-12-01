import { cpSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const standalone = new URL(
  '../.next/standalone/apps/creator/',
  import.meta.url,
);
if (!existsSync(new URL('server.js', standalone)))
  throw new Error(
    'Run pnpm build:creator before starting the standalone server.',
  );
for (const path of ['.next/static', 'public']) {
  cpSync(new URL('../' + path, import.meta.url), new URL(path, standalone), {
    recursive: true,
  });
}
process.env.HOSTNAME = process.env.CREATOR_HOST ?? 'localhost';
process.env.PORT = process.env.CREATOR_PORT ?? '3001';
await import(fileURLToPath(new URL('server.js', standalone)));

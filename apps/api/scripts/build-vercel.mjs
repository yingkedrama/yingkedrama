import { build } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = join(root, 'apps/api/dist');
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: ['apps/api/server.ts'],
  outfile: join(output, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  sourcemap: false,
  metafile: true,
  plugins: [
    {
      name: 'workspace-exports',
      setup(api) {
        api.onResolve({ filter: /^@shortvideo\// }, async ({ path }) => {
          const [, name, ...tail] = path.split('/');
          if (!['contracts', 'database', 'runtime'].includes(name))
            throw new Error('Unexpected API workspace dependency');
          const directory = join(root, 'packages', name);
          const manifest = JSON.parse(
            await readFile(join(directory, 'package.json'), 'utf8'),
          );
          const entry =
            manifest.exports[tail.length ? './' + tail.join('/') : '.'];
          if (typeof entry !== 'string')
            throw new Error('Workspace export missing');
          return { path: resolve(directory, entry) };
        });
      },
    },
  ],
});
// Keep the deploy trace inspectable locally; never emit source maps or secrets.
const metadataDirectory = join(root, '.local');
await mkdir(metadataDirectory, { recursive: true });
await writeFile(
  join(metadataDirectory, 'vercel-api-build-meta.json'),
  JSON.stringify(result.metafile, null, 2) + '\n',
);

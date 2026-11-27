import { build } from 'esbuild';
import {
  readFile,
  mkdir,
  rm,
  readdir,
  lstat,
  writeFile,
} from 'node:fs/promises';
import { resolve, join } from 'node:path';
const service = process.argv[2];
const root = process.cwd();
const plugin = {
  name: 'workspace',
  setup(api) {
    api.onResolve({ filter: /^@shortvideo\// }, async (args) => {
      const [, pkg, ...tail] = args.path.split('/');
      const manifest = JSON.parse(
        await readFile(join(root, 'packages', pkg, 'package.json'), 'utf8'),
      );
      const entry =
        manifest.exports?.[tail.length ? './' + tail.join('/') : '.'];
      if (!entry) throw new Error('Workspace export missing');
      return {
        path: resolve(
          root,
          'packages',
          pkg,
          typeof entry === 'string' ? entry : entry.import,
        ),
      };
    });
  },
};
await mkdir('/artifacts', { recursive: true });
const entries =
  service === 'api'
    ? {
        api: 'apps/api/src/index.ts',
        payments: 'apps/api/scripts/payment-worker.ts',
      }
    : { worker: 'apps/media-worker/src/index.ts' };
const externals = new Set();
for (const [name, entry] of Object.entries(entries)) {
  const result = await build({
    entryPoints: [entry],
    outfile: '/artifacts/' + name + '.mjs',
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    packages: 'external',
    plugins: [plugin],
    sourcemap: false,
    metafile: true,
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module';const require=__createRequire(import.meta.url);",
    },
  });
  for (const output of Object.values(result.metafile.outputs))
    for (const item of output.imports)
      if (item.external && !item.path.startsWith('node:'))
        externals.add(
          item.path.startsWith('@')
            ? item.path.split('/').slice(0, 2).join('/')
            : item.path.split('/')[0],
        );
}
// Production-only deploy uses the frozen workspace lock; first-party packages are bundled above.

await writeFile('/artifacts/externals.json', JSON.stringify([...externals]));

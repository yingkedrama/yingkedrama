import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  copyFile,
} from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const folder = join(root, '.local/data-migration');
const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
const manifest = JSON.parse(
  await readFile(join(folder, 'object-backup.json'), 'utf8'),
);
const source = JSON.parse(
  await readFile(join(folder, 'source-object-manifest.json'), 'utf8'),
);
assert.equal(manifest.length, source.length);
for (const item of source)
  assert.ok(
    manifest.find(
      (m) =>
        m.branch === item.branch &&
        m.bucket === item.bucket &&
        m.key === item.key &&
        m.etag === item.etag &&
        m.size === item.size,
    ),
  );
const directory = await mkdtemp(
  join(root, '.local/vercel/media-worker-regioncopy-'),
);
await mkdir(join(directory, 'worker'));
await mkdir(join(directory, 'public'));
await mkdir(join(directory, '.vercel'));
await build({
  entryPoints: [join(root, 'scripts/cloud-region-copy-runtime.mjs')],
  outfile: join(directory, 'worker/copy.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: false,
  minify: true,
  nodePaths: [join(root, 'packages/runtime/node_modules')],
  banner: {
    js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);',
  },
});
const records = manifest.map(
  ({ branchName, bucket, key, size, etag, sha256 }) => ({
    branchName,
    bucket,
    key,
    size,
    etag,
    sha256,
  }),
);
await writeFile(
  join(directory, 'worker/manifest.json'),
  JSON.stringify({
    project: plan.destination.project,
    storageCell: plan.destination.storageCell,
    objects: records,
  }),
);
await writeFile(
  join(directory, 'worker/Dockerfile'),
  'FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54\nRUN apt-get update && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 && rm -rf /var/lib/apt/lists/*\nWORKDIR /app\nENV NODE_ENV=production\nCOPY copy.mjs manifest.json ./\nUSER node\nCMD ["node","copy.mjs"]\n',
);
await writeFile(
  join(directory, 'public/index.html'),
  '<!doctype html><title>Migration maintenance</title>',
);
await writeFile(
  join(directory, 'vercel.json'),
  JSON.stringify(
    {
      $schema: 'https://openapi.vercel.sh/vercel.json',
      framework: null,
      installCommand: '',
      buildCommand: '',
      outputDirectory: 'public',
      daemons: {
        'media-worker': {
          root: 'worker',
          entrypoint: 'Dockerfile',
          instances: { sin1: 1 },
          resources: { requests: { memory: '1Gi' } },
          terminationGracePeriodSeconds: 60,
        },
      },
    },
    null,
    2,
  ),
);
await writeFile(
  join(directory, '.vercelignore'),
  '.env*\n**/*.key\n**/node_modules\n**/.git\n**/*.map\n',
);
await copyFile(
  join(root, '.local/cloud/media-worker/.vercel/project.json'),
  join(directory, '.vercel/project.json'),
);
const identities = {};
for (const [name, path] of [
  ['upload-writer', 'api/upload-writer.env'],
  ['upload-reader', 'media-worker/upload-reader.env'],
  ['media-writer', 'media-worker/media-writer.env'],
  ['media-reader', 'api/media-reader.env'],
]) {
  identities[name] = parseEnv(
    await readFile(join(folder, 'destination', path), 'utf8'),
  );
}
// The caller applies the private value through stdin; it is never a build input.
await writeFile(
  join(folder, 'copy-target-env.json'),
  JSON.stringify({
    project: plan.destination.project,
    storageCell: plan.destination.storageCell,
    identities,
  }),
  { mode: 0o600 },
);
const report = {
  context: directory,
  expectedObjects: records.length,
  expectedBytes: records.reduce((n, o) => n + o.size, 0),
  sha256: createHash('sha256')
    .update(
      JSON.stringify(
        records.map((x) => [x.branchName, x.bucket, x.key, x.size, x.sha256]),
      ),
    )
    .digest('hex'),
  productionDeployed: false,
};
await writeFile(
  join(folder, 'copy-context.json'),
  JSON.stringify(report, null, 2),
  { mode: 0o600 },
);
console.log(JSON.stringify(report));

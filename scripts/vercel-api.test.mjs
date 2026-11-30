import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
test('Vercel artifact bundles workspace sources and starts without production credentials', async () => {
  execFileSync(process.execPath, ['apps/api/scripts/build-vercel.mjs'], {
    cwd: root,
    stdio: 'pipe',
  });
  const metadata = JSON.parse(
    await readFile(
      new URL('../.local/vercel-api-build-meta.json', import.meta.url),
    ),
  );
  const manifest = JSON.parse(
    await readFile(new URL('../apps/api/package.json', import.meta.url)),
  );
  const inputs = Object.keys(metadata.inputs);
  assert.ok(inputs.includes('packages/database/src/index.ts'));
  assert.ok(inputs.includes('packages/runtime/src/index.ts'));
  assert.ok(inputs.every((path) => /^(apps\/api|packages\/)/.test(path)));
  for (const output of Object.values(metadata.outputs)) {
    for (const entry of output.imports) {
      if (!entry.external || entry.path.startsWith('node:')) continue;
      assert.ok(!entry.path.startsWith('@shortvideo/'));
      const name = entry.path.startsWith('@')
        ? entry.path.split('/').slice(0, 2).join('/')
        : entry.path.split('/')[0];
      assert.ok(
        manifest.dependencies[name],
        `Missing runtime dependency: ${name}`,
      );
    }
  }
  // The generated JS is executed by plain Node, with no TypeScript loader.
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const {default: app} = await import('./apps/api/dist/server.mjs');
       const health = await app.request('https://api.invalid/health');
       const business = await app.request('https://api.invalid/api/v1/categories');
       console.log(JSON.stringify({health: health.status, body: await health.json(), business: business.status}));
       process.exit(0);`,
    ],
    { cwd: root, env: { PATH: process.env.PATH }, timeout: 10000 },
  );
  assert.deepEqual(JSON.parse(result.toString()), {
    health: 200,
    body: { status: 'ok' },
    business: 503,
  });
});

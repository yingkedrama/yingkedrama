import {
  cp,
  mkdir,
  readdir,
  lstat,
  realpath,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { resolve, relative, join, basename } from 'node:path';
export const services = ['api', 'admin', 'media-worker', 'gateway'];
const forbidden =
  /^(?:\.env(?:\..*)?|\.git|node_modules|\.next|dist|coverage|unpackage|\.hbuilderx|\.local|test|tests|__tests__|secrets?|credentials?|\.ssh|\.aws)$/;
const suffix = /\.(?:pem|key|p12|pfx|crt|map|log|tsbuildinfo)$/i;
export async function createContext(root, destination, service, options = {}) {
  if (
    !services.includes(service) &&
    !(service === 'creator' && options.deployment === 'vercel')
  )
    throw new Error('Unknown service');
  root = await realpath(root);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const files = [];
  async function copy(path) {
    const source = resolve(root, path),
      info = await lstat(source);
    if (info.isSymbolicLink())
      throw new Error('Symlinks are forbidden in build contexts: ' + path);
    const actual = await realpath(source);
    if (relative(root, actual).startsWith('..') || actual === root)
      throw new Error('Out-of-workspace build input');
    if (forbidden.test(basename(path)) || suffix.test(path)) return;
    if (info.isDirectory()) {
      for (const name of await readdir(source)) await copy(join(path, name));
      return;
    }
    if (!info.isFile()) throw new Error('Unsupported build input: ' + path);
    const approved =
      /\.(?:tsx?|css|svg|png|jpe?g|webp|ico|woff2?|sql|mjs|sh|conf)$/.test(
        path,
      ) ||
      [
        'package.json',
        'tsconfig.json',
        'tsconfig.base.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'LICENSE',
        ...(options.deployment === 'vercel' ? ['vercel.json'] : []),
      ].includes(basename(path)) ||
      path.endsWith('.Dockerfile');
    if (!approved) return;
    const target = join(destination, path);
    await mkdir(resolve(target, '..'), { recursive: true });
    await cp(source, target, { dereference: false });
    files.push(path);
  }
  if (service === 'gateway') {
    await copy('infra/images/gateway');
    await copy('infra/images/gateway.Dockerfile');
  } else {
    for (const file of [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'infra/images/build.mjs',
      'infra/images/trim.mjs',
      'infra/images/flatten.mjs',
    ])
      await copy(file);
    const app = service === 'media-worker' ? 'media-worker' : service;
    for (const file of ['package.json', 'tsconfig.json', 'src'])
      await copy('apps/' + app + '/' + file);
    const shared =
      service === 'admin'
        ? ['contracts', 'config', 'cast-editor', 'cover-cropper']
        : ['api', 'creator'].includes(service)
          ? [
              'contracts',
              'config',
              'database',
              'runtime',
              ...(service === 'creator'
                ? ['cast-editor', 'cover-cropper']
                : []),
            ]
          : ['config', 'database', 'runtime'];
    for (const name of shared) {
      await copy('packages/' + name + '/package.json');
      await copy(
        'packages/' +
          name +
          '/' +
          (name === 'config' ? 'tsconfig.base.json' : 'src'),
      );
    }
    if (options.deployment === 'vercel') {
      if (!['api', 'admin', 'creator'].includes(service))
        throw new Error('Invalid function context');
      await copy('apps/' + service + '/vercel.json');
      if (service === 'api') {
        await copy('apps/api/server.ts');
        await copy('apps/api/scripts/build-vercel.mjs');
      }
    }
    if (service === 'api') {
      await copy('apps/api/scripts/payment-worker.ts');
      await copy('packages/database/migrations');
      await copy('packages/database/scripts/migrate.mjs');
      await copy('packages/database/scripts/environment.mjs');
    }
    if (['admin', 'creator'].includes(service))
      for (const file of ['public', 'next.config.ts', 'next-env.d.ts'])
        await copy('apps/' + service + '/' + file);
    if (service !== 'creator')
      await copy(
        'infra/images/' +
          (service === 'admin' ? 'admin' : 'server') +
          '.Dockerfile',
      );
    if (service === 'media-worker') {
      const file = join(destination, 'infra/images/server.Dockerfile');
      let dockerfile = await readFile(file, 'utf8');
      dockerfile = dockerfile
        .replace(
          'node infra/images/build.mjs api',
          'node infra/images/build.mjs media-worker',
        )
        .replace(
          'pnpm --filter @shortvideo/api deploy',
          'pnpm --filter @shortvideo/media-worker deploy',
        );
      dockerfile = dockerfile.replace(
        /^RUN pnpm --filter @shortvideo\/database deploy.*\n/m,
        '',
      );
      dockerfile = dockerfile.replace(
        /FROM base AS migration[\s\S]*?FROM base AS runtime/,
        'FROM base AS runtime',
      );
      dockerfile = dockerfile.replace(
        'CMD ["node","api.mjs"]',
        'CMD ["node","worker.mjs"]',
      );
      // FFmpeg is a runtime dependency, independent from API. Pin the OS package version when promoting a release.
      dockerfile = dockerfile.replace(
        'FROM base AS runtime',
        'FROM base AS runtime\nRUN apt-get update && apt-get install -y --no-install-recommends ffmpeg=7:5.1.9-0+deb12u1 && rm -rf /var/lib/apt/lists/*',
      );
      await writeFile(file, dockerfile);
    }
  }
  const deny = files.filter(
    (p) => p.startsWith('apps/') && !p.startsWith('apps/' + service + '/'),
  );
  if (deny.length) throw new Error('Unrelated application in context');
  await writeFile(
    join(destination, '.dockerignore'),
    '**/.env*\n**/*.pem\n**/*.key\n**/node_modules\n**/.git\n**/*.map\n',
  );
  return files.sort();
}

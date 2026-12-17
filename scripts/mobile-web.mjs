import { spawnSync } from 'node:child_process';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mobile = join(root, 'apps/mobile');
const web = join(mobile, 'web');
const cli =
  process.env.HBUILDERX_CLI || '/Applications/HBuilderX.app/Contents/MacOS/cli';
const modules = join(
  dirname(cli),
  '../HBuilderX/plugins/uniapp-cli-vite/node_modules',
);
const source = await mkdtemp(join(tmpdir(), 'hulaquan-web-'));

function hbuilder(args) {
  const result = spawnSync(cli, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('HBuilderX Web command failed');
}

for (const file of [
  'App.uvue',
  'manifest.json',
  'pages.json',
  'common',
  'components',
  'pages',
  'static',
]) {
  await cp(join(mobile, file), join(source, file), { recursive: true });
}
for (const file of [
  'index.html',
  'main.ts',
  'vite.config.js',
  'web-bridges.ts',
]) {
  await cp(join(web, file), join(source, file));
}
await cp(join(web, 'build-config.ts'), join(source, 'common/build-config.ts'));
await mkdir(join(source, 'web'));
for (const file of [
  'home-screen',
  'home-screen-install.vue',
  'player-video.ts',
  'media-p2p.ts',
]) {
  await cp(join(web, file), join(source, 'web', file), { recursive: true });
}
await cp(
  join(mobile, 'node_modules/hls.js/dist/hls.mjs'),
  join(source, 'web/hls.mjs'),
);
await symlink(modules, join(source, 'node_modules'), 'dir');

hbuilder(['project', 'open', '--path', source]);
hbuilder([
  'publish',
  'web',
  '--project',
  source,
  '--webTitle',
  '呼拉圈 HulaHoop',
]);
const output = join(source, 'unpackage/dist/build/web');
const html = await readFile(join(output, 'index.html'), 'utf8');
if (!html.includes('<title>呼拉圈</title>') || !html.includes('/assets/')) {
  throw new Error('Missing HBuilderX Web production entry');
}

const contextRoot = join(root, '.local/vercel');
await mkdir(contextRoot, { recursive: true, mode: 0o700 });
const destination = await mkdtemp(join(contextRoot, 'web-'));
const publicRoot = join(destination, 'public');
await mkdir(publicRoot);
for (const entry of await readdir(output)) {
  if (!['index.html', 'assets', 'static'].includes(entry)) continue;
  await cp(join(output, entry), join(publicRoot, entry), {
    recursive: true,
    filter: async (path) => {
      const name = path.split('/').pop();
      const info = await lstat(path);
      return (
        !info.isSymbolicLink() &&
        !name.startsWith('.') &&
        !/\.(?:map|key|pem|mobileprovision|apk)$/i.test(name)
      );
    },
  });
}
await cp(join(web, 'vercel.json'), join(destination, 'vercel.json'));
console.log('Web deployment context: ' + destination);

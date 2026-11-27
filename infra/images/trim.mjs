import { readdir, lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
const root = process.argv[2];
async function clean(path) {
  for (const name of await readdir(path)) {
    const file = join(path, name),
      info = await lstat(file);
    if (info.isSymbolicLink()) {
      if (name === '@shortvideo') await rm(file, { force: true });
      continue;
    }
    if (info.isDirectory()) {
      let manifest;
      try {
        manifest = JSON.parse(
          await readFile(join(file, 'package.json'), 'utf8'),
        );
      } catch {}
      if (
        (file.includes('/node_modules/') &&
          manifest?.name?.startsWith('@shortvideo/')) ||
        ['test', 'tests', '__tests__', '.cache', '.bin'].includes(name)
      ) {
        await rm(file, { recursive: true, force: true });
        continue;
      }
      await clean(file);
    } else if (
      /\.(?:ts|tsx|map)$/.test(name) ||
      /^\.env(?:\.|$)/.test(name) ||
      /\.(?:pem|key|p12|pfx)$/.test(name)
    )
      await rm(file);
  }
}
await clean(root);

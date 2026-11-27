import { readFile, readdir, mkdir, symlink, lstat } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
const deployment = process.argv[2] ?? '/prod';
const names = process.argv[3]
  ? [process.argv[3]]
  : JSON.parse(await readFile('/artifacts/externals.json', 'utf8'));
const lock = await readFile('/workspace/pnpm-lock.yaml', 'utf8');
const allowed = new Set(
  [...lock.matchAll(/^  ['"]?([^\s'":]+)['"]?:$/gm)].map((match) => match[1]),
);
const store = deployment + '/node_modules/.pnpm';
const directories = await readdir(store);
for (const name of names) {
  const existing = deployment + '/node_modules/' + name;
  try {
    await lstat(existing);
    continue;
  } catch {}
  const matches = [];
  for (const directory of directories) {
    const path = join(store, directory, 'node_modules', name);
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      const manifest = JSON.parse(
        await readFile(join(path, 'package.json'), 'utf8'),
      );
      if (manifest.name === name) {
        if (!allowed.has(name + '@' + manifest.version))
          throw new Error('Unfrozen dependency ' + name);
        matches.push(path);
      }
    } catch (error) {
      if (error.message?.startsWith('Unfrozen')) throw error;
    }
  }
  if (matches.length !== 1)
    throw new Error('Ambiguous or missing runtime dependency: ' + name);
  await mkdir(dirname(existing), { recursive: true });
  await symlink(relative(dirname(existing), matches[0]), existing);
}

// Legacy deploy may resolve its production tree again; reject every unfrozen runtime package.
for (const directory of directories) {
  const modules = join(store, directory, 'node_modules');
  let entries;
  try {
    entries = await readdir(modules);
  } catch {
    continue;
  }
  for (const entry of entries) {
    const paths = entry.startsWith('@')
      ? (await readdir(join(modules, entry))).map((n) =>
          join(modules, entry, n),
        )
      : [join(modules, entry)];
    for (const path of paths) {
      if ((await lstat(path)).isSymbolicLink()) continue;
      let manifest;
      try {
        manifest = JSON.parse(
          await readFile(join(path, 'package.json'), 'utf8'),
        );
      } catch {
        continue;
      }
      if (manifest.name?.startsWith('@shortvideo/')) continue;
      if (
        manifest.name &&
        manifest.version &&
        !allowed.has(manifest.name + '@' + manifest.version)
      )
        throw new Error(
          'Unfrozen transitive runtime dependency: ' + manifest.name,
        );
    }
  }
}

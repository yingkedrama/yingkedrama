import assert from 'node:assert/strict';
import { readdir, readFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skipped = new Set([
  '.git',
  'node_modules',
  '.next',
  '.local',
  'dist',
  'coverage',
  'unpackage',
]);
const names = new Set();
let markdownFiles = 0;

for (const group of ['apps', 'packages']) {
  for (const entry of await readdir(join(root, group), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const manifest = JSON.parse(
      await readFile(join(root, group, entry.name, 'package.json'), 'utf8'),
    );
    assert.ok(
      manifest.private === true,
      `${group}/${entry.name} must be private.`,
    );
    assert.ok(
      manifest.name === `@shortvideo/${entry.name}`,
      `Unexpected workspace name in ${entry.name}.`,
    );
    assert.ok(
      !names.has(manifest.name),
      `Duplicate workspace ${manifest.name}.`,
    );
    names.add(manifest.name);
  }
}

async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (skipped.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await visit(path);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      markdownFiles++;
      const content = await readFile(path, 'utf8');
      for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = match[1].replace(/^<|>$/g, '');
        if (/^(?:https?:|mailto:|#)/.test(target)) continue;
        const local = decodeURIComponent(target.split('#')[0]);
        await access(resolve(dirname(path), local)).catch(() => {
          throw new Error(
            `Broken local link in ${path.slice(root.length + 1)}: ${target}`,
          );
        });
      }
    }
  }
}

await visit(root);
assert.ok(
  (await readFile(join(root, 'AGENTS.md'), 'utf8')).includes('AGENT.md'),
);
console.log(
  `Checked ${names.size} workspace manifests and links in ${markdownFiles} Markdown files.`,
);

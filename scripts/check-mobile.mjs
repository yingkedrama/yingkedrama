import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import ts from 'typescript';
const root = fileURLToPath(new URL('../apps/mobile/', import.meta.url));
const pages = JSON.parse(await readFile(resolve(root, 'pages.json'), 'utf8'));
const manifest = JSON.parse(
  await readFile(resolve(root, 'manifest.json'), 'utf8'),
);
assert.equal(manifest['uni-app-x'].vapor, true);
assert.equal(manifest['uni-app-x'].styleIsolationVersion, '2');
for (const p of pages.pages) await access(resolve(root, p.path + '.uvue'));
for (const p of pages.tabBar.list)
  for (const k of ['iconPath', 'selectedIconPath'])
    await access(resolve(root, p[k]));
let count = 0;
async function visit(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'unpackage'].includes(e.name)) continue;
    const path = resolve(dir, e.name);
    if (e.isDirectory()) {
      await visit(path);
      continue;
    }
    if (!e.name.endsWith('.uvue')) continue;
    const source = await readFile(path, 'utf8');
    const parsed = parse(source, { filename: path });
    assert.equal(parsed.errors.length, 0, path + ': invalid SFC');
    const script = parsed.descriptor.scriptSetup;
    assert.ok(
      script || !parsed.descriptor.template,
      path + ': use composition API',
    );
    if (script) {
      const result = ts.transpileModule(script.content, {
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
        },
        reportDiagnostics: true,
      });
      assert.equal(
        (result.diagnostics ?? []).filter(
          (d) => d.category === ts.DiagnosticCategory.Error,
        ).length,
        0,
        path + ': invalid TypeScript syntax',
      );
    }
    if (parsed.descriptor.template) {
      const result = compileTemplate({
        source: parsed.descriptor.template.content,
        filename: path,
        id: 'syntax-check',
      });
      assert.equal(result.errors.length, 0, path + ': invalid template');
    }
    for (const match of source.matchAll(/["'](\/static\/[^"']+)["']/g))
      await access(resolve(root, '.' + match[1]));
    assert.ok(
      !/\b(window|document|localStorage)\s*[.[]/.test(source),
      path + ': browser globals are unavailable in native views',
    );
    count++;
  }
}
await visit(root);
console.log(
  `Checked ${count} uvue templates/script syntax, registered pages, Vapor config and static assets. This is not a native compilation.`,
);

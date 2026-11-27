// Run from workspace root: node apps/mobile/common/icons.mjs.
// Derives raster tab icons from the exact committed design vectors.
import sharp from 'sharp';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../apps/mobile/', import.meta.url));
await mkdir(root + 'static/tabs', { recursive: true });
for (const name of ['house', 'clapperboard', 'bookmark', 'user-round'])
  for (const active of [false, true]) {
    const svg = (
      await readFile(root + 'static/icons/' + name + '.svg', 'utf8')
    ).replaceAll('currentColor', active ? '#FF7547' : '#A5ACBB');
    await sharp(Buffer.from(svg))
      .resize(64, 64)
      .png()
      .toFile(
        root + 'static/tabs/' + name + (active ? '-active' : '') + '.png',
      );
  }

await mkdir(root + 'static/glyphs', { recursive: true });
for (const name of [
  'search',
  'chevron-left',
  'chevron-right',
  'play',
  'list-video',
  'bookmark',
  'x',
  'settings',
  'user-round',
  'history',
]) {
  const svg = (
    await readFile(root + 'static/icons/' + name + '.svg', 'utf8')
  ).replaceAll('currentColor', '#A5ACBB');
  await sharp(Buffer.from(svg))
    .resize(72, 72)
    .png()
    .toFile(root + 'static/glyphs/' + name + '.png');
}

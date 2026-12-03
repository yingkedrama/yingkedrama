// Run from workspace root: pnpm design:icons.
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
    ).replaceAll('currentColor', active ? '#F54FA4' : '#675864');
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
  'heart',
  'support',
  'chat',
]) {
  const svg = (
    await readFile(root + 'static/icons/' + name + '.svg', 'utf8')
  ).replaceAll('currentColor', '#675864');
  await sharp(Buffer.from(svg))
    .resize(72, 72)
    .png()
    .toFile(root + 'static/glyphs/' + name + '.png');
}

for (const name of ['discover', 'follow', 'chat', 'profile']) {
  const source = await readFile(root + 'static/icons/' + name + '.svg', 'utf8');
  for (const active of [false, true]) {
    const glyph = source.replace(
      /stroke="#[0-9a-f]{3,8}"/gi,
      active ? 'stroke="#ffffff"' : 'stroke="#675864"',
    );
    const mark = await sharp(Buffer.from(glyph))
      .resize(45, 45)
      .png()
      .toBuffer();
    const background = active ? '#f54fa4' : '#00000000';
    await sharp({ create: { width: 82, height: 58, channels: 4, background } })
      .composite([{ input: mark, gravity: 'centre' }])
      .png()
      .toFile(
        root + 'static/tabs/' + name + (active ? '-active' : '') + '.png',
      );
  }
}

for (const name of [
  'chat',
  'heart',
  'bookmark',
  'list-video',
  'chevron-left',
  'play',
  'pause',
]) {
  const source = await readFile(root + 'static/icons/' + name + '.svg', 'utf8');
  const glyph = source
    .replaceAll('currentColor', '#ffffff')
    .replace(/stroke="#[0-9a-f]{3,8}"/gi, 'stroke="#ffffff"');
  await sharp(Buffer.from(glyph))
    .resize(72, 72)
    .png()
    .toFile(root + 'static/glyphs/' + name + '-light.png');
}

for (const name of ['discover', 'follow', 'chat', 'profile']) {
  const source = await readFile(root + 'static/icons/' + name + '.svg', 'utf8');
  for (const active of [false, true]) {
    const glyph = source.replace(
      /stroke="(?:#[0-9a-f]{3,8}|white)"/gi,
      active ? 'stroke="#ffffff"' : 'stroke="#6d626b"',
    );
    await sharp(Buffer.from(glyph))
      .resize(66, 66)
      .png()
      .toFile(
        root + 'static/glyphs/tab-' + name + (active ? '-active' : '') + '.png',
      );
  }
}
for (const name of ['creator-application', 'player-comment', 'sheet-close']) {
  // The creator badge is displayed at 26px in the application form.
  const size = name === 'creator-application' ? 96 : 72;
  await sharp(root + 'static/icons/' + name + '.svg')
    .resize(size, size)
    .png()
    .toFile(root + 'static/glyphs/' + name + '.png');
}

for (const [source, name, color] of [
  ['chat', 'community-banner', '#ac2065'],
  ['bell', 'inbox-bell', '#a81459'],
  ['heart', 'inbox-heart', '#a81459'],
  ['volume-2', 'volume', '#695b69'],
  ['shield-check', 'account-shield', '#695b69'],
]) {
  const svg = await readFile(root + 'static/icons/' + source + '.svg', 'utf8');
  const glyph = svg
    .replaceAll('currentColor', color)
    .replace(/stroke="#[0-9a-f]{3,8}"/gi, 'stroke="' + color + '"');
  await sharp(Buffer.from(glyph))
    .resize(72, 72)
    .png()
    .toFile(root + 'static/glyphs/' + name + '.png');
}

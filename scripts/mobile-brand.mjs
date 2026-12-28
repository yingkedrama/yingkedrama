import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { themeSource } from './mobile-theme.mjs';
import { rewardFor, writeRewardProfile } from './mobile-reward.mjs';
const require = createRequire(
  new URL('../packages/contracts/package.json', import.meta.url),
);
export const { brandFor } = require('@shortvideo/contracts/brand');
const original = brandFor('hulaquan');
const mobile = fileURLToPath(new URL('../apps/mobile/', import.meta.url));
const shared = [
  'App.uvue',
  'pages.json',
  'manifest.json',
  'components',
  'common',
  'pages',
  'static',
];
export async function copyMobile(dest, native = false) {
  for (const file of [
    ...shared,
    ...(native ? ['uni_modules', 'Info.plist', 'main.uts'] : []),
  ])
    await cp(join(mobile, file), join(dest, file), { recursive: true });
}

// Recolor only the rose channel of UI artwork, keeping alpha, highlights and shadows.
async function tint(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let changed = false;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    if (r <= g + 2 || b <= g || b > r || !data[i + 3]) continue;
    const shade = (r + g) / 510;
    const weight = Math.min(1, ((b - g) / (r - g)) * 3);
    const base = shade < 0.5 ? [142, 118, 201] : [177, 137, 231];
    for (let j = 0; j < 3; j++) {
      const target =
        shade < 0.5
          ? base[j] * 2 * shade
          : base[j] + (255 - base[j]) * (2 * shade - 1);
      data[i + j] = Math.round(data[i + j] * (1 - weight) + target * weight);
    }
    changed = true;
  }
  if (changed) await sharp(data, { raw: info }).png().toFile(file);
}
async function artwork(dir, brand) {
  const base = join(dir, 'static/brand');
  if (brand.id === 'hulaquan') {
    await rm(join(base, 'ouba'), { recursive: true, force: true });
    return;
  }
  const art = join(mobile, 'brands', brand.id);
  for (const file of [
    'checkin-mascots.png',
    'checkin-frame.png',
    ...['icon', 'checkinIcon', 'mascots', 'giftArt'].map((k) =>
      rewardFor(original.id)[k].split('/').pop(),
    ),
  ])
    await rm(join(base, file), { force: true });
  for (const group of ['brand', 'tabs', 'glyphs', 'empty-state']) {
    const folder = join(dir, 'static', group);
    for (const name of await readdir(folder)) {
      if (
        !name.endsWith('.png') ||
        /^(icon-|pay-|hulahoop|profile-mascot|creator-avatar|login-wordmark|checkin-frame)/.test(
          name,
        )
      )
        continue;
      await tint(join(folder, name));
    }
  }
  const logo = join(art, 'logo.png');
  await rm(join(base, 'hulahoop.png'));
  await cp(logo, join(base, 'ouba.png'));
  for (const size of [48, 72, 96, 144, 192]) {
    const mask = Buffer.from(
      `<svg width="${size}" height="${size}"><rect width="100%" height="100%" rx="${size * 0.24}" fill="white"/></svg>`,
    );
    await sharp(logo)
      .resize(size)
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toFile(join(base, 'icon-' + size + '.png'));
  }
  for (const [name, size] of [
    ['profile-mascot', 64],
    ['creator-avatar', 144],
  ])
    await sharp(logo)
      .resize(size)
      .composite([
        {
          input: Buffer.from(
            `<svg width="${size}" height="${size}"><circle cx="50%" cy="50%" r="50%" fill="white"/></svg>`,
          ),
          blend: 'dest-in',
        },
      ])
      .png()
      .toFile(join(base, name + '.png'));
  for (const name of ['checkin-frame-v8.png', 'login-wordmark.png'])
    await cp(join(art, name), join(base, name));
  if ((await readdir(dir)).includes('web')) {
    for (const file of ['add.webp', 'more.webp', 'share.webp'])
      await cp(join(art, file), join(dir, 'web/home-screen', file));
  }
}
export async function applyBrand(directory, brand, api = brand.api) {
  await writeRewardProfile(directory, brand.id);
  await artwork(directory, brand);
  const manifestPath = join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.name = brand.name;
  manifest.appid = brand.appId;
  manifest.description = brand.title + ' · 好故事，随时入戏。';
  manifest['app-android'].distribute.schemes = brand.scheme;
  if (brand.version) {
    manifest.versionCode = brand.version.code;
    manifest.versionName = brand.version.name;
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const tokens = [
    [original.title, brand.title],
    [original.name, brand.name],
    [original.api, api],
    [original.web, brand.web],
    [original.creator, brand.creator],
    [original.media, brand.media],
    [original.scheme, brand.scheme],
    ['brand/hulahoop.png', 'brand/' + brand.storage + '.png'],
    ['hulahoop.', brand.storage + '.'],
  ];
  for (const file of await readdir(directory, { recursive: true })) {
    if (
      !/\.(?:ts|uts|kt|swift|uvue|vue|css|xml|plist|html|webmanifest|json|svg)$/.test(
        file,
      )
    )
      continue;
    const path = join(directory, file);
    const source = await readFile(path, 'utf8');
    let text = themeSource(source, file, brand);
    for (const [key, value] of tokens) text = text.replaceAll(key, value);
    if (
      brand.id === 'ouba' &&
      /呼拉圈|彩虹圈|hulaquan\.tv|com\.yingke\.drama|__UNI__117FC0E/i.test(text)
    )
      throw new Error('Unexpected original brand in ' + file);
    if (text !== source) await writeFile(path, text);
  }
}
export async function nativeProject(brand, api, distribution, development) {
  const parent = fileURLToPath(
    new URL('../.local/mobile/' + brand.id + '/', import.meta.url),
  );
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'android-'));
  await copyMobile(directory, true);
  await writeFile(
    join(directory, 'common/build-config.ts'),
    `// Generated by pnpm mobile:configure. No credentials belong in this file.\nexport const mobileDistribution: string = '${distribution}';\nexport const developmentBuild = ${development};\nexport const webBuild = false;\nexport const productionApiBase = '${api}';\n`,
  );
  await applyBrand(directory, brand, api);
  return directory;
}

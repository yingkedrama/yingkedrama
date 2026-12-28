import { brandFor, nativeProject } from './mobile-brand.mjs';
const args = process.argv.slice(2);
const brand = brandFor(process.env.NEXT_PUBLIC_REWARD_BRAND);
const development = args.includes('--development');
const option = (name, fallback) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const distribution = option('--distribution', 'unconfigured');
if (
  !['unconfigured', 'direct_android', 'app_store', 'google_play'].includes(
    distribution,
  )
)
  throw new Error('Invalid mobile distribution');
const api = option(
  '--api',
  brand.id === 'ouba' && development ? '' : brand.api,
);
if (!api) throw new Error('Missing dedicated --api URL');
const url = new URL(api);
if (
  !['https:', 'http:'].includes(url.protocol) ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  url.pathname !== '/api/v1' ||
  (!development && url.protocol !== 'https:') ||
  url.href !== api
)
  throw new Error('Invalid application API URL');
if (
  brand.id === 'ouba' &&
  (/(^|\.)hulaquan\.tv\.?$/i.test(url.hostname) ||
    /^yingkedrama-[a-z0-9-]+\.vercel\.app\.?$/i.test(url.hostname) ||
    (!development && api !== brand.api) ||
    (distribution !== 'unconfigured' &&
      (development || distribution !== 'direct_android')))
)
  throw new Error(
    'Ouba needs its dedicated production API or an isolated development URL',
  );
console.log(
  'Native project: ' +
    (await nativeProject(brand, url.href, distribution, development)),
);

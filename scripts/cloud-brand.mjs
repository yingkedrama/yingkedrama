import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(
  new URL('../packages/contracts/package.json', import.meta.url),
);
const { brandFor } = require('@shortvideo/contracts/brand');

export function deploymentBrand(args) {
  const id = args[0] === '--brand' ? (args.splice(0, 2)[1] ?? '') : 'hulaquan';
  if (
    process.env.NEXT_PUBLIC_REWARD_BRAND &&
    process.env.NEXT_PUBLIC_REWARD_BRAND !== id
  )
    throw new Error('Build brand and deployment brand differ');
  return brandFor(id);
}
export function scopedDirectory(root, parent, brand) {
  return join(root, '.local', parent, brand.id === 'ouba' ? 'ouba' : '');
}
export function expectedProject(brand, service) {
  return (
    (brand.id === 'ouba' ? 'ouba-' : 'yingkedrama-') +
    (service === 'web' ? 'app' : service)
  );
}

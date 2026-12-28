import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import {
  createVercelDaemonContext,
  createVercelGatewayContext,
  createVercelFunctionContext,
} from './vercel-context.mjs';
import { deploymentBrand, scopedDirectory } from './cloud-brand.mjs';
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(3).filter((value) => value !== '--');
const brand = deploymentBrand(args);
const options = new Map();
for (let i = 0; i < args.length; i += 2) {
  const name = args[i],
    value = args[i + 1];
  if (
    !['--service', '--region', '--profile'].includes(name) ||
    !value ||
    value.startsWith('--') ||
    options.has(name)
  )
    throw new Error('Invalid or duplicate Vercel preparation option');
  options.set(name, value);
}
const service = options.get('--service');
const region = options.get('--region') ?? 'sin1';
const profile = options.get('--profile') ?? 'standard';
if (
  !['api', 'admin', 'creator', 'media-worker', 'payments', 'gateway'].includes(
    service,
  ) ||
  region !== 'sin1' ||
  !['standard', 'hobby', 'pro'].includes(profile)
)
  throw new Error(
    'Usage: pnpm infra:vercel --service api|admin|creator|media-worker|payments|gateway [--region sin1] [--profile standard|hobby|pro]',
  );
const parent = scopedDirectory(root, 'vercel', brand);
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, service + '-'));
const report = ['api', 'admin', 'creator'].includes(service)
  ? await createVercelFunctionContext(root, directory, service)
  : service === 'gateway'
    ? await createVercelGatewayContext(root, directory, region)
    : await createVercelDaemonContext(
        root,
        directory,
        service,
        region,
        profile,
      );
if (service === 'gateway' && brand.id === 'ouba') {
  const file = join(directory, 'gateway/infra/images/gateway/nginx.conf');
  const config = (await readFile(file, 'utf8')).replace(
    "'https://app.hulaquan.tv'",
    "'" + brand.web + "'",
  );
  if (config.includes('hulaquan.tv') || !config.includes("'" + brand.web + "'"))
    throw new Error('Invalid gateway web origin');
  await writeFile(file, config);
}
report.brand = brand.id;
await writeFile(
  join(directory, 'context-report.json'),
  JSON.stringify(report, null, 2),
);
console.log('Prepared isolated Vercel service source: ' + directory);
if (profile === 'hobby' && ['media-worker', 'payments'].includes(service))
  console.log(
    'Hobby quotas apply across the team; idle daemons consume memory-hours and stop when the free quota is exhausted.',
  );
console.log(
  'No upload, deployment or infrastructure mutation was performed. Configure this project’s runtime secrets before deploying.',
);
